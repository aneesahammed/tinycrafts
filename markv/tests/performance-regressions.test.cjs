const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const { performance } = require("node:perf_hooks");

const find = require("../assets/editor-find.js");
const palette = require("../assets/command-palette-core.js");
const core = require("../assets/library-core.js");
const { html, between, functionSource, runtime } = require("./helpers/inline-app.cjs");

test("index.html defers non-palette external scripts until after body shell markup", () => {
  const headEnd = html.indexOf("</head>");
  const head = html.slice(0, headEnd);
  const headExternalScripts = [
    ...head.matchAll(/<script\b[^>]*\bsrc="([^"]+)"/gi),
  ].map((m) => m[1]);

  assert.deepEqual(
    headExternalScripts,
    ["assets/reader-palettes.js?v=6"],
    "Only reader-palettes.js should run in <head> before stylesheets",
  );
  assert.ok(
    head.indexOf('src="assets/reader-palettes.js?v=6"') <
      head.indexOf('rel="stylesheet"'),
    "reader-palettes.js must precede external stylesheets so CSSOM does not block it",
  );
});

test("service worker deduplicates navigation shell precache and defers heavy optional bundles", () => {
  const sw = fs.readFileSync("sw.js", "utf8");
  assert.doesNotMatch(sw, /cache:\s*"reload"/);
  assert.match(sw, /DEFERRED_SHELL_ASSETS\s*=\s*\[\s*"\.\/vendor\/mermaid\.min\.js"/);
  assert.match(sw, /warmOptionalCaches\(\)/);
  assert.match(sw, /precacheNavigationShell\(shell\)/);
});

test("regex replaceAllMatches expands $, $&, $`, $', numbered and named groups in single O(N) pass", () => {
  const named = find.replaceAllMatches(
    "2026-12-03 and 2025-01-19",
    "(?<y>\\d{4})-(?<m>\\d{2})-(?<d>\\d{2})",
    "$<d>/$<m>/$<y> ($$)",
    { regex: true },
  );
  assert.equal(named.count, 2);
  assert.equal(named.text, "03/12/2026 ($) and 19/01/2025 ($)");

  const contextTokens = find.replaceAllMatches(
    "abXcd",
    "X",
    "[$`|$&|$']",
    { regex: true },
  );
  assert.equal(contextTokens.text, "[ab|X|cd]");

  // Performance guard: 500 KB document with 10,000 regex capture replacements
  const unit = "item-42 some filler words around markdown line here\n";
  const largeDoc = unit.repeat(10000);
  const start = performance.now();
  const res = find.replaceAllMatches(
    largeDoc,
    "item-(\\d+)",
    "entry-$1",
    { regex: true },
  );
  const elapsed = performance.now() - start;
  assert.equal(res.count, 10000);
  assert.ok(
    elapsed < 80,
    `Expected O(N) regex replaceAllMatches < 80ms, took ${elapsed.toFixed(1)}ms`,
  );
});

test("command palette caches normalized fields and filters 10,000 items quickly", () => {
  const items = Array.from({ length: 10000 }, (_, i) => ({
    id: "file:" + i,
    type: "file",
    groupLabel: "Files",
    title: `design-doc-${i}.md`,
    subtitle: `Vault / projects / area-${i % 25} / design-doc-${i}.md`,
    defaultVisible: false,
    defaultRank: 220,
    searchFields: [
      { value: `design-doc-${i}.md`, weight: 110 },
      { value: `design-doc-${i}`, weight: 96 },
      { value: `projects/area-${i % 25}/design-doc-${i}.md`, weight: 70 },
    ],
  }));

  // Prime WeakMap cache on first keystroke, then measure subsequent keystroke
  palette.filterPaletteItems(items, "d");
  const start = performance.now();
  const results = palette.filterPaletteItems(items, "design 42");
  const elapsed = performance.now() - start;

  assert.equal(results.length, 80);
  assert.equal(results[0].item.title, "design-doc-42.md");
  assert.ok(results[0].matches.title.length > 0);
  assert.ok(
    elapsed < 25,
    `Expected cached 10k palette filter < 25ms, took ${elapsed.toFixed(1)}ms`,
  );
});

test("library mindmap context inverted index preserves backlinks and title-rename overrides at 5,000 docs", () => {
  const docs = Array.from({ length: 5000 }, (_, i) =>
    core.parseLibraryMarkdownContext({
      path: `notes/topic-${i}.md`,
      text: `# Topic ${i}\n\nSummary for ${i}.\n\nSee [[Topic ${(i + 1) % 5000}]] and [Neighbor](topic-${(i + 2) % 5000}.md).`,
    }),
  );

  // Prime graph index on `docs` array, then measure incremental lookup
  core.buildLibraryMindmapContext({
    currentPath: "notes/topic-10.md",
    currentMarkdown: "# Topic 10\n\nSummary.\n\nSee [[Topic 11]].",
    documents: docs,
  });

  const start = performance.now();
  const ctx = core.buildLibraryMindmapContext({
    currentPath: "notes/topic-10.md",
    currentMarkdown: "# Topic 10\n\nUpdated.\n\nSee [[Topic 11]].",
    documents: docs,
  });
  const elapsed = performance.now() - start;

  assert.equal(ctx.outboundLinks.length, 1);
  assert.equal(ctx.outboundLinks[0].path, "notes/topic-11.md");
  assert.deepEqual(
    ctx.backlinks.map((b) => b.path).sort(),
    ["notes/topic-8.md", "notes/topic-9.md"],
  );
  assert.ok(
    elapsed < 10,
    `Expected indexed 5k-doc mindmap context < 10ms, took ${elapsed.toFixed(2)}ms`,
  );

  // Renaming current doc's H1 updates wikilink resolution immediately
  const renamed = core.buildLibraryMindmapContext({
    currentPath: "notes/topic-10.md",
    currentMarkdown: "# Completely Different Heading\n\nBody.",
    documents: docs,
  });
  // notes/topic-9.md linked via [[Topic 10]] — still matches base filename slug `topic-10`!
  assert.equal(renamed.backlinks.length, 2);
});

test("applyHighlightsToPreview skips preview text model walk when document has zero highlights", () => {
  let modelBuilds = 0;
  let storageReads = 0;
  let unwrapped = 0;
  const state = {
    highlightDocKey: "",
    currentHighlights: [],
    resolvedHighlights: [{ id: "stale" }],
    activeHighlightId: "",
  };
  const ctx = runtime(
    {
      state,
      dismissSelectionUi() {},
      getHighlightStorageTarget: () => ({ bucket: "doc::alpha" }),
      readHighlightsForCurrentDocument: () => {
        storageReads += 1;
        return [];
      },
      hideHighlightUndoToast() {},
      unwrapHighlights: () => {
        unwrapped += 1;
      },
      getPreviewTextModel: () => {
        modelBuilds += 1;
        return { text: "", segments: [] };
      },
      hideActiveHighlight() {},
    },
    [
      functionSource("syncCurrentHighlights"),
      functionSource("applyHighlightsToPreview"),
    ],
  );

  ctx.applyHighlightsToPreview();
  ctx.applyHighlightsToPreview();

  assert.equal(unwrapped, 2, "still unwraps any stale highlight marks safely");
  assert.equal(modelBuilds, 0, "must not walk preview DOM when zero highlights exist");
  assert.equal(storageReads, 1, "must not re-parse highlight storage for same bucket");
  assert.equal(state.resolvedHighlights.length, 0);
});

test("Live auto-refresh skips unchanged mtime/size and preserves toggle on library files", async () => {
  let mtime = 1000;
  let size = 12;
  let content = "# Initial";
  let textReads = 0;
  let clock = 100000;
  const handle = {
    name: "live.md",
    getFile: async () => ({
      name: "live.md",
      lastModified: mtime,
      size,
      text: async () => {
        textReads += 1;
        return content;
      },
    }),
  };
  const folder = { id: "f1", status: "ready", handle: {}, tree: [] };
  const state = {
    contentVersion: 1,
    documentEpoch: 1,
    documentReadGeneration: 0,
    fileHandle: null,
    libraryCurrentFileHandle: handle,
    libraryCurrentFolderHandle: folder.handle,
    libraryActiveFolderId: "f1",
    libraryActiveFilePath: "live.md",
    sourceMode: "library",
    currentName: "live.md",
    dirty: false,
    hasSessionDraft: false,
    untitledDraftId: "",
    autoRefreshTimer: null,
    autoRefreshInFlight: false,
    lastHandleMtime: 1000,
    lastHandleSize: 12,
    lastHandleReadAt: 100000,
  };
  const els = {
    editor: { value: "# Initial" },
    autoRefreshToggle: { checked: true },
  };
  const libraryFileMeta = new Map([
    ["f1\0live.md", { title: "Initial", status: "" }],
  ]);

  const ctx = runtime(
    {
      state,
      els,
      libraryFileMeta,
      window: {
        location: { href: "http://localhost/" },
        clearTimeout() {},
        setTimeout: () => 1,
      },
      console,
      getReaderRefreshState: () => ({
        canAutoRefresh: true,
        reloadAction: "library-persistent",
      }),
      getLibraryFolderById: () => folder,
      findLibraryFileNode: () => ({ handle }),
      normalizeLibraryPath: (p) => p,
      flushActiveUntitledDraft: async () => {},
      detachSharedSnapshotContext() {},
      setPrimaryFileHandle() {},
      updateLibraryContextDocument() {},
      libraryKey: (f, p) => f + "\0" + p,
      readLibraryFileMeta: () => ({ title: "Initial", status: "" }),
      updateUiState() {},
      render() {},
      renderLibraryDrawer() {},
      canUseLibraryStorage: () => false,
      isLibraryDocked: () => true,
      setStatus: (msg) => {
        throw new Error("Unexpected status error: " + msg);
      },
      clearSelectionController() {},
      invalidateLastRenderedDocument() {},
      writeSessionMeta() {},
      Date: { now: () => clock },
    },
    [
      between("        function markEditorContentChanged()", "        function readStorage("),
      functionSource("stopAutoRefresh"),
      functionSource("scheduleNextAutoRefresh"),
      between("        const HANDLE_MTIME_SETTLE_MS", "        async function runAutoRefreshTick("),
      functionSource("loadFromLibrarySelection"),
      functionSource("runAutoRefreshTick"),
    ],
  );

  // Tick 1: mtime & size unchanged -> zero file.text() reads, toggle stays checked!
  await ctx.runAutoRefreshTick();
  assert.equal(textReads, 0);
  assert.equal(els.autoRefreshToggle.checked, true);

  // Tick 2: disk file modified -> reloads content AND keeps autoRefreshToggle checked!
  mtime = 2000;
  size = 19;
  content = "# Updated on disk";
  await ctx.runAutoRefreshTick();
  assert.equal(textReads, 1);
  assert.equal(els.editor.value, "# Updated on disk");
  assert.equal(els.autoRefreshToggle.checked, true);
  assert.equal(state.lastHandleMtime, 2000);
  assert.equal(state.lastHandleReadAt, clock);
});

test("Live auto-refresh keeps reading a file whose mtime is too recent to trust", async () => {
  // FAT and SMB keep modified times to ~2s: a second write inside that window
  // can keep both mtime and size, so a snapshot taken then must not be trusted.
  let clock = 50000;
  let mtime = 49500;
  let content = "# Draft A";
  let textReads = 0;
  const handle = {
    name: "live.md",
    getFile: async () => ({
      name: "live.md",
      lastModified: mtime,
      size: 9,
      text: async () => {
        textReads += 1;
        return content;
      },
    }),
  };
  const state = { dirty: false, fileHandle: handle, lastHandleMtime: null };
  const ctx = runtime(
    {
      state,
      Date: { now: () => clock },
      els: { autoRefreshToggle: { checked: true } },
      getReaderRefreshState: () => ({ reloadAction: "file-handle" }),
      loadFromHandle: async () => {
        const file = await handle.getFile();
        await file.text();
        ctx.rememberHandleSnapshot(file);
      },
      stopAutoRefresh() {},
      scheduleNextAutoRefresh() {},
      setStatus() {},
      window: { setTimeout: () => 1, clearTimeout() {} },
    },
    [
      between("        const HANDLE_MTIME_SETTLE_MS", "        async function runAutoRefreshTick("),
      functionSource("runAutoRefreshTick"),
    ],
  );

  await ctx.runAutoRefreshTick(); // first read, 0.5s after the write
  assert.equal(textReads, 1);
  content = "# Draft B"; // same second, same size: mtime unchanged
  clock += 1500;
  await ctx.runAutoRefreshTick();
  assert.equal(textReads, 2, "a snapshot read within the settle window is re-read");

  clock += 5000; // read again, now long after the last write
  await ctx.runAutoRefreshTick();
  assert.equal(textReads, 3);
  await ctx.runAutoRefreshTick();
  assert.equal(textReads, 3, "a settled snapshot skips the read");
});

test("library titles reach a tree row whose Recent twin was read in an earlier batch", async () => {
  const row = (path, recent) => {
    const parts = {
      ".lib-tree-label": { textContent: path },
      ".lib-file-name > span": { textContent: "" },
    };
    if (!recent) parts[".lib-status"] = { textContent: "" };
    return {
      dataset: { folderId: "f", path, ...(recent ? { recent: "" } : {}) },
      querySelector: (selector) => parts[selector] || null,
      label: () => parts[".lib-tree-label"].textContent,
    };
  };
  const twins = ["a.md", "b.md", "c.md", "d.md", "e.md"];
  const others = Array.from({ length: 25 }, (_, i) => "n" + i + ".md");
  // Recent rows come first; the twins' tree rows sit past the first batch.
  const rows = [
    ...twins.map((p) => row(p, true)),
    ...others.map((p) => row(p, false)),
    ...twins.map((p) => row(p, false)),
  ];
  let reads = 0;
  const handles = new Map(
    [...twins, ...others].map((p) => [
      p,
      {
        getFile: async () => ({
          slice: () => ({
            text: async () => {
              reads += 1;
              return "Title " + p;
            },
          }),
        }),
      },
    ]),
  );
  const libraryFileMeta = new Map();
  const libraryKey = (folderId, p) => folderId + "\0" + p;
  const ctx = runtime(
    {
      state: { libraryIsOpen: true },
      els: {
        libraryBody: {
          querySelectorAll: (selector) =>
            selector.includes("[data-recent]")
              ? rows.filter((r) => "recent" in r.dataset)
              : rows,
        },
      },
      libraryFileMeta,
      libraryKey,
      getLibraryFolderById: () => ({ fileHandlesByPath: handles }),
      readLibraryFileMeta: (text) => ({ title: text, status: "" }),
      getLibraryFileMeta: (folderId, p) =>
        libraryFileMeta.get(libraryKey(folderId, p)) || { title: "", status: "" },
      libraryFileLabel: (title, name) => title || name,
      shortenFileName: (name) => name,
      buildLibraryBodyHtml: () => "rebuilt",
    },
    [
      "let libraryTitlesLoading = false; let libraryBodyHtml = null;",
      functionSource("loadLibraryTitles"),
    ],
  );

  await ctx.loadLibraryTitles();

  for (const r of rows) {
    assert.equal(r.label(), "Title " + r.dataset.path, r.dataset.path);
  }
  assert.equal(reads, twins.length + others.length, "a file listed twice is read once");
});

test("chat reads the reading view's rendered text, block breaks included", () => {
  const preview = { innerText: "Intro\n\nThis paragraph", textContent: "IntroThis paragraph.x{fill:red}" };
  const ctx = runtime(
    {
      document: {
        getElementById: (id) => (id === "preview" ? preview : { value: "# source" }),
        body: { classList: { contains: () => false } },
      },
    },
    [functionSource("getDocumentText")],
  );
  assert.equal(ctx.getDocumentText(), "Intro\n\nThis paragraph");
});

test("every write to the preview goes through the render that announces markv:render-complete", () => {
  // Heading anchors and code chrome are wired on markv:render-complete, not
  // by a MutationObserver. A new place that fills #preview outside render()
  // must dispatch that event too, or those controls go missing.
  const writes = [
    ...html.matchAll(
      /els\.preview\.(?:innerHTML\s*=|replaceChildren\(|appendChild\(|insertBefore\()/g,
    ),
  ].length;
  assert.equal(writes, 5, "review the new #preview write, then update this count");
  assert.match(
    functionSource("render"),
    /paint\(\);[\s\S]*new CustomEvent\("markv:render-complete"/,
  );
});
