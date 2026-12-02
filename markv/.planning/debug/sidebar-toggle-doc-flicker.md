---
status: resolved
trigger: "Subtle UI flicker: open a markdown doc, scroll toward center, open the sidebar then close it — the document flickers briefly then settles."
created: 2026-12-02
updated: 2026-12-02
---

## Symptoms
- expected: Toggling the Files sidebar keeps the reading pane steady at the reader's place.
- actual: After open → close, the document visibly flickers/jumps briefly, then settles.
- errors: none
- timeline: unknown
- repro: open a markdown doc, scroll to mid-document, open Files sidebar, close it.

## Current Focus
- hypothesis: confirmed (see Resolution)
- next_action: none

## Evidence
- 1440px viewport: docked open/close leaves the reading column at 680px; anchor and scrollY do not move. No bug at this width.
- 1280px viewport: docking narrows the reading column from 680px to 588px (the outline rail grid no longer fits), the text rewraps and the document grows about 450px. scrollY stays at 12000, so the anchor heading drifts from 292px to 9px while #main's margin-left eases over 200ms. On close it snaps back.
- With all transitions off, native scroll anchoring still does not compensate (scrollY stays the same, anchor moves 283px). Chrome suppresses anchoring for this layout change.
- Measured per frame in headless Chromium (gstack browse), as the anchor's painted top:
  - BEFORE: open 305→292→228→155→106→73→50→35→26→21→20; close 20→268→305 (the flicker)
  - AFTER: open 305/304; close 305

## Eliminated
- 1440px and wider: no vertical movement, so the bug is not the slide animation itself.
- Browser scroll anchoring cannot be relied on: it stays off here even without transitions.

## Resolution
- root_cause: Docking the Files sidebar shrinks #main (margin-left: --lib-inset). Between about 1181px and 1384px the reader-rail grid can no longer fit a 680px column, so the column narrows and rewraps on every frame of the 200ms margin transition. Window scroll is not adjusted, because Chrome suppresses scroll anchoring for this change, so the reader's place slides away and snaps back on close.
- fix: setLibraryOpenState (the one path that open, close and Escape all go through) takes the first .markdown-body block below the toolbar before toggling `library-open`. Each animation frame, while #main still has running transitions, it scrolls the window by that block's drift. It applies only when docked and in reading mode. The CSP sha256 for the main inline script was updated to match.
- verification: frame probe before and after (above); 255/255 node tests pass.
- files_changed: index.html
