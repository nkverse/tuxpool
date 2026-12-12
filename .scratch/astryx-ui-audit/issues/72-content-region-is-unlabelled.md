# 72: The Commands content region is unlabelled, so it is announced as "Content"

**What to build:** A screen-reader user hears the Commands content region named "Commands" instead of "Content".

**Blocked by:** None (can start immediately)

**Status:** ready-for-agent

Severity: low
Screen: Commands
Source finding: Commands-F7
Pass: second

## Acceptance criteria

- [ ] On the Commands Destination the scroll region's accessible name reads "Commands", and Exits still reads "Exits". Proven by reading the accessibility tree in a browser render, reaching the screens through `[data-testid="destination-commands"]` and `[data-testid="destination-exits"]`.
- [ ] Nothing visible moves. Proven by the same render.

## Problem

`web/src/CommandLog.tsx:60` renders `<LayoutContent padding={4}>` with no `label`, so the scrolling
region falls back to the default accessible name "Content". The sibling names its own,
`web/src/ExitTable.tsx:1046` passes `label="Exits"`, and Slots has the same gap
(`web/src/SlotTable.tsx:748`, issue `37-slots-content-region-is-unlabelled.md`). With three
Destinations under one shell, the unlabelled region is the one a screen-reader user cannot tell
apart.

## Reference

- `astryx component LayoutContent --dense`
  (`web/node_modules/@astryxdesign/core/dist/Layout/LayoutContent.d.ts:36-42`), `label`:
  "Accessible label for landmark element; also names the region while it scrolls (default
  'Content')".
- `web/src/ExitTable.tsx:1046`, `<LayoutContent padding={4} label="Exits">`.

## Fix

```tsx
<LayoutContent padding={4} label="Commands">
```

(`web/src/CommandLog.tsx:60`).

## Behaviour change

No visible change. The accessible name of the scroll region changes from "Content" to "Commands".

## Verify

- Inspect the accessibility tree (or the region's `aria-label`) on the Commands destination and
  confirm the landmark reads "Commands", and that Exits still reads "Exits".
- Confirm nothing visible moves.

## Not verified

- No accessibility-tree or screen-reader pass was run for this screen; the claim rests on the
  component docs and the sibling's usage.
- The scrolling behaviour of this region was only partly rendered, `app-commands-1440.png` shows
  the 8th entry cut by the frame, so the region does scroll, but no scrolled shot exists.
