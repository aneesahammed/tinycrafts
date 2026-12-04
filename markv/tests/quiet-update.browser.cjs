// Real browser check of quiet updates. Run: node tests/quiet-update.browser.cjs
// The server publishes stand-in releases by renaming sw.js's cache version.
// Headless tabs are always visible, so a tab is "hidden" by overriding
// document.visibilityState; the worker, messages and reloads are real.
// Requires gstack /browse and Bun; set GSTACK_BROWSE_BIN for a custom install.
// Uses a private Chromium session and a random local origin, never existing app data.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const http = require("node:http");
const { spawn, execFile } = require("node:child_process");
const { promisify } = require("node:util");

const execute = promisify(execFile);
const root = path.resolve(__dirname, "..");
const bin = [process.env.GSTACK_BROWSE_BIN,
  ...[".agents/skills/gstack", ".codex/skills/gstack", ".claude/skills/gstack"].map(
    (base) => path.join(os.homedir(), base, "browse/dist/browse"),
  ),
].find((file) => file && fs.existsSync(file));
if (!bin) throw new Error("Install gstack /browse or set GSTACK_BROWSE_BIN to its executable.");
const temp = fs.mkdtempSync(path.join(os.tmpdir(), "markv-quiet-update-"));
const stateFile = path.join(temp, "browse.json");
const env = { ...process.env, BROWSE_STATE_FILE: stateFile };
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
let browserLog = "";
const browser = spawn(process.env.BUN_BIN || "bun", [
  path.resolve(path.dirname(bin), "../src/server.ts"),
], { cwd: root, env, stdio: ["ignore", "pipe", "pipe"] });
browser.stdout.on("data", (chunk) => { browserLog += chunk; });
browser.stderr.on("data", (chunk) => { browserLog += chunk; });
browser.on("error", (error) => { browserLog += error.message; });
const mime = { ".html": "text/html", ".js": "application/javascript", ".css": "text/css",
  ".md": "text/markdown", ".svg": "image/svg+xml", ".png": "image/png", ".webmanifest": "application/manifest+json" };
let swVersion = null; // null: the real sw.js; otherwise a stand-in "new release"
let navigations = 0;
const site = http.createServer((req, res) => {
  if (req.headers["sec-fetch-mode"] === "navigate" && !req.url.includes("html-preview") && !req.url.includes("changelog")) navigations++;
  const pathname = decodeURIComponent(new URL(req.url, "http://localhost").pathname);
  const file = path.resolve(root, "." + (pathname.endsWith("/") ? pathname + "index.html" : pathname));
  if (!file.startsWith(root + path.sep)) { res.writeHead(403).end(); return; }
  fs.readFile(file, (error, content) => {
    if (error) { res.writeHead(404).end(); return; }
    if (pathname === "/sw.js" && swVersion) {
      content = String(content).replace(/const CACHE_VERSION = "[^"]+";/, 'const CACHE_VERSION = "' + swVersion + '";');
    }
    res.writeHead(200, { "Content-Type": mime[path.extname(file)] || "application/octet-stream", "Cache-Control": "no-store" });
    res.end(content);
  });
});
async function browse(...args) {
  const { stdout } = await execute(bin, args, { cwd: root, env, timeout: 45000, maxBuffer: 1024 * 1024 });
  return stdout.trim();
}
async function js(body) {
  const out = await browse("js", "return await (async()=>{ " + body + " })()");
  try { return JSON.parse(out); } catch { return out; }
}
async function waitFor(expression, label, ms = 30000) {
  const deadline = Date.now() + ms; let last;
  while (Date.now() < deadline) {
    try { if (await js("return Boolean(" + expression + ");")) return; } catch (e) { last = e; }
    await delay(150);
  }
  throw new Error("Timed out: " + label + (last ? "\n" + last.message : ""));
}
function ok(label) { console.log("ok - " + label); }
const HIDE = `Object.defineProperty(document,'visibilityState',{configurable:true,get:()=>'hidden'});
  Object.defineProperty(document,'hidden',{configurable:true,get:()=>true});
  document.dispatchEvent(new Event('visibilitychange'));`;
const shell = `(await caches.keys()).filter(k=>k.startsWith('markv-shell-')).join(',')`;
async function publish(version) {
  swVersion = version;
  await js(`const r=await navigator.serviceWorker.getRegistration(); await r.update(); return 1;`);
  await waitFor(`(async()=>{const r=await navigator.serviceWorker.getRegistration(); return r && r.waiting;})()`.replace(/^/, "await "), "new version " + version + " waiting");
}
const appReady = "document.querySelector('#preview h2') && navigator.serviceWorker.controller";

