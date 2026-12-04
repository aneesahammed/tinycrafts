# Tests

Run the Node suite from the MarkV directory:

```sh
node --test tests/*.test.cjs
```

Run the onboarding browser suite:

```sh
node tests/onboarding.browser.cjs
```

The browser suite requires Bun and an installed gstack `/browse` executable.
It finds the usual user skill locations, or accepts `GSTACK_BROWSE_BIN` and
`BUN_BIN` overrides. It creates its own temporary Chromium session and random
local origin, preserving existing browser tabs, files, and MarkV storage.

It checks first-install navigation count, mobile Reading settings, both themes,
privacy information, file/folder picker cancellation, guide preferences,
PDF preparation, delayed navigation, draft recovery, and cached offline startup.
Print and picker boundaries are intercepted; no files are opened or exported.
The local server, browser, and temporary state are cleaned up after the run.

Run the quiet-update browser check the same way:

```sh
node tests/quiet-update.browser.cjs
```

It publishes stand-in releases of `sw.js` and checks that a new version waits
while any MarkV tab is visible, busy or holding unsaved edits, then takes over
once every tab is hidden and idle, reloading each tab once and keeping its
document, mode and reading place. `pwa-lifecycle.test.cjs` and
`service-worker.test.cjs` cover the same rules against controlled I/O.

The Node onboarding tests exercise the startup coordinator, document request
ordering, and service-worker activation/update events against controlled I/O.

`asset-versions.test.cjs` pins each `?v=` asset to its content, because the
service worker serves those files cache-first. After changing one, bump its
`?v=` in both `index.html` and `sw.js`, then record the new version:

```sh
MARKV_RECORD_ASSET_VERSIONS=1 node --test tests/asset-versions.test.cjs
```
