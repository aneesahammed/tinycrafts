const CACHE_VERSION = "v81";
const SHELL_CACHE = `markv-shell-${CACHE_VERSION}`;
const RUNTIME_CACHE = `markv-runtime-${CACHE_VERSION}`;
const NAVIGATION_FALLBACK = "./index.html";

const SHELL_ASSETS = [
  "./manifest.webmanifest",
  "./html-preview.html",
  "./assets/analytics.js",
  "./assets/library-core.js?v=22",
  "./assets/visual-blocks.js?v=16",
  "./assets/shortcut-registry.js?v=6",
  "./assets/editor-markdown-actions.js?v=5",
  "./assets/editor-find.js?v=2",
  "./assets/command-palette-core.js?v=2",
  "./assets/command-palette-host.js?v=11",
  "./assets/command-palette.js?v=6",
  "./assets/command-palette.css?v=3",
  "./assets/reader-palettes.js?v=6",
  "./assets/export-core.js?v=4",
  "./assets/export-host.js?v=9",
  "./assets/csv-sheet.js?v=1",
  "./assets/ai-help.js?v=1",
  "./assets/visual-block-menu.js?v=16",
  "./assets/pwa.js?v=2",
  "./assets/welcome.js?v=7",
  "./assets/welcome.css?v=6",
  "./assets/welcome.md?v=3",
  "./assets/sample-developer.md",
  "./assets/toolbar-sync.js?v=3",
  "./assets/toolbar-mobile.js?v=3",
  "./assets/toolbar-chrome.js?v=1",
  "./assets/whats-new.js?v=1",
  "./assets/fonts/charis-sil/charis-sil-400-latin.woff2",
  "./assets/fonts/charis-sil/charis-sil-400-italic-latin.woff2",
  "./assets/fonts/charis-sil/charis-sil-700-latin.woff2",
  "./assets/fonts/charis-sil/charis-sil-700-italic-latin.woff2",
  "./assets/icons/icon-192.png",
  "./assets/icons/icon-512.png",
  "./assets/icons/icon-maskable-512.png",
  "./vendor/beautiful-mermaid.min.js",
];

// Large fallback diagram & syntax/math assets warmed asynchronously after
// activation (or cached on first demand) so SW install stays fast and lean.
const DEFERRED_SHELL_ASSETS = [
  "./vendor/mermaid.min.js",
];

const RUNTIME_ASSETS = [
  "https://cdnjs.cloudflare.com/ajax/libs/highlight.js/11.11.1/highlight.min.js",
  "https://cdnjs.cloudflare.com/ajax/libs/highlight.js/11.11.1/styles/github.min.css",
  "https://cdnjs.cloudflare.com/ajax/libs/highlight.js/11.11.1/styles/github-dark.min.css",
  "https://cdn.jsdelivr.net/npm/katex@0.16.22/dist/katex.min.css",
  "https://cdn.jsdelivr.net/npm/katex@0.16.22/dist/katex.min.js",
];

const RUNTIME_ORIGINS = new Set([
  "https://cdnjs.cloudflare.com",
  "https://cdn.jsdelivr.net",
]);

function shouldCache(response) {
  return Boolean(response && response.ok);
}

function requestCacheMode(url) {
  return String(url || "").includes("?v=") ? "default" : "no-cache";
}

async function safeAdd(cache, url) {
  try {
    if (await cache.match(url)) return;
    const response = await fetch(
      new Request(url, { cache: requestCacheMode(url) }),
    );
    if (shouldCache(response)) {
      await cache.put(url, response);
    }
  } catch (error) {
    console.warn("[sw] precache skipped", url, error);
  }
}

async function precacheNavigationShell(cache) {
  try {
    const response = await fetch(
      new Request(NAVIGATION_FALLBACK, { cache: "no-cache" }),
    );
    if (shouldCache(response)) {
      await Promise.all([
        cache.put(NAVIGATION_FALLBACK, response.clone()),
        cache.put("./", response),
      ]);
    }
  } catch (error) {
    console.warn("[sw] navigation precache skipped", error);
  }
}

async function warmOptionalCaches() {
  try {
    const shell = await caches.open(SHELL_CACHE);
    for (const url of DEFERRED_SHELL_ASSETS) {
      await safeAdd(shell, url);
    }
    const runtime = await caches.open(RUNTIME_CACHE);
    for (const url of RUNTIME_ASSETS) {
      await safeAdd(runtime, url);
    }
  } catch (_error) {}
}

async function cacheFirst(request) {
  const cache = await caches.open(SHELL_CACHE);
  const cached = await cache.match(request);
  if (cached) {
    return cached;
  }

  const response = await fetch(request);
  if (shouldCache(response)) {
    await cache.put(request, response.clone());
  }
  return response;
}

async function networkFirstNavigation(request, event) {
  try {
    const response = await fetch(request);
    if (shouldCache(response)) {
      const copyForIndex = response.clone();
      const copyForRoot = response.clone();
      const updatePromise = caches
        .open(SHELL_CACHE)
        .then((cache) =>
          Promise.all([
            cache.put(NAVIGATION_FALLBACK, copyForIndex),
            cache.put("./", copyForRoot),
          ]),
        )
        .catch(() => undefined);
      if (event && typeof event.waitUntil === "function") {
        event.waitUntil(updatePromise);
      }
    }
    return response;
  } catch (_error) {
    const cache = await caches.open(SHELL_CACHE);
    return (
      (await cache.match(NAVIGATION_FALLBACK, { ignoreSearch: true })) ||
      (await cache.match("./", { ignoreSearch: true }))
    );
  }
}

self.addEventListener("install", (event) => {
  event.waitUntil(
    (async () => {
      const shell = await caches.open(SHELL_CACHE);
      await Promise.all([
        precacheNavigationShell(shell),
        ...SHELL_ASSETS.map((url) => safeAdd(shell, url)),
      ]);
    })(),
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    (async () => {
      const keys = await caches.keys();
      await Promise.all(
        keys
          .filter((key) => key !== SHELL_CACHE && key !== RUNTIME_CACHE)
          .map((key) => caches.delete(key)),
      );
      await self.clients.claim();
    })(),
  );
  // Warm optional heavy bundles sequentially without blocking activation.
  warmOptionalCaches();
});

self.addEventListener("fetch", (event) => {
  const request = event.request;
  if (request.method !== "GET") return;

  const url = new URL(request.url);

  if (request.mode === "navigate") {
    event.respondWith(networkFirstNavigation(request, event));
    return;
  }

  if (url.origin === self.location.origin) {
    event.respondWith(cacheFirst(request));
    return;
  }

  if (!RUNTIME_ORIGINS.has(url.origin)) {
    return;
  }

  event.respondWith(
    (async () => {
      const cache = await caches.open(RUNTIME_CACHE);
      const cached = await cache.match(request);
      const fetchPromise = fetch(request)
        .then(async (response) => {
          if (shouldCache(response)) {
            await cache.put(request, response.clone());
          }
          return response;
        })
        .catch(() => cached);

      if (cached) {
        event.waitUntil(fetchPromise.then(() => undefined));
        return cached;
      }

      return fetchPromise;
    })(),
  );
});

self.addEventListener("message", (event) => {
  if (event.data && event.data.type === "SKIP_WAITING") {
    self.skipWaiting();
  }
});

self.addEventListener("sync", (event) => {
  if (event.tag === "markv-flush-queue") {
    event.waitUntil(Promise.resolve());
  }
});
