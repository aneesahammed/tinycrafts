// Runs assets/pwa.js against a fake page, service worker and clock, so the
// quiet-update rules are exercised as real events.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");

const source = fs.readFileSync("assets/pwa.js", "utf8");

function events(object = {}) {
  const listeners = new Map();
  object.addEventListener = (type, fn) => {
    if (!listeners.has(type)) listeners.set(type, []);
    listeners.get(type).push(fn);
  };
  object.emit = (type, event = {}) =>
    (listeners.get(type) || []).forEach((fn) => fn(event));
  return object;
}

const settle = () => new Promise(setImmediate);

async function app({ controlled = true, waiting = true, hidden = false, flush } = {}) {
  let reloads = 0;
  let now = 0;
  let busy = "";
  const order = [];
  const sent = [];
  const timers = [];
  const updates = [];
  const worker = { postMessage: (value) => sent.push(value.type) };
  const registration = events({
    waiting: waiting ? worker : null,
    update: async () => updates.push(now),
  });
  const serviceWorker = events({
    controller: controlled ? {} : null,
    register: async () => registration,
  });
  const window = events({
    location: { href: "http://localhost/", reload: () => { order.push("reload"); reloads++; } },
    sessionStorage: { getItem: () => null },
    setTimeout: (fn, ms) => timers.push({ fn, ms }) && timers.length,
    clearTimeout: (id) => { if (timers[id - 1]) timers[id - 1].fn = null; },
    markvPWAHooks: {
      flushSessionDraft() {},
      flushPendingWrites: flush || (async () => { order.push("flush"); }),
      saveViewForReload: () => order.push("save view"),
    },
  });
  const document = events({ readyState: "complete", visibilityState: hidden ? "hidden" : "visible" });
  vm.runInNewContext(source, {
    window, document, navigator: { serviceWorker }, URL, console,
    Date: { now: () => now },
  });
  window.MarkVPWA.addPendingWorkCheck(() => {
    if (busy === "throw") throw new Error("check broke");
    return busy;
  });
  await settle();

  return {
    sent, order, updates,
    reloads: () => reloads,
    setBusy: (reason) => { busy = reason; },
    advance: (ms) => { now += ms; },
    async show(visible) {
      document.visibilityState = visible ? "visible" : "hidden";
      document.emit("visibilitychange");
      await settle();
    },
    // The worker took over: the first install, or an update from any tab.
    async takeOver() {
      serviceWorker.controller = {};
      serviceWorker.emit("controllerchange");
      await settle();
    },
    async newVersionInstalled() {
      const installing = events({ state: "installing" });
      registration.installing = installing;
      registration.emit("updatefound");
      installing.state = "installed";
      registration.waiting = worker;
      installing.emit("statechange");
      await settle();
    },
    async runRetry() {
      const due = timers.map((t) => t.fn).filter(Boolean);
      timers.forEach((t) => { t.fn = null; });
      due.forEach((fn) => fn());
      await settle();
    },
    async askIfIdle() {
      const replies = [];
      serviceWorker.emit("message", {
        data: { type: "UPDATE_IDLE_CHECK" },
        // JSON copy: objects made inside the VM have another realm's prototype.
        ports: [{ postMessage: (value) => replies.push(JSON.parse(JSON.stringify(value))) }],
      });
      await settle();
      return replies;
    },
  };
}

test("the first install takes control without reloading the first visit", async () => {
  const ctx = await app({ controlled: false, waiting: false, hidden: true });
  await ctx.takeOver();
  assert.equal(ctx.reloads(), 0);
});

test("a waiting version is requested only while the tab is hidden and idle", async () => {
  const ctx = await app();
  assert.deepEqual(ctx.sent, [], "never while someone is looking at the tab");
  ctx.setBusy("unsaved edits");
  await ctx.show(false);
  assert.deepEqual(ctx.sent, [], "never while work is in progress");
  ctx.setBusy("");
  await ctx.runRetry();
  assert.deepEqual(ctx.sent, ["ACTIVATE_WHEN_IDLE"], "retried once the work is done");
});

test("a version installed while the tab is hidden is requested straight away", async () => {
  const ctx = await app({ waiting: false, hidden: true });
  await ctx.newVersionInstalled();
  assert.deepEqual(ctx.sent, ["ACTIVATE_WHEN_IDLE"]);
});

test("the tab answers the worker's idle check only after saving drafts", async () => {
  let finish;
  const ctx = await app({ hidden: true, flush: () => new Promise((resolve) => { finish = resolve; }) });
  const pending = ctx.askIfIdle();
  assert.deepEqual(await pending, [], "no answer before the drafts are saved");
  finish();
  await settle();
  // The reply array is shared, so it now holds the late answer.
  assert.deepEqual(await pending, [{ idle: true }]);
});

test("a visible, busy or broken tab tells the worker it is busy", async () => {
  const visible = await app();
  assert.deepEqual(await visible.askIfIdle(), [{ idle: false }]);
  const busy = await app({ hidden: true });
  busy.setBusy("an AI reply");
  assert.deepEqual(await busy.askIfIdle(), [{ idle: false }]);
  const broken = await app({ hidden: true });
  broken.setBusy("throw");
  assert.deepEqual(await broken.askIfIdle(), [{ idle: false }]);
});

test("after an update, the tab reloads once, only while hidden and idle, after saving", async () => {
  const ctx = await app();
  await ctx.takeOver();
  assert.equal(ctx.reloads(), 0, "not while someone is looking at it");
  ctx.setBusy("a chat conversation");
  await ctx.show(false);
  assert.equal(ctx.reloads(), 0, "not while work is in progress");
  ctx.setBusy("");
  await ctx.runRetry();
  await ctx.takeOver();
  assert.equal(ctx.reloads(), 1);
  assert.deepEqual(ctx.order, ["flush", "flush", "save view", "reload"]);
});

test("a tab that becomes busy while saving does not reload", async () => {
  let finish;
  const ctx = await app({ hidden: true, flush: () => new Promise((resolve) => { finish = resolve; }) });
  await ctx.takeOver();
  ctx.setBusy("exporting");
  finish();
  await settle();
  assert.equal(ctx.reloads(), 0);
});

test("a hidden tab looks for a new version at most every 30 minutes", async () => {
  const ctx = await app({ waiting: false });
  await ctx.show(false);
  assert.deepEqual(ctx.updates, [], "a fresh page needs no check");
  ctx.advance(31 * 60 * 1000);
  await ctx.show(true);
  await ctx.show(false);
  await ctx.show(true);
  await ctx.show(false);
  assert.equal(ctx.updates.length, 1);
});
