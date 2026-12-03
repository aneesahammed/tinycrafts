// The service worker serves `?v=` files cache-first and fetches them without
// revalidating, so a file whose content changes under the same `?v=` can stay
// stale for a whole cache version. asset-versions.json pins each versioned
// URL to its content.
//
// After bumping a `?v=`, record the new URL (existing entries are never
// overwritten, so a changed file without a bump still fails):
//   MARKV_RECORD_ASSET_VERSIONS=1 node --test tests/asset-versions.test.cjs
const test = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");

const root = path.join(__dirname, "..");
const recordPath = path.join(__dirname, "asset-versions.json");
const read = (file) => fs.readFileSync(path.join(root, file), "utf8");

function versionedUrls(text, pattern) {
  return new Set([...text.matchAll(pattern)].map((match) => match[1]));
}

const fromIndex = versionedUrls(
  read("index.html"),
  /(?:src|href)="(?:\.\/)?(assets\/[^"?]+\?v=[^"]+)"/g,
);
const fromWorker = versionedUrls(read("sw.js"), /"\.\/(assets\/[^"?]+\?v=[^"]+)"/g);

function contentHash(url) {
  const file = path.join(root, url.split("?")[0]);
  return crypto.createHash("sha256").update(fs.readFileSync(file)).digest("hex");
}

test("index.html and sw.js name the same version of every versioned asset", () => {
  const byFile = (urls) =>
    new Map([...urls].map((url) => [url.split("?")[0], url]));
  const page = byFile(fromIndex);
  const worker = byFile(fromWorker);
  for (const [file, url] of page) {
    if (worker.has(file)) {
      assert.equal(worker.get(file), url, `sw.js precaches another version of ${file}`);
    }
  }
  for (const [file, url] of worker) {
    if (page.has(file)) assert.equal(page.get(file), url);
  }
  assert.ok(fromIndex.size > 10 && fromWorker.size > 10);
});

test("a versioned asset's content only changes with its ?v=", () => {
  const urls = Array.from(new Set([...fromIndex, ...fromWorker])).sort();
  const record = fs.existsSync(recordPath)
    ? JSON.parse(fs.readFileSync(recordPath, "utf8"))
    : {};

  if (process.env.MARKV_RECORD_ASSET_VERSIONS) {
    const next = {};
    for (const url of urls) next[url] = record[url] || contentHash(url);
    fs.writeFileSync(recordPath, JSON.stringify(next, null, 2) + "\n");
    Object.assign(record, next);
  }

  for (const url of urls) {
    assert.ok(
      record[url],
      `${url} is not recorded: run MARKV_RECORD_ASSET_VERSIONS=1 node --test tests/asset-versions.test.cjs`,
    );
    assert.equal(
      contentHash(url),
      record[url],
      `${url.split("?")[0]} changed but its ?v= did not: bump it in index.html and sw.js, then record it`,
    );
  }
});
