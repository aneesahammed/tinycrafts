(function () {
  "use strict";

  var PRIMARY_HANDLE_DB_NAME = "markv-pwa";
  var PRIMARY_HANDLE_DB_VERSION = 1;
  var PRIMARY_HANDLE_STORE = "handles";
  var PRIMARY_HANDLE_KEY = "primary-file";
  var PRIMARY_HANDLE_SESSION_KEY = "markv-pwa-primary-handle";
  var BACKGROUND_SYNC_TAG = "markv-flush-queue";

  var pendingSharedContent = parsePendingSharedContent();
  var appReady = false;
  var restoreInFlight = false;
  // Quiet updates: MarkV never asks people to refresh. A waiting version is
  // applied only while every MarkV tab is hidden and idle (sw.js checks them
  // all), and each tab reloads itself only while it is hidden and idle.
  var UPDATE_RETRY_MS = 60 * 1000;
  var UPDATE_CHECK_MS = 30 * 60 * 1000;
  var swRegistration = null;
  var hadController = false;
  var reloadPending = false;
  var reloading = false;
  var retryTimer = 0;
  var lastUpdateCheck = Date.now();
  var pendingWorkChecks = [];

  function readSessionValue(key) {
    try {
      return window.sessionStorage.getItem(key);
    } catch (_error) {
      return null;
    }
  }

  function writeSessionValue(key, value) {
    try {
      window.sessionStorage.setItem(key, value);
    } catch (_error) {}
  }

  function removeSessionValue(key) {
    try {
      window.sessionStorage.removeItem(key);
    } catch (_error) {}
  }

  function setPrimaryHandleRestoreMarker(enabled) {
    if (enabled) {
      writeSessionValue(PRIMARY_HANDLE_SESSION_KEY, "1");
      return;
    }
    removeSessionValue(PRIMARY_HANDLE_SESSION_KEY);
  }

  function shouldRestorePrimaryHandle() {
    return readSessionValue(PRIMARY_HANDLE_SESSION_KEY) === "1";
  }

  function parsePendingSharedContent() {
    var url;
    try {
      url = new URL(window.location.href);
    } catch (_error) {
      return null;
    }

    var title = url.searchParams.get("title");
    var text = url.searchParams.get("text");
    var sharedUrl = url.searchParams.get("url");
    if (!title && !text && !sharedUrl) {
      return null;
    }

    return {
      title: title || "",
      text: text || "",
      url: sharedUrl || "",
    };
  }

  function openHandleDb() {
    return new Promise(function (resolve, reject) {
      if (typeof indexedDB === "undefined") {
        reject(new Error("IndexedDB is unavailable."));
        return;
      }

      var request = indexedDB.open(
        PRIMARY_HANDLE_DB_NAME,
        PRIMARY_HANDLE_DB_VERSION,
      );
      request.onupgradeneeded = function () {
        var db = request.result;
        if (!db.objectStoreNames.contains(PRIMARY_HANDLE_STORE)) {
          db.createObjectStore(PRIMARY_HANDLE_STORE);
        }
      };
      request.onsuccess = function () {
        resolve(request.result);
      };
      request.onerror = function () {
        reject(request.error);
      };
    });
  }

  function storePrimaryHandle(handle) {
    return openHandleDb().then(function (db) {
      return new Promise(function (resolve, reject) {
        var tx = db.transaction(PRIMARY_HANDLE_STORE, "readwrite");
        tx.objectStore(PRIMARY_HANDLE_STORE).put(handle, PRIMARY_HANDLE_KEY);
        tx.oncomplete = function () {
          db.close();
          resolve();
        };
        tx.onerror = function () {
          db.close();
          reject(tx.error);
        };
      });
    });
  }

  function loadPrimaryHandle() {
    return openHandleDb().then(function (db) {
      return new Promise(function (resolve, reject) {
        var tx = db.transaction(PRIMARY_HANDLE_STORE, "readonly");
        var request = tx.objectStore(PRIMARY_HANDLE_STORE).get(PRIMARY_HANDLE_KEY);
        request.onsuccess = function () {
          var result = request.result || null;
          db.close();
          resolve(result);
        };
        request.onerror = function () {
          db.close();
          reject(request.error);
        };
      });
    });
  }

  function clearPrimaryHandle() {
    return openHandleDb().then(function (db) {
      return new Promise(function (resolve, reject) {
        var tx = db.transaction(PRIMARY_HANDLE_STORE, "readwrite");
        tx.objectStore(PRIMARY_HANDLE_STORE).delete(PRIMARY_HANDLE_KEY);
        tx.oncomplete = function () {
          db.close();
          resolve();
        };
        tx.onerror = function () {
          db.close();
          reject(tx.error);
        };
      });
    });
  }

  function rememberPrimaryFileHandle(handle) {
    if (!handle) {
      forgetPrimaryFileHandle();
      return;
    }

    setPrimaryHandleRestoreMarker(true);
    storePrimaryHandle(handle).catch(function (error) {
      console.warn("[pwa] failed to persist file handle", error);
    });
  }

  function forgetPrimaryFileHandle() {
    setPrimaryHandleRestoreMarker(false);
    clearPrimaryHandle().catch(function (error) {
      console.warn("[pwa] failed to clear file handle", error);
    });
  }

  function getHooks() {
    return window.markvPWAHooks || null;
  }

  function requestLifecycleFlush(reason) {
    var hooks = getHooks();
    if (!hooks) return;

    try {
      if (typeof hooks.flushSessionDraft === "function") {
        hooks.flushSessionDraft();
      }
    } catch (error) {
      console.warn("[pwa] draft flush failed", error);
    }

    try {
      if (typeof hooks.flushPendingWrites === "function") {
        return Promise.resolve(hooks.flushPendingWrites({ reason: reason })).catch(
          function (error) {
            console.warn("[pwa] pending write flush failed", error);
          },
        );
      }
    } catch (error) {
      console.warn("[pwa] pending write flush threw", error);
    }
  }

  function wireLifecycleFlush() {
    document.addEventListener("visibilitychange", function () {
      if (document.visibilityState === "hidden") {
        requestLifecycleFlush("visibility-hidden");
      }
    });

    window.addEventListener("pagehide", function () {
      requestLifecycleFlush("pagehide");
    });
  }

  // What would a reload cut off in this tab? "" means nothing. Each part of
  // the app registers its own check with MarkVPWA.addPendingWorkCheck.
  function pendingWork() {
    for (var i = 0; i < pendingWorkChecks.length; i++) {
      try {
        var reason = String(pendingWorkChecks[i]() || "");
        if (reason) return reason;
      } catch (error) {
        console.warn("[pwa] pending work check failed", error);
        return "unknown";
      }
    }
    return "";
  }

  function isIdleInBackground() {
    return document.visibilityState === "hidden" && !pendingWork();
  }

  // sw.js asks every tab before a new version takes over. Drafts are saved
  // before answering, so the reload that follows loses nothing.
  function answerIdleCheck(event) {
    var data = event.data;
    var port = event.ports && event.ports[0];
    if (!data || data.type !== "UPDATE_IDLE_CHECK" || !port) return;
    if (!isIdleInBackground()) {
      port.postMessage({ idle: false });
      return;
    }
    Promise.resolve(requestLifecycleFlush("update")).then(function () {
      port.postMessage({ idle: isIdleInBackground() });
    });
  }

  function requestQuietUpdate() {
    var waiting = swRegistration && swRegistration.waiting;
    if (!waiting || !navigator.serviceWorker.controller) return;
    if (!isIdleInBackground()) return;
    waiting.postMessage({ type: "ACTIVATE_WHEN_IDLE" });
  }

  // This page still runs the old version under the new worker.
  function reloadWhenIdle() {
    if (!reloadPending || reloading || !isIdleInBackground()) return;
    reloading = true;
    Promise.resolve(requestLifecycleFlush("update")).then(function () {
      if (isIdleInBackground()) {
        var hooks = getHooks();
        if (hooks && typeof hooks.saveViewForReload === "function") {
          try {
            hooks.saveViewForReload();
          } catch (error) {
            console.warn("[pwa] saving the view failed", error);
          }
        }
        window.location.reload();
      } else {
        reloading = false;
      }
    });
  }

  function checkForUpdate() {
    if (!swRegistration || Date.now() - lastUpdateCheck < UPDATE_CHECK_MS) return;
    lastUpdateCheck = Date.now();
    Promise.resolve(swRegistration.update()).catch(function () {});
  }

  // While hidden, keep trying: an answer may be "busy" now and idle later.
  function onHidden() {
    window.clearTimeout(retryTimer);
    if (document.visibilityState !== "hidden") return;
    reloadWhenIdle();
    requestQuietUpdate();
    checkForUpdate();
    retryTimer = window.setTimeout(onHidden, UPDATE_RETRY_MS);
  }

  function wireServiceWorkerLifecycle(registration) {
    if (!registration || swRegistration) return;
    swRegistration = registration;

    registration.addEventListener("updatefound", function () {
      var installing = registration.installing;
      if (!installing) return;
      installing.addEventListener("statechange", function () {
        if (installing.state === "installed") requestQuietUpdate();
      });
    });

    navigator.serviceWorker.addEventListener("message", answerIdleCheck);
    navigator.serviceWorker.addEventListener("controllerchange", function () {
      // clients.claim() also fires this on the very first install; that
      // page is already the current version and needs no reload.
      if (!hadController) {
        hadController = true;
        return;
      }
      reloadPending = true;
      reloadWhenIdle();
    });
    document.addEventListener("visibilitychange", onHidden);
    onHidden();
  }

  function registerBackgroundSync(registration) {
    if (!registration || !("sync" in registration)) {
      return Promise.resolve();
    }

    return registration.sync
      .register(BACKGROUND_SYNC_TAG)
      .catch(function (_error) {});
  }

  function registerServiceWorker() {
    if (!("serviceWorker" in navigator)) {
      return Promise.resolve(null);
    }

    return navigator.serviceWorker
      .register("./sw.js", { scope: "./" })
      .then(function (registration) {
        wireServiceWorkerLifecycle(registration);
        return registerBackgroundSync(registration).then(function () {
          return registration;
        });
      })
      .catch(function (error) {
        console.warn("[pwa] service worker registration failed", error);
        return null;
      });
  }

  function restorePrimaryHandleIfEligible() {
    var hooks = getHooks();
    if (
      restoreInFlight ||
      !appReady ||
      !shouldRestorePrimaryHandle() ||
      !hooks ||
      typeof hooks.restorePrimaryFileHandle !== "function"
    ) {
      return;
    }

    restoreInFlight = true;
    loadPrimaryHandle()
      .then(function (handle) {
        if (!handle) {
          forgetPrimaryFileHandle();
          return;
        }
        hooks.restorePrimaryFileHandle(handle);
      })
      .catch(function (error) {
        console.warn("[pwa] failed to restore file handle", error);
      })
      .finally(function () {
        restoreInFlight = false;
      });
  }

  function initAfterLoad() {
    hadController = Boolean(
      navigator.serviceWorker && navigator.serviceWorker.controller,
    );
    registerServiceWorker();
    restorePrimaryHandleIfEligible();
  }

  window.MarkVPWA = window.MarkVPWA || {};
  window.MarkVPWA.consumePendingSharedContent = function () {
    var next = pendingSharedContent;
    pendingSharedContent = null;
    return next;
  };
  window.MarkVPWA.shouldRestorePrimaryFileHandle = shouldRestorePrimaryHandle;
  window.MarkVPWA.rememberPrimaryFileHandle = rememberPrimaryFileHandle;
  window.MarkVPWA.forgetPrimaryFileHandle = forgetPrimaryFileHandle;
  // What a reload would interrupt right now, or "": for debugging and tests.
  window.MarkVPWA.pendingWork = pendingWork;
  window.MarkVPWA.addPendingWorkCheck = function (check) {
    if (typeof check === "function") pendingWorkChecks.push(check);
  };

  document.addEventListener("markv:ready", function () {
    appReady = true;
    restorePrimaryHandleIfEligible();
  });

  wireLifecycleFlush();

  if (document.readyState === "complete") {
    initAfterLoad();
  } else {
    window.addEventListener("load", initAfterLoad, { once: true });
  }
})();
