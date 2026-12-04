// Runs sw.js against an in-memory Cache API and a fake network, so the
// install, navigation and offline paths are exercised as real events.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const SW_URL = "https://app.test/markv/sw.js";
const BASE = "https://app.test/markv/";
const source = fs.readFileSync(path.join(__dirname, "../sw.js"), "utf8");

const absolute = (url) => new URL(url, SW_URL).href;
const withoutSearch = (url) => url.split("?")[0];

class FakeCache {
  constructor() {
    this.entries = new Map();
  }
  key(request) {
    return typeof request === "string" ? absolute(request) : request.url;
  }
  async match(request, options = {}) {
    const key = this.key(request);
    let hit = this.entries.get(key);
    if (!hit && options.ignoreSearch) {
      for (const [entryKey, value] of this.entries) {
        if (withoutSearch(entryKey) === withoutSearch(key)) hit = value;
      }
    }
    return hit ? hit.clone() : undefined;
  }
  async put(request, response) {
    this.entries.set(this.key(request), response);
  }
}

class SWRequest extends Request {
  constructor(input, init) {
    super(typeof input === "string" ? absolute(input) : input, init);
  }
}

class FakeChannel {
  constructor() {
    this.port1 = { onmessage: null };
    this.port2 = { postMessage: (data) => this.port1.onmessage({ data }) };
  }
}

// answer: true (hidden and idle), false (busy) or undefined (never answers).
function tab(path, answer, frameType = "top-level") {
  const asked = [];
  return {
    url: absolute(path),
    frameType,
    asked,
    postMessage(data, [port]) {
      asked.push(data.type);
      if (answer !== undefined) port.postMessage({ idle: answer });
    },
  };
}

function worker({ tabs = [] } = {}) {
  const stores = new Map();
  let skipped = 0;
  const handlers = {};
  const net = {
    offline: false,
    log: [],
    pages: {
      "/markv/": "APP",
      "/markv/index.html": "APP",
      "/markv/html-preview.html": "PREVIEW",
      "/markv/changelog/": "CHANGELOG",
    },
    redirect: new Set(),
  };
  const caches = {
    async open(name) {
      if (!stores.has(name)) stores.set(name, new FakeCache());
      return stores.get(name);
    },
    async keys() {
      return Array.from(stores.keys());
    },
    async delete(name) {
      return stores.delete(name);
    },
  };
  const fetch = async (input) => {
    const url = typeof input === "string" ? absolute(input) : input.url;
    net.log.push({ url, cache: input.cache });
    if (net.offline) throw new TypeError("Failed to fetch");
    const pathname = new URL(url).pathname;
    const body = net.pages[pathname] ?? "asset:" + pathname;
    if (net.redirect.has(pathname)) {
      // A followed redirect: Response.redirected cannot be set on a real
      // Response, so this stands in for one.
      const real = new Response(body);
      return {
        ok: true,
        status: 200,
        statusText: "OK",
        redirected: true,
        headers: real.headers,
        blob: () => real.blob(),
        clone() {
          return this;
        },
      };
    }
    return new Response(body, { status: 200 });
  };
  const self = {
    location: new URL(SW_URL),
    clients: { claim: async () => {}, matchAll: async () => tabs },
    skipWaiting() {
      skipped++;
    },
    addEventListener(type, handler) {
      handlers[type] = handler;
    },
  };
  vm.runInNewContext(source, {
    self,
    caches,
    fetch,
    Request: SWRequest,
    Response,
    URL,
    MessageChannel: FakeChannel,
    // A tab that never answers times out on the next turn, not after 1.5s.
    setTimeout: (fn) => setImmediate(fn),
    clearTimeout: (handle) => clearImmediate(handle),
    console: { warn() {}, log() {}, error() {} },
  });

  async function message(type) {
    const waits = [];
    handlers.message({ data: { type }, waitUntil: (promise) => waits.push(promise) });
    await Promise.all(waits);
  }

  async function lifecycle(type) {
    const waits = [];
    handlers[type]({ waitUntil: (promise) => waits.push(promise) });
    await Promise.all(waits);
  }

  async function request(url, init = {}) {
    let response;
    const waits = [];
    const event = {
      request: {
        url: absolute(url),
        method: "GET",
        mode: init.mode || "navigate",
        destination: init.destination || "document",
      },
      respondWith: (promise) => {
        response = promise;
      },
      waitUntil: (promise) => waits.push(promise),
    };
    handlers.fetch(event);
    const result = await response;
    await Promise.all(waits);
    return result;
  }

  async function shellText(key) {
    const cache = stores.get(shellName());
    const hit = cache && (await cache.match(key));
    return hit ? hit.text() : undefined;
  }

  function shellName() {
    return "markv-shell-" + source.match(/CACHE_VERSION = "([^"]+)"/)[1];
  }

  return { net, stores, lifecycle, request, shellText, shellName, message, skipped: () => skipped };
}

test("install precaches the app page and the preview frame page", async () => {
  const sw = worker();
  await sw.lifecycle("install");

  assert.equal(await sw.shellText("./"), "APP");
  assert.equal(await sw.shellText("./index.html"), "APP");
  assert.equal(await sw.shellText("./html-preview.html"), "PREVIEW");
  assert.ok(
    !sw.net.log.some((entry) => entry.url.endsWith("/vendor/mermaid.min.js")),
    "the large Mermaid fallback is warmed after activation, not at install",
  );
});

