const CACHE_VERSION = "v86";
const SHELL_CACHE = `markv-shell-${CACHE_VERSION}`;
const RUNTIME_CACHE = `markv-runtime-${CACHE_VERSION}`;
const NAVIGATION_FALLBACK = "./index.html";

const SHELL_ASSETS = [
  "./manifest.webmanifest",
  "./html-preview.html",
  "./assets/analytics.js",
  "./assets/library-core.js?v=23",
  "./assets/visual-blocks.js?v=17",
  "./assets/shortcut-registry.js?v=6",
  "./assets/editor-markdown-actions.js?v=6",
  "./assets/editor-find.js?v=3",
  "./assets/command-palette-core.js?v=3",
  "./assets/command-palette-host.js?v=12",
  "./assets/command-palette.js?v=7",
  "./assets/command-palette.css?v=4",
  "./assets/reader-palettes.js?v=7",
  "./assets/export-core.js?v=4",
  "./assets/export-host.js?v=11",
  "./assets/csv-sheet.js?v=2",
  "./assets/ai-help.js?v=1",
  "./assets/visual-block-menu.js?v=18",
  "./assets/pwa.js?v=3",
  "./assets/welcome.js?v=10",
  "./assets/welcome.css?v=7",
  "./assets/welcome.md?v=3",
  "./assets/sample-developer.md",
  "./assets/toolbar-sync.js?v=3",
  "./assets/toolbar-mobile.js?v=3",
  "./assets/toolbar-chrome.js?v=2",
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
      await cache.put(url, await storableResponse(response));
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
      const stored = await storableResponse(response);
      await Promise.all([
        cache.put(NAVIGATION_FALLBACK, stored.clone()),
        cache.put("./", stored),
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

// Only a top-level load of the app's own page may refresh the app shell.
// Frames (html-preview.html) and other pages (changelog/) are navigations
// too, and storing them under index.html would launch the wrong page offline.
const APP_SHELL_URLS = new Set(
  ["./", NAVIGATION_FALLBACK].map((url) => new URL(url, self.location.href).href),
);

function navigationKey(request) {
  const url = new URL(request.url);
  return url.origin + url.pathname;
}

function isAppShellNavigation(request) {
  if (request.destination && request.destination !== "document") return false;
  return APP_SHELL_URLS.has(navigationKey(request));
}

// Hosts that drop ".html" answer with a redirect, and a redirected response
// may not answer a later navigation (the preview frame offline), so store a
// plain copy.
async function storableResponse(response) {
  if (!response.redirected) return response;
  return new Response(await response.blob(), {
    status: response.status,
    statusText: response.statusText,
    headers: response.headers,
  });
}

async function networkFirstNavigation(request, event) {
  const appShell = isAppShellNavigation(request);
  try {
    const response = await fetch(request);
    if (shouldCache(response) && new URL(request.url).origin === self.location.origin) {
      const copy = response.clone();
      const updatePromise = (async () => {
        const cache = await caches.open(SHELL_CACHE);
        const stored = await storableResponse(copy);
        if (appShell) {
          await Promise.all([
            cache.put(NAVIGATION_FALLBACK, stored.clone()),
            cache.put("./", stored),
          ]);
        } else {
          await cache.put(navigationKey(request), stored);
        }
      })().catch(() => undefined);
      if (event && typeof event.waitUntil === "function") {
        event.waitUntil(updatePromise);
      }
    }
    return response;
  } catch (_error) {
    const cache = await caches.open(SHELL_CACHE);
    const own = appShell
      ? null
      : await cache.match(navigationKey(request), { ignoreSearch: true });
    if (own) return own;
    // The app is the offline answer for a tab, never for a frame.
    if (request.destination && request.destination !== "document") {
      return Response.error();
    }
    return (
      (await cache.match(NAVIGATION_FALLBACK, { ignoreSearch: true })) ||
      (await cache.match("./", { ignoreSearch: true })) ||
      Response.error()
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

// A new version takes over only when every open MarkV tab says it is hidden
// and has nothing in progress: activation deletes the old caches, so a tab
// still running the old page must be able to reload straight away. A tab
// that can't answer (an older build, a frozen tab) counts as busy.
const IDLE_REPLY_MS = 1500;
let idleActivation = null;

function askTabIfIdle(client) {
  return new Promise((resolve) => {
    const channel = new MessageChannel();
    const timer = setTimeout(() => resolve(false), IDLE_REPLY_MS);
    channel.port1.onmessage = (event) => {
      clearTimeout(timer);
      resolve(Boolean(event.data && event.data.idle === true));
    };
    client.postMessage({ type: "UPDATE_IDLE_CHECK" }, [channel.port2]);
  });
}

async function activateIfEveryTabIdle() {
  const clients = await self.clients.matchAll({
    type: "window",
    includeUncontrolled: true,
  });
  const tabs = clients.filter(
    (client) =>
      client.frameType !== "nested" && APP_SHELL_URLS.has(navigationKey(client)),
  );
  const answers = await Promise.all(tabs.map(askTabIfIdle));
  if (tabs.length && answers.every(Boolean)) await self.skipWaiting();
}

self.addEventListener("message", (event) => {
  const type = event.data && event.data.type;
  if (type === "ACTIVATE_WHEN_IDLE") {
    idleActivation =
      idleActivation ||
      activateIfEveryTabIdle().finally(() => {
        idleActivation = null;
      });
    event.waitUntil(idleActivation);
  } else if (type === "SKIP_WAITING") {
    // ponytail: only pages from builds before quiet updates send this (their
    // Refresh button). Drop it once those builds are gone.
    self.skipWaiting();
  }
});

self.addEventListener("sync", (event) => {
  if (event.tag === "markv-flush-queue") {
    event.waitUntil(Promise.resolve());
  }
});
