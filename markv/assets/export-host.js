(function () {
  "use strict";

  function getCore() {
    return window.MarkVExportCore || null;
  }

  // Split-button last-used-format memory. Persisted across sessions so
  // the main button's default action matches the user's habit.
  const FORMAT_STORAGE_KEY = "markv-export-last-format";
  let cachedLastFormat = null;
  function getLastFormat() {
    if (cachedLastFormat) return cachedLastFormat;
    try {
      const v =
        window.localStorage &&
        window.localStorage.getItem(FORMAT_STORAGE_KEY);
      cachedLastFormat = v === "md" || v === "html" ? v : "pdf";
    } catch (_error) {
      cachedLastFormat = "pdf";
    }
    return cachedLastFormat;
  }
  function setLastFormat(format) {
    cachedLastFormat = format === "md" || format === "html" ? format : "pdf";
    try {
      if (window.localStorage) {
        window.localStorage.setItem(FORMAT_STORAGE_KEY, cachedLastFormat);
      }
    } catch (_error) {
      /* storage unavailable — non-fatal */
    }
  }

  function focusSafely(element, options) {
    if (!element || typeof element.focus !== "function") return;
    try {
      element.focus(options || { preventScroll: true });
    } catch (_error) {
      element.focus();
    }
  }

  function raf() {
    return new Promise(function (resolve) {
      if (typeof window.requestAnimationFrame !== "function") {
        window.setTimeout(resolve, 0);
        return;
      }
      window.requestAnimationFrame(resolve);
    });
  }

  function wait(ms) {
    return new Promise(function (resolve) {
      window.setTimeout(resolve, ms);
    });
  }

  async function waitForNextPaint() {
    await raf();
    await raf();
  }

  function setStatus(env, message, options) {
    if (env && typeof env.setStatus === "function") {
      env.setStatus(message, options || {});
    }
  }

  function getMarkdown(env) {
    return env.els && env.els.editor ? env.els.editor.value || "" : "";
  }

  function hasMarkdown(env) {
    const core = getCore();
    const markdown = getMarkdown(env);
    return core ? !core.isBlankMarkdown(markdown) : Boolean(markdown.trim());
  }

  function getBaseName(env) {
    const core = getCore();
    if (!core) return "untitled";
    return core.deriveExportBaseName({
      currentName: env.state && env.state.currentName,
      markdown: getMarkdown(env),
    });
  }

  function setElementDisabled(element, disabled) {
    if (!element) return;
    element.disabled = Boolean(disabled);
    element.setAttribute("aria-disabled", disabled ? "true" : "false");
  }

  function setPanelHidden(host, hidden) {
    // aria-expanded lives on the caret now (it's the menu trigger),
    // not the main button (which directly executes the last format).
    const panel = host.elements.panel;
    const caret = host.elements.caret;
    if (!panel) return;
    panel.hidden = hidden;
    if (caret) caret.setAttribute("aria-expanded", hidden ? "false" : "true");
  }

  function queryElements() {
    return {
      button: document.getElementById("exportBtn"),
      label: document.getElementById("exportLabel"),
      caret: document.getElementById("exportCaretBtn"),
      panel: document.getElementById("exportMenu"),
      pdfButton: document.getElementById("exportPdfBtn"),
      markdownButton: document.getElementById("exportMarkdownBtn"),
      htmlButton: document.getElementById("exportHtmlBtn"),
      copyMarkdownButton: document.getElementById("copyMarkdownBtn"),
      copyRichButton: document.getElementById("copyRichBtn"),
    };
  }

  // Writes several formats in one clipboard entry. Values may be promises:
  // the write has to start inside the click (Safari insists), but the HTML
  // is ready only after the preview settles. Without ClipboardItem, a copy
  // event carries the same formats.
  async function writeClipboard(formats) {
    const types = Object.keys(formats);
    if (
      window.isSecureContext &&
      typeof window.ClipboardItem === "function" &&
      navigator.clipboard &&
      typeof navigator.clipboard.write === "function"
    ) {
      const data = {};
      types.forEach(function (type) {
        data[type] = Promise.resolve(formats[type]).then(function (text) {
          return new Blob([text], { type: type });
        });
      });
      try {
        await navigator.clipboard.write([new window.ClipboardItem(data)]);
        return true;
      } catch (_error) {}
    }
    const values = await Promise.all(types.map(function (type) {
      return formats[type];
    }));
    let copied = false;
    function onCopy(event) {
      types.forEach(function (type, index) {
        event.clipboardData.setData(type, values[index]);
      });
      event.preventDefault();
      copied = true;
    }
    document.addEventListener("copy", onCopy, true);
    try {
      document.execCommand("copy");
    } catch (_error) {
    } finally {
      document.removeEventListener("copy", onCopy, true);
    }
    return copied;
  }

  function captureRestoreState(env) {
    const editor = env.els && env.els.editor;
    const previewPane = env.els && env.els.previewPane;
    const focused =
      document.activeElement instanceof HTMLElement
        ? document.activeElement
        : null;
    return {
      wasEditMode:
        typeof env.isEditModeActive === "function" && env.isEditModeActive(),
      mode: typeof env.getMode === "function" ? env.getMode() : "edit",
      focused,
      scrollX: window.scrollX || 0,
      scrollY: window.scrollY || 0,
      previewScrollTop: previewPane ? previewPane.scrollTop : 0,
      previewScrollLeft: previewPane ? previewPane.scrollLeft : 0,
      editorSelectionStart: editor ? editor.selectionStart : 0,
      editorSelectionEnd: editor ? editor.selectionEnd : 0,
      editorScrollTop: editor ? editor.scrollTop : 0,
      title: document.title,
    };
  }

  async function restoreState(env, snapshot) {
    if (!snapshot) return;
    if (
      snapshot.wasEditMode &&
      typeof env.setMode === "function" &&
      !(typeof env.isEditModeActive === "function" && env.isEditModeActive())
    ) {
      env.setMode(snapshot.mode);
      await waitForNextPaint();
    }

    const editor = env.els && env.els.editor;
    if (snapshot.wasEditMode && editor) {
      try {
        editor.setSelectionRange(
          snapshot.editorSelectionStart,
          snapshot.editorSelectionEnd,
        );
      } catch (_error) {}
      editor.scrollTop = snapshot.editorScrollTop;
    }

    const previewPane = env.els && env.els.previewPane;
    if (previewPane) {
      // Not a scroll by the reader, so Split must not let it lead.
      if (snapshot.mode === "split" && typeof env.placeSplitPane === "function") {
        env.placeSplitPane("preview", snapshot.previewScrollTop);
      } else {
        previewPane.scrollTop = snapshot.previewScrollTop;
      }
      previewPane.scrollLeft = snapshot.previewScrollLeft;
    }
    window.scrollTo(snapshot.scrollX, snapshot.scrollY);
    focusSafely(snapshot.focused);
  }

  async function waitForMermaid(env) {
    const core = getCore();
    const root = env.els && env.els.preview;
    if (!core || !root) return;
    const timeoutAt = Date.now() + core.MERMAID_READY_TIMEOUT_MS;
    let lastMessage = "";

    while (Date.now() < timeoutAt) {
      const state = core.getMermaidReadiness(root);
      if (!state.pending) return;
      const message =
        "Preparing diagrams... " + state.ready + " of " + state.total;
      if (message !== lastMessage) {
        setStatus(env, message, { announce: false });
        lastMessage = message;
      }
      await wait(120);
    }
  }

  async function waitForImages(env) {
    const core = getCore();
    const root = env.els && env.els.preview;
    if (!core || !root) return;
    const timeoutAt = Date.now() + core.IMAGE_READY_TIMEOUT_MS;
    while (Date.now() < timeoutAt) {
      const state = core.getImageReadiness(root);
      if (!state.pending) return;
      await wait(100);
    }
  }

  async function preparePreview(env) {
    if (
      typeof env.isEditModeActive === "function" &&
      env.isEditModeActive() &&
      typeof env.setMode === "function"
    ) {
      env.setMode("preview");
    }
    if (typeof env.renderCurrentPreview === "function") {
      env.renderCurrentPreview();
    }
    await waitForNextPaint();
    if (typeof env.renderMermaidForExport === "function") {
      await env.renderMermaidForExport();
    }
    await waitForMermaid(env);
    await waitForImages(env);
    await waitForNextPaint();
  }

  function replaceBrokenImages(sourceRoot, cloneRoot) {
    if (!sourceRoot || !cloneRoot) return;
    const sourceImages = Array.from(sourceRoot.querySelectorAll("img"));
    const cloneImages = Array.from(cloneRoot.querySelectorAll("img"));
    sourceImages.forEach(function (image, index) {
      if (!image.complete || image.naturalWidth !== 0) return;
      const clone = cloneImages[index];
      if (!clone || !clone.parentNode) return;
      const fallback = document.createElement("figure");
      fallback.className = "export-image-fallback";
      const caption = document.createElement("figcaption");
      caption.textContent =
        (image.getAttribute("alt") || "Image") +
        " could not be loaded for export.";
      fallback.appendChild(caption);
      const src = image.getAttribute("src");
      if (src) {
        const code = document.createElement("code");
        code.textContent = src;
        fallback.appendChild(code);
      }
      clone.parentNode.replaceChild(fallback, clone);
    });
  }

  // Copy of the rendered preview without app-only controls or ids.
  function cloneDocumentArticle(env) {
    const core = getCore();
    const source = env.els && env.els.preview;
    const article = document.createElement("article");
    article.className = "markdown-body export-print-document";
    article.innerHTML = source ? source.innerHTML : "";
    article.querySelectorAll("[id]").forEach(function (element) {
      if (element.closest("svg")) return;
      element.removeAttribute("id");
    });
    article.querySelectorAll(".mermaid-inline-action, [data-welcome-ui], .welcome-underline, .heading-anchor, .code-chrome").forEach(function (element) {
      element.remove();
    });
    replaceBrokenImages(source, article);
    if (core) core.markTimedOutMermaidBlocks(article);
    return article;
  }

  function createPrintRoot(env, baseName) {
    const existing = document.getElementById("markvExportPrintRoot");
    if (existing) existing.remove();

    const root = document.createElement("section");
    root.id = "markvExportPrintRoot";
    root.className = "export-print-root";
    root.setAttribute("aria-label", "Exported document");
    root.dataset.exportFileName = baseName;
    root.appendChild(cloneDocumentArticle(env));

    document.body.appendChild(root);
    return root;
  }

  // ponytail: @font-face is skipped; relative font URLs break in a standalone
  // file and the serif fallback stack applies. Inline fonts as data URIs if asked.
  function collectExportCss() {
    const core = getCore();
    const css = [];
    const links = [];
    function keep(rules) {
      const out = [];
      Array.from(rules || []).forEach(function (rule) {
        if (rule.type === 1 && core.isExportableSelector(rule.selectorText)) {
          out.push(rule.cssText);
        } else if (rule.type === 4) {
          const inner = keep(rule.cssRules);
          if (inner.length) {
            out.push("@media " + rule.conditionText + " {\n" + inner.join("\n") + "\n}");
          }
        }
      });
      return out;
    }
    Array.from(document.styleSheets).forEach(function (sheet) {
      let rules = null;
      try {
        rules = sheet.cssRules;
      } catch (_error) {
        rules = null;
      }
      if (rules) css.push.apply(css, keep(rules));
      else if (sheet.href) links.push(sheet.href);
    });
    return { css: css.join("\n"), links: links };
  }

  function readAsDataUrl(blob) {
    return new Promise(function (resolve, reject) {
      const reader = new FileReader();
      reader.onload = function () { resolve(reader.result); };
      reader.onerror = function () { reject(reader.error); };
      reader.readAsDataURL(blob);
    });
  }

  function removePrintRoot() {
    const root = document.getElementById("markvExportPrintRoot");
    if (root) root.remove();
  }

  function createDownload(filename, blob) {
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = filename;
    anchor.rel = "noopener";
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
    window.setTimeout(function () {
      URL.revokeObjectURL(url);
    }, 1000);
  }

  window.MarkVExportHostFactory = function createExportHost(env) {
    const source = env || {};
    const host = {
      elements: queryElements(),
      busy: false,
      cleanupTimer: 0,
      fallbackTimer: 0,
      hardTimer: 0,
    };

    function setBusy(value) {
      host.busy = Boolean(value);
      if (source.state) source.state.exportInFlight = host.busy;
      syncUi();
    }

    function ensureElements() {
      const el = host.elements;
      if (el && el.button && el.button.isConnected !== false) return el;
      host.elements = queryElements();
      return host.elements;
    }

    function syncUi() {
      const el = ensureElements();
      const hasContent = /\S/.test(getMarkdown(source));
      const disabled = host.busy || !hasContent;
      setElementDisabled(el.button, disabled);
      setElementDisabled(el.caret, disabled);
      setElementDisabled(el.pdfButton, disabled);
      setElementDisabled(el.markdownButton, disabled);
      setElementDisabled(el.htmlButton, disabled);
      setElementDisabled(el.copyMarkdownButton, disabled);
      setElementDisabled(el.copyRichButton, disabled);
      [
        el.button,
        el.caret,
        el.pdfButton,
        el.markdownButton,
        el.htmlButton,
        el.copyMarkdownButton,
        el.copyRichButton,
      ]
        .filter(Boolean)
        .forEach(function (element) {
          element.classList.toggle("is-busy", host.busy);
          element.setAttribute("aria-busy", host.busy ? "true" : "false");
        });

      // Reflect the last-used format in the main label, mark the active
      // row inside the menu, and update the tooltip accordingly.
      const fmt = getLastFormat();
      const isMd = fmt === "md";
      const formatName = isMd ? "Markdown" : fmt === "html" ? "HTML" : "PDF";
      if (el.label) {
        el.label.textContent =
          "Export " + (isMd ? "MD" : formatName);
      }
      if (el.pdfButton) {
        el.pdfButton.classList.toggle("is-active", fmt === "pdf");
      }
      if (el.markdownButton) {
        el.markdownButton.classList.toggle("is-active", isMd);
      }
      if (el.htmlButton) {
        el.htmlButton.classList.toggle("is-active", fmt === "html");
      }
      if (el.button) {
        el.button.title = host.busy
          ? "An export is already being prepared"
          : hasContent
            ? "Export as " + formatName
            : "Add markdown content before exporting";
      }
    }

    function showPanel() {
      syncUi();
      const trigger = host.elements.caret || host.elements.button;
      if (!host.elements.panel || !trigger || trigger.disabled) return;
      setPanelHidden(host, false);
      window.requestAnimationFrame(function () {
        focusSafely(host.elements.pdfButton);
      });
    }

    function hidePanel(options) {
      options = options || {};
      const panel = host.elements.panel;
      if (
        panel &&
        panel.contains(document.activeElement) &&
        document.activeElement &&
        typeof document.activeElement.blur === "function"
      ) {
        document.activeElement.blur();
      }
      setPanelHidden(host, true);
      if (options.restoreFocus !== false) {
        // Caret is the menu trigger — focus returns there.
        focusSafely(host.elements.caret || host.elements.button);
      }
    }

    function togglePanel() {
      const trigger = host.elements.caret || host.elements.button;
      if (!host.elements.panel || !trigger || trigger.disabled) return;
      if (host.elements.panel.hidden) showPanel();
      else hidePanel({ restoreFocus: true });
    }

    async function exportMarkdown() {
      const core = getCore();
      if (!core) return false;
      if (host.busy) {
        setStatus(source, "Export is already in progress.", { announce: true });
        return false;
      }
      const markdown = getMarkdown(source);
      if (core.isBlankMarkdown(markdown)) {
        setStatus(source, "Add markdown content before exporting.", {
          announce: true,
        });
        return false;
      }
      const filename = core.withExtension(getBaseName(source), ".md");
      createDownload(
        filename,
        new Blob([markdown], { type: "text/markdown;charset=utf-8" }),
      );
      hidePanel({ restoreFocus: true });
      setStatus(source, "Markdown export downloaded.", { announce: true });
      return true;
    }

    function libraryImage(url) {
      return typeof source.getLibraryImageFile === "function"
        ? source.getLibraryImageFile(url)
        : null;
    }

    function canCopy() {
      if (host.busy) {
        setStatus(source, "Export is already in progress.", { announce: true });
        return false;
      }
      if (!/\S/.test(getMarkdown(source))) {
        setStatus(source, "Add markdown content before copying.", {
          announce: true,
        });
        return false;
      }
      return true;
    }

    function reportCopy(copied, what) {
      setStatus(
        source,
        copied
          ? "Copied " + what + "."
          : "Copy failed. Your browser blocked the clipboard.",
        { announce: true, kind: copied ? undefined : "error" },
      );
      return copied;
    }

    async function copyMarkdown() {
      if (!canCopy()) return false;
      const markdown = getMarkdown(source);
      hidePanel({ restoreFocus: true });
      return reportCopy(
        await writeClipboard({ "text/plain": markdown }),
        "the Markdown",
      );
    }

    // innerText needs layout, so the copy is read off-screen. Diagrams are
    // dropped: their labels would come out as loose words.
    function readableText(article) {
      const holder = article.cloneNode(true);
      holder.querySelectorAll("svg").forEach(function (svg) {
        svg.remove();
      });
      holder.style.cssText = "position:fixed;left:-10000px;top:0;width:720px";
      document.body.appendChild(holder);
      const text = holder.innerText.replace(/\n{3,}/g, "\n\n").trim();
      holder.remove();
      return text;
    }

    // What you see: formatted where HTML pastes (Docs, Notion, email), the
    // readable text elsewhere. Copy as Markdown is the one with syntax.
    async function copyRichText() {
      const core = getCore();
      if (!core || !canCopy()) return false;
      const restore = captureRestoreState(source);
      hidePanel({ restoreFocus: true });
      setBusy(true);
      const page = (async function () {
        try {
          await preparePreview(source);
          const article = cloneDocumentArticle(source);
          await core.inlineBlobImages(article, libraryImage, readAsDataUrl);
          return { html: article.innerHTML, text: readableText(article) };
        } finally {
          await restoreState(source, restore);
          setBusy(false);
        }
      })();
      let copied = false;
      try {
        copied = await writeClipboard({
          "text/html": page.then(function (p) { return p.html; }),
          "text/plain": page.then(function (p) { return p.text; }),
        });
      } catch (_error) {}
      return reportCopy(copied, "the document");
    }

    async function exportHtml() {
      const core = getCore();
      if (!core) return false;
      if (host.busy) {
        setStatus(source, "Export is already in progress.", { announce: true });
        return false;
      }
      if (core.isBlankMarkdown(getMarkdown(source))) {
        setStatus(source, "Add markdown content before exporting.", {
          announce: true,
        });
        return false;
      }
      const restore = captureRestoreState(source);
      const baseName = getBaseName(source);
      hidePanel({ restoreFocus: true });
      setBusy(true);
      setStatus(source, "Preparing HTML export...", { announce: true });
      try {
        await preparePreview(source);
        const article = cloneDocumentArticle(source);
        await core.inlineBlobImages(article, libraryImage, readAsDataUrl);
        const styles = collectExportCss();
        const html = core.buildStandaloneHtml({
          title: baseName,
          theme: document.documentElement.dataset.theme || "light",
          css: styles.css,
          links: styles.links,
          bodyHtml: article.innerHTML,
        });
        createDownload(
          core.withExtension(baseName, ".html"),
          new Blob([html], { type: "text/html;charset=utf-8" }),
        );
        setStatus(source, "HTML export downloaded.", { announce: true });
        return true;
      } catch (error) {
        setStatus(
          source,
          "HTML export failed: " +
            (error && error.message ? error.message : String(error)),
          { announce: true, kind: "error" },
        );
        return false;
      } finally {
        await restoreState(source, restore);
        setBusy(false);
      }
    }

    async function exportPdf() {
      const core = getCore();
      if (!core) return false;
      if (host.busy) {
        setStatus(source, "Export is already in progress.", { announce: true });
        return false;
      }
      const markdown = getMarkdown(source);
      if (core.isBlankMarkdown(markdown)) {
        setStatus(source, "Add markdown content before exporting.", {
          announce: true,
        });
        return false;
      }

      const restore = captureRestoreState(source);
      const baseName = getBaseName(source);
      let cleaned = false;

      function cleanup(options) {
        options = options || {};
        if (cleaned) return;
        cleaned = true;
        window.clearTimeout(host.cleanupTimer);
        window.clearTimeout(host.fallbackTimer);
        window.clearTimeout(host.hardTimer);
        window.removeEventListener("afterprint", cleanup);
        window.removeEventListener("focus", scheduleFallbackCleanup);
        document.removeEventListener("visibilitychange", onVisibilityChange);
        document.body.classList.remove("export-pdf-active");
        removePrintRoot();
        document.title = restore.title;
        restoreState(source, restore).finally(function () {
          setBusy(false);
          if (options.status !== false) {
            setStatus(source, "Export finished.", { announce: false });
          }
        });
      }

      function scheduleFallbackCleanup() {
        window.clearTimeout(host.fallbackTimer);
        host.fallbackTimer = window.setTimeout(
          cleanup,
          core.PRINT_DIALOG_FALLBACK_MS,
        );
      }

      function onVisibilityChange() {
        if (document.visibilityState === "visible") scheduleFallbackCleanup();
      }

      try {
        hidePanel({ restoreFocus: true });
        setBusy(true);
        setStatus(source, "Preparing PDF export...", { announce: true });
        await preparePreview(source);
        createPrintRoot(source, baseName);
        document.title = baseName;
        document.body.classList.add("export-pdf-active");
        await waitForNextPaint();

        window.addEventListener("afterprint", cleanup, { once: true });
        window.addEventListener("focus", scheduleFallbackCleanup);
        document.addEventListener("visibilitychange", onVisibilityChange);
        host.hardTimer = window.setTimeout(cleanup, core.PRINT_HARD_WATCHDOG_MS);
        setStatus(source, core.getPlatformPrintMessage(window.navigator), {
          announce: true,
        });

        if (typeof window.print !== "function") {
          throw new Error("This browser does not expose window.print().");
        }
        window.print();
        scheduleFallbackCleanup();
        return true;
      } catch (error) {
        cleanup({ status: false });
        setStatus(
          source,
          "PDF export failed: " +
            (error && error.message ? error.message : String(error)),
          { announce: true, kind: "error" },
        );
        return false;
      }
    }

    function wireEvents() {
      syncUi();

      // Main button → directly run the last-used format (no menu).
      if (host.elements.button) {
        host.elements.button.addEventListener("click", function () {
          const format = getLastFormat();
          if (format === "md") exportMarkdown();
          else if (format === "html") exportHtml();
          else exportPdf();
        });
      }

      // Caret → toggles the format picker menu.
      if (host.elements.caret) {
        host.elements.caret.addEventListener("click", togglePanel);
      }

      // Menu items → run AND remember as the new default for next time.
      if (host.elements.pdfButton) {
        host.elements.pdfButton.addEventListener("click", function () {
          setLastFormat("pdf");
          syncUi();
          exportPdf();
        });
      }
      if (host.elements.markdownButton) {
        host.elements.markdownButton.addEventListener("click", function () {
          setLastFormat("md");
          syncUi();
          exportMarkdown();
        });
      }
      if (host.elements.htmlButton) {
        host.elements.htmlButton.addEventListener("click", function () {
          setLastFormat("html");
          syncUi();
          exportHtml();
        });
      }

      // Copying is not an export format, so it leaves the default alone.
      if (host.elements.copyMarkdownButton) {
        host.elements.copyMarkdownButton.addEventListener("click", copyMarkdown);
      }
      if (host.elements.copyRichButton) {
        host.elements.copyRichButton.addEventListener("click", copyRichText);
      }

      // Click outside (not on main, not on caret, not in panel) → close.
      document.addEventListener("click", function (event) {
        const panel = host.elements.panel;
        const button = host.elements.button;
        const caret = host.elements.caret;
        if (!panel || panel.hidden) return;
        if (panel.contains(event.target)) return;
        if (button && button.contains(event.target)) return;
        if (caret && caret.contains(event.target)) return;
        hidePanel({ restoreFocus: false });
      });

      document.addEventListener("keydown", function (event) {
        const panel = host.elements.panel;
        if (!panel || panel.hidden) return;
        if (event.key === "Escape") {
          event.preventDefault();
          event.stopPropagation();
          hidePanel({ restoreFocus: true });
          return;
        }
        if (
          event.key === "ArrowDown" ||
          event.key === "ArrowUp" ||
          event.key === "Home" ||
          event.key === "End"
        ) {
          const items = [
            host.elements.pdfButton,
            host.elements.htmlButton,
            host.elements.markdownButton,
            host.elements.copyRichButton,
            host.elements.copyMarkdownButton,
          ].filter(function (el) {
            return el && !el.disabled && !el.hidden;
          });
          if (!items.length) return;
          const current = items.indexOf(document.activeElement);
          let next = 0;
          if (event.key === "Home") next = 0;
          else if (event.key === "End") next = items.length - 1;
          else if (event.key === "ArrowDown")
            next = current < 0 ? 0 : (current + 1) % items.length;
          else next = current <= 0 ? items.length - 1 : current - 1;
          event.preventDefault();
          focusSafely(items[next]);
        }
      });
    }

    wireEvents();

    return {
      copyMarkdown,
      copyRichText,
      exportHtml,
      exportMarkdown,
      exportPdf,
      hidePanel,
      isBusy: function () {
        return host.busy;
      },
      syncUi,
      togglePanel,
    };
  };
})();
