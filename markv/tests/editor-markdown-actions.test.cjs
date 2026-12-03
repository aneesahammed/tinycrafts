const assert = require("node:assert/strict");
const test = require("node:test");

const actions = require("../assets/editor-markdown-actions.js");

function apply(value, edit) {
  assert.ok(edit, "expected an edit");
  const next = value.slice(0, edit.start) + edit.text + value.slice(edit.end);
  return {
    value: next,
    selectionStart: edit.selectionStart,
    selectionEnd: edit.selectionEnd,
  };
}

test("Enter continues unordered lists", () => {
  const value = "- one";
  const result = apply(value, actions.handleEnter(value, value.length, value.length));
  assert.equal(result.value, "- one\n- ");
  assert.equal(result.selectionStart, result.value.length);
});

test("Enter continues nested unordered lists with indentation", () => {
  const value = "  - nested";
  const result = apply(value, actions.handleEnter(value, value.length, value.length));
  assert.equal(result.value, "  - nested\n  - ");
  assert.equal(result.selectionStart, result.value.length);
});

test("Enter splits list items without dropping trailing text", () => {
  const value = "- one two";
  const cursor = "- one".length;
  const result = apply(value, actions.handleEnter(value, cursor, cursor));
  assert.equal(result.value, "- one\n- two");
  assert.equal(result.selectionStart, "- one\n- ".length);
});

test("Enter exits empty unordered list item", () => {
  const value = "- ";
  const result = apply(value, actions.handleEnter(value, value.length, value.length));
  assert.equal(result.value, "");
  assert.equal(result.selectionStart, 0);
});

test("Enter exits empty nested list item but keeps indentation", () => {
  const value = "  - ";
  const result = apply(value, actions.handleEnter(value, value.length, value.length));
  assert.equal(result.value, "  ");
  assert.equal(result.selectionStart, 2);
});

test("Enter increments ordered list markers", () => {
  const value = "9. item";
  const result = apply(value, actions.handleEnter(value, value.length, value.length));
  assert.equal(result.value, "9. item\n10. ");
});

test("Enter continues task list as unchecked item", () => {
  const value = "- [x] done";
  const result = apply(value, actions.handleEnter(value, value.length, value.length));
  assert.equal(result.value, "- [x] done\n- [ ] ");
});

test("Tab and Shift+Tab indent and outdent list lines", () => {
  const value = "- one\n- two";
  const indented = apply(value, actions.handleTab(value, 0, value.length, false));
  assert.equal(indented.value, "  - one\n  - two");

  const outdented = apply(
    indented.value,
    actions.handleTab(indented.value, 0, indented.value.length, true),
  );
  assert.equal(outdented.value, value);
});

test("Shift+Tab on a plain single line leaves focus traversal to the browser", () => {
  assert.equal(actions.handleTab("plain", 0, 0, true), null);
});

test("inline code toggles backtick wrapping", () => {
  const value = "markv";
  const wrapped = apply(value, actions.toggleInline(value, 0, value.length, "`", "`", "code"));
  assert.equal(wrapped.value, "`markv`");
  assert.equal(wrapped.selectionStart, 1);
  assert.equal(wrapped.selectionEnd, 6);

  const unwrapped = apply(
    wrapped.value,
    actions.toggleInline(wrapped.value, 0, wrapped.value.length, "`", "`", "code"),
  );
  assert.equal(unwrapped.value, value);
});

test("code block wraps and unwraps selected lines", () => {
  const value = "const x = 1;";
  const wrapped = apply(value, actions.toggleCodeBlock(value, 0, value.length));
  assert.equal(wrapped.value, "```\nconst x = 1;\n```");

  const unwrapped = apply(
    wrapped.value,
    actions.toggleCodeBlock(wrapped.value, 0, wrapped.value.length),
  );
  assert.equal(unwrapped.value, value);
});

test("bullet and numbered list toggles are reversible", () => {
  const value = "one\ntwo";
  const bullets = apply(value, actions.toggleLinePrefix(value, 0, value.length, "unordered-list"));
  assert.equal(bullets.value, "- one\n- two");

  const plain = apply(
    bullets.value,
    actions.toggleLinePrefix(bullets.value, 0, bullets.value.length, "unordered-list"),
  );
  assert.equal(plain.value, value);

  const numbered = apply(value, actions.toggleLinePrefix(value, 0, value.length, "ordered-list"));
  assert.equal(numbered.value, "1. one\n2. two");
});