test("install revalidates unversioned files and lets versioned files use the HTTP cache", async () => {
  const sw = worker();
  await sw.lifecycle("install");

  const versioned = sw.net.log.filter((entry) => entry.url.includes("?v="));
  const unversioned = sw.net.log.filter(
    (entry) => !entry.url.includes("?v=") && entry.url.startsWith(BASE),
  );
  assert.ok(versioned.length > 10);
  assert.ok(versioned.every((entry) => entry.cache === "default"));
  assert.ok(unversioned.length > 0);
  assert.ok(unversioned.every((entry) => entry.cache === "no-cache"));
});

test("a preview frame or another page never replaces the cached app page", async () => {
  const sw = worker();
  await sw.lifecycle("install");
  sw.net.pages["/markv/html-preview.html"] = "PREVIEW v2";

  const frame = await sw.request("./html-preview.html", { destination: "iframe" });
  assert.equal(await frame.text(), "PREVIEW v2");
  await sw.request("./changelog/");

  assert.equal(await sw.shellText("./"), "APP");
  assert.equal(await sw.shellText("./index.html"), "APP");
  assert.equal(await sw.shellText("./html-preview.html"), "PREVIEW v2");
  assert.equal(await sw.shellText("./changelog/"), "CHANGELOG");
});

test("loading the app page online refreshes both app-page cache entries", async () => {
  const sw = worker();
  await sw.lifecycle("install");
  sw.net.pages["/markv/"] = "APP v2";

  await sw.request("./?file=notes.md");

  assert.equal(await sw.shellText("./"), "APP v2");
  assert.equal(await sw.shellText("./index.html"), "APP v2");
});

test("offline, each navigation gets its own page and only a tab falls back to the app", async () => {
  const sw = worker();
  await sw.lifecycle("install");
  await sw.request("./html-preview.html", { destination: "iframe" });
  await sw.request("./changelog/");
  sw.net.offline = true;

  assert.equal(await (await sw.request("./")).text(), "APP");
  assert.equal(await (await sw.request("./index.html?file=a.md")).text(), "APP");
  assert.equal(
    await (await sw.request("./html-preview.html", { destination: "iframe" })).text(),
    "PREVIEW",
  );
  assert.equal(await (await sw.request("./changelog/")).text(), "CHANGELOG");
  assert.equal(await (await sw.request("./never-seen.html")).text(), "APP");

  const frame = await sw.request("./never-seen.html", { destination: "iframe" });
  assert.equal(frame.type, "error", "a frame is never handed the whole app");
});

test("redirected pages are stored as plain responses a navigation can use", async () => {
  // Hosts that drop ".html" redirect; a redirected response is refused for a
  // navigation, which broke the preview frame offline.
  const sw = worker();
  sw.net.redirect.add("/markv/index.html");
  sw.net.redirect.add("/markv/");
  sw.net.redirect.add("/markv/html-preview.html");
  await sw.lifecycle("install");
  await sw.request("./");
  sw.net.offline = true;

  const response = await sw.request("./");
  assert.equal(response.redirected, false);
  assert.equal(await response.text(), "APP");
  const frame = await sw.request("./html-preview.html", { destination: "iframe" });
  assert.equal(frame.redirected, false);
  assert.equal(await frame.text(), "PREVIEW");
});

test("activation removes caches from earlier versions", async () => {
  const sw = worker();
  sw.stores.set("markv-shell-v1", new FakeCache());
  sw.stores.set("markv-runtime-v1", new FakeCache());
  await sw.lifecycle("install");
  await sw.lifecycle("activate");

  const names = Array.from(sw.stores.keys());
  assert.ok(!names.includes("markv-shell-v1"));
  assert.ok(!names.includes("markv-runtime-v1"));
  assert.ok(names.includes(sw.shellName()));
});

test("an update activates once every MarkV tab is hidden and idle", async () => {
  const tabs = [tab("/markv/", true), tab("/markv/index.html?title=x", true)];
  const others = [tab("/markv/changelog/", undefined), tab("/markv/html-preview.html", undefined, "nested")];
  const sw = worker({ tabs: [...tabs, ...others] });
  await sw.message("ACTIVATE_WHEN_IDLE");
  assert.equal(sw.skipped(), 1);
  assert.deepEqual(tabs.map((t) => t.asked), [["UPDATE_IDLE_CHECK"], ["UPDATE_IDLE_CHECK"]]);
  assert.deepEqual(others.map((t) => t.asked), [[], []], "only MarkV app tabs are asked");
});

test("an update waits while any MarkV tab is busy or visible", async () => {
  const sw = worker({ tabs: [tab("/markv/", true), tab("/markv/", false)] });
  await sw.message("ACTIVATE_WHEN_IDLE");
  assert.equal(sw.skipped(), 0);
});

test("a tab that cannot answer, such as an older build, holds the update back", async () => {
  const sw = worker({ tabs: [tab("/markv/", true), tab("/markv/", undefined)] });
  await sw.message("ACTIVATE_WHEN_IDLE");
  assert.equal(sw.skipped(), 0);
});

test("requests that arrive together share one round of questions", async () => {
  const only = tab("/markv/", true);
  const sw = worker({ tabs: [only] });
  await Promise.all([sw.message("ACTIVATE_WHEN_IDLE"), sw.message("ACTIVATE_WHEN_IDLE")]);
  assert.deepEqual(only.asked, ["UPDATE_IDLE_CHECK"]);
  assert.equal(sw.skipped(), 1);
});

test("an older page's Refresh button still activates the update", async () => {
  const sw = worker();
  await sw.message("SKIP_WAITING");
  assert.equal(sw.skipped(), 1);
});
