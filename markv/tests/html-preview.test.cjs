// The HTML preview is safe only while these few lines stay exactly as they
// are: the frame keeps an opaque origin, and its page keeps a closed CSP.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const root = path.join(__dirname, "..");
const read = (file) => fs.readFileSync(path.join(root, file), "utf8");
const libraryCore = require("../assets/library-core.js");

test("HTML files are supported documents", () => {
  for (const name of ["report.html", "REPORT.HTM", "notes.md"]) {
    assert.equal(libraryCore.isSupportedLibraryFile(name), true, name);
  }
  assert.equal(libraryCore.isSupportedLibraryFile("styles.css"), false);
});

test("the preview frame is sandboxed without same-origin access", () => {
  const html = read("index.html");
  const sandboxes = [...html.matchAll(/setAttribute\("sandbox", "([^"]*)"\)/g)];
  // "allow-scripts" for the preview page; "" for the offline fallback.
  assert.deepEqual(
    sandboxes.map((match) => match[1]).sort(),
    ["", "allow-scripts"],
  );
  assert.match(html, /frame-src 'self'/);
});

test("the preview page's CSP closes every way out", () => {
  const csp = read("html-preview.html").match(
    /http-equiv="Content-Security-Policy"\s+content="([^"]+)"/,
  )[1];
  const directives = Object.fromEntries(
    csp.split(";").map((part) => {
      const [name, ...values] = part.trim().split(/\s+/);
      return [name, values];
    }),
  );
  for (const name of ["default-src", "connect-src", "frame-src", "worker-src", "form-action", "base-uri"]) {
    assert.deepEqual(directives[name], ["'none'"], name);
  }
  // No 'self' anywhere: relative paths must never load markV's own files.
  assert.doesNotMatch(csp, /'self'/);
  assert.deepEqual(directives["img-src"], ["data:", "blob:"]);
});

test("the preview page ships with the site", () => {
  assert.match(
    fs.readFileSync(path.join(root, "..", "scripts", "build-pages.mjs"), "utf8"),
    /'markv\/html-preview\.html'/,
  );
});