test("image markdown inserts alt text and selects the URL", () => {
  const value = "diagram";
  const result = apply(value, actions.insertImage(value, 0, value.length));
  assert.equal(result.value, "![diagram](https://)");
  assert.equal(result.value.slice(result.selectionStart, result.selectionEnd), "https://");
});

test("pickPastedImage ignores clipboards with text", () => {
  const img = { kind: "file", type: "image/png", getAsFile: () => ({ name: "image.png" }) };
  const txt = { kind: "string", type: "text/plain", getAsFile: () => null };
  assert.equal(actions.pickPastedImage([txt, img]), null);
  assert.equal(actions.pickPastedImage([img]).name, "image.png");
  assert.equal(actions.pickPastedImage([{ kind: "file", type: "application/pdf", getAsFile: () => ({}) }]), null);
});

test("buildImageAssetName timestamps generic clipboard names and slugs real ones", () => {
  const now = new Date(2026, 10, 26, 14, 32, 5);
  const n = actions.buildImageAssetName;
  assert.equal(n("image.png", "image/png", now, new Set()), "image-20261126-143205.png");
  assert.equal(n("", "image/jpeg", now, new Set()), "image-20261126-143205.jpg");
  assert.equal(n("My Photo.PNG", "image/png", now, new Set()), "my-photo.png");
  assert.equal(n("My Photo.PNG", "image/png", now, new Set(["my-photo.png"])), "my-photo-2.png");
});

test("buildImageInsertEdit inserts on its own line with caret in alt text", () => {
  const r = apply("one two", actions.buildImageInsertEdit("one two", 3, 3, "assets/a.png"));
  assert.equal(r.value, "one\n![](assets/a.png)\n two");
  assert.equal(r.selectionStart, "one\n![".length);
});

test("buildImageInsertEdit adds no extra breaks at line edges and replaces the selection", () => {
  const r = apply("a\nsel\nb", actions.buildImageInsertEdit("a\nsel\nb", 2, 5, "assets/x.png"));
  assert.equal(r.value, "a\n![](assets/x.png)\nb");
});

test("pickPastedImage accepts browser Copy Image (html without plain text)", () => {
  const img = { kind: "file", type: "image/png", getAsFile: () => ({ name: "image.png" }) };
  const html = { kind: "string", type: "text/html", getAsFile: () => null };
  assert.equal(actions.pickPastedImage([html, img]).name, "image.png");
});

test("typewriterScrollTop centres the caret and clamps", () => {
  const t = actions.typewriterScrollTop;
  assert.equal(t(1000, 800, 5000), 1000 - 360);
  assert.equal(t(100, 800, 5000), 0);
  assert.equal(t(4900, 800, 5000), 4200);
  assert.equal(t(50, 800, 600), 0);
});

test("buildImageAssetName never reuses a name that differs only by case", () => {
  const now = new Date(2026, 10, 26, 14, 32, 5);
  assert.equal(
    actions.buildImageAssetName("Diagram.png", "image/png", now, new Set(["Diagram.png"])),
    "diagram-2.png",
  );
});

test("caret marker carries the rest of its word so it wraps like the textarea", () => {
  assert.equal(actions.caretWordTail("one wrapping-word next", 6), "apping-word");
  assert.equal(actions.caretWordTail("end", 3), "");
  assert.equal(actions.caretWordTail("a \nb", 1), "");
  assert.equal(actions.caretWordTail("x".repeat(1000), 0).length, 256);
  // A zero-width space is a line-break opportunity; the marker must not be.
  assert.notEqual(actions.CARET_MARKER, "​");
  assert.equal(actions.CARET_MARKER, "⁠");
});

test("appendCaretMarker appends the marker and then the word tail", () => {
  const appended = [];
  const doc = {
    createElement: (tag) => ({ tag, textContent: "" }),
    createTextNode: (text) => ({ text }),
  };
  const mirror = { ownerDocument: doc, appendChild: (node) => appended.push(node) };
  const marker = actions.appendCaretMarker(mirror, "say hello there", 6);
  assert.equal(marker, appended[0]);
  assert.equal(marker.textContent, "⁠");
  assert.deepEqual(appended[1], { text: "llo" });

  appended.length = 0;
  actions.appendCaretMarker(mirror, "end", 3);
  assert.equal(appended.length, 1, "no tail at the end of the text");
});
