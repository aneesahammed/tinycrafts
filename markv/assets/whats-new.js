/*
 * whats-new.js: the gift at the foot of the Files rail.
 *
 * The changelog page is the one source of truth: its first
 * <li class="release" id="..."> is the newest entry. When that id differs
 * from the one the reader last opened, <html data-whats-new="unseen"> is
 * set and CSS shows the gift and its dot (or a dot on the ⋯ button where
 * there is no rail). Opening What's new from anywhere records the id.
 */
(function (root, factory) {
  var api = factory();
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  root.MarkVWhatsNew = api;
})(typeof globalThis !== "undefined" ? globalThis : window, function () {
  "use strict";

  var SEEN_KEY = "markv-whats-new-seen";

  function latestReleaseId(html) {
    var match = /<li class="release" id="([^"]+)"/.exec(String(html || ""));
    return match ? match[1] : "";
  }

  // Unseen on a first visit (nothing stored) and after any new entry.
  function hasUnseen(latestId, seenId) {
    return Boolean(latestId) && latestId !== seenId;
  }

  function init() {
    var docEl = document.documentElement;
    var latest = "";

    function markSeen() {
      docEl.removeAttribute("data-whats-new");
      if (!latest) return;
      try {
        localStorage.setItem(SEEN_KEY, latest);
      } catch (_) {}
    }

    // Real links (the gift, and #changelogLink, which the ⋯ menu item and
    // the mobile sheet both open), so this catches every way in.
    document.addEventListener("click", function (event) {
      var link = event.target.closest && event.target.closest('a[href="changelog/"]');
      if (link) markSeen();
    });

    fetch("changelog/", { cache: "no-cache" })
      .then(function (res) {
        return res.ok ? res.text() : "";
      })
      .then(function (html) {
        latest = latestReleaseId(html);
        var seen = null;
        try {
          seen = localStorage.getItem(SEEN_KEY);
        } catch (_) {}
        if (hasUnseen(latest, seen)) docEl.setAttribute("data-whats-new", "unseen");
      })
      // ponytail: offline or blocked means no dot, nothing else to do.
      .catch(function () {});
  }

  if (typeof document !== "undefined") {
    var start = function () {
      (window.requestIdleCallback || setTimeout)(init);
    };
    if (document.readyState === "complete") start();
    else window.addEventListener("load", start, { once: true });
  }

  return { SEEN_KEY: SEEN_KEY, latestReleaseId: latestReleaseId, hasUnseen: hasUnseen };
});