async function main() {
  const deadline = Date.now() + 20000;
  while (!fs.existsSync(stateFile)) {
    if (Date.now() > deadline || browser.exitCode !== null) throw new Error("Browser did not start:\n" + browserLog);
    await delay(100);
  }
  await new Promise((resolve) => site.listen(0, "127.0.0.1", resolve));
  const url = "http://127.0.0.1:" + site.address().port + "/";
  await browse("goto", url);
  await waitFor(appReady, "app and first worker");
  const base = await js(`return ${shell};`);
  assert.equal(await js(`return document.getElementById('pwaUpdateToast');`), null, "update toast is gone");
  ok("first visit: one navigation, worker in control, no update toast (" + base + ")");

  // Round 1: one tab, reading. Scroll to a section, then a release arrives.
  await js(`const h=[...document.querySelectorAll('#preview h2')].find(x=>x.textContent.includes('See the shape')); window.scrollTo(0, h.getBoundingClientRect().top + scrollY - 80); return 1;`);
  await delay(300);
  const before = await js(`const h=[...document.querySelectorAll('#preview h2')].find(x=>x.textContent.includes('See the shape')); return Math.round(h.getBoundingClientRect().top);`);
  let navs = navigations;
  await publish("vtest1");
  await delay(2500);
  assert.equal(navigations, navs, "a visible tab is never reloaded");
  assert.ok((await js(`return ${shell};`)).includes(base.split(",")[0]), "old version still active while visible");
  ok("a visible tab keeps running; the new version waits");

  assert.equal(await js(`return window.MarkVPWA.pendingWork();`), "", "an idle welcome page has no pending work");
  await js(`document.getElementById('chatFab').click(); return 1;`);
  await waitFor(`window.MarkVPWA.pendingWork() === 'an open panel'`, "open chat panel counts as pending work");
  await js(`document.getElementById('chatCloseBtn').click(); return 1;`);
  await waitFor(`window.MarkVPWA.pendingWork() === ''`, "closing it clears that");
  ok("an open panel is pending work; a closed one is not");
  await js(HIDE + " return 1;");
  await waitFor(`performance.getEntriesByType('navigation')[0].type === 'reload' && ${appReady.replace(" && navigator.serviceWorker.controller","")}`, "hidden idle tab reloads into the new version");
  await waitFor(`(async()=>(${shell}) === 'markv-shell-vtest1')()`.replace(/^/, "await "), "old caches removed after activation");
  await delay(800);
  const after = await js(`const h=[...document.querySelectorAll('#preview h2')].find(x=>x.textContent.includes('See the shape')); return {top:Math.round(h.getBoundingClientRect().top), mode:document.body.classList.contains('edit-mode-active')?'edit':'preview', left:sessionStorage.getItem('markv-update-view')};`);
  console.log("  reading place: heading at", before, "px before,", after.top, "px after");
  assert.equal(navigations, navs + 1, "exactly one reload");
  assert.ok(Math.abs(after.top - before) < 120, "reading place kept: " + JSON.stringify({ before, after }));
  assert.equal(after.mode, "preview");
  assert.equal(after.left, null, "the saved view is used once");
  ok("hidden + idle: activates, reloads once, keeps the reading place");

  // Round 2: two tabs. Tab 1 in Edit mode; tab 2 visible holds the update back.
  await browse("newtab", url);
  await waitFor(appReady, "second tab ready");
  const tabs = (await browse("tabs")).split("\n");
  console.log("  " + tabs.join(" | "));
  const ids = tabs.map((line) => (line.match(/\[?(\d+)\]?/) || [])[1]).filter(Boolean);
  const [tab1, tab2] = ids;
  await browse("tab", tab1);
  await js(`document.getElementById('modeToggleBtn').click(); return 1;`);
  await waitFor(`document.body.classList.contains('edit-mode-active')`, "tab 1 in Edit mode");
  navs = navigations;
  await publish("vtest2");
  await js(HIDE + " return 1;");
  await delay(4000);
  assert.equal(navigations, navs, "no reload while another MarkV tab is visible");
  assert.ok((await js(`return ${shell};`)).includes("vtest1"), "update held back by the visible tab");
  ok("another visible MarkV tab holds the update back");

  await browse("tab", tab2);
  await js(HIDE + " return 1;");
  await waitFor(`(async()=>(${shell}) === 'markv-shell-vtest2')()`.replace(/^/, "await "), "both tabs idle: new version active", 30000);
  await waitFor(`navigator.serviceWorker.controller && performance.getEntriesByType('navigation')[0].type === 'reload'`, "tab 2 reloaded");
  await browse("tab", tab1);
  await waitFor(`document.body.classList.contains('edit-mode-active') && performance.getEntriesByType('navigation')[0].type === 'reload'`, "tab 1 reloaded back into Edit mode");
  await delay(500);
  assert.equal(navigations, navs + 2, "each tab reloaded once");
  ok("both tabs idle: one activation, each tab reloads once, Edit mode kept");

  // Round 3: unsaved edits in tab 1 hold the update back, even with tab 2 idle.
  await js(`const e=document.getElementById('editor'); e.focus(); e.setRangeText('\\nUnsaved line from the update check.\\n', e.value.length, e.value.length, 'end'); e.dispatchEvent(new Event('input',{bubbles:true})); return 1;`);
  await delay(400);
  navs = navigations;
  await publish("vtest3");
  await js(HIDE + " return 1;");
  await browse("tab", tab2);
  await js(HIDE + " return 1;");
  await delay(5000);
  assert.equal(navigations, navs, "no tab reloads");
  assert.ok((await js(`return ${shell};`)).includes("vtest2"), "update held back by unsaved edits");
  await browse("tab", tab1);
  assert.ok(await js(`return document.getElementById('editor').value.includes('Unsaved line from the update check.');`), "edits intact");
  ok("unsaved edits in any tab hold the update back; nothing is lost");

  const errors = await browse("console", "--errors");
  assert.doesNotMatch(errors, /\[error\]/, "no console errors");
  ok("no console errors");
}
async function cleanup() {
  if (site.listening) { site.close(); site.closeAllConnections(); }
  if (fs.existsSync(stateFile) && browser.exitCode === null) await browse("stop").catch(() => {});
  if (browser.exitCode === null) browser.kill("SIGTERM");
  fs.rmSync(temp, { recursive: true, force: true });
}
process.once("SIGINT", () => { cleanup().finally(() => process.exit(130)); });
process.once("SIGTERM", () => { cleanup().finally(() => process.exit(143)); });
main().catch((error) => { console.error(error); process.exitCode = 1; }).finally(cleanup);
