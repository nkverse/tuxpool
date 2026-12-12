# 55: The Inspector's `LayoutPanel` has a label but no role, so nothing announces it

**What to build:** A screen-reader user can jump to the Exits Inspector as a landmark named "Exit details".

**Blocked by:** None (can start immediately)

**Status:** ready-for-agent

Severity: low
Screen: Exits
Source finding: Exits-F8
Pass: second

## Acceptance criteria

- [ ] With `[data-testid="exit-inspector"]` open, the accessibility tree exposes a `complementary` landmark named "Exit details". Proven by reading the tree in a browser render.
- [ ] The rendered panel is unchanged (x=1060-1440 at 1440). Proven by the same render.

## Problem

The Inspector panel passes `label="Exit details"` and no `role` (`web/src/ExitTable.tsx:968-975`).
`LayoutPanel` forwards both to `useScrollRegionProps`, which returns
`role: role ?? (isGroup ? 'group' : undefined)` and `aria-label: label ?? …`
(`web/node_modules/@astryxdesign/core/src/hooks/useScrollRegionProps.ts:50-76`), so a non-overflowing panel
is a plain `<div>` whose `aria-label` is announced by nothing.

## Reference

`table-inbox` sets the role and says why: "Without a role the label is announced by nothing; with it the pane
becomes a landmark a screen reader can jump straight to" (`table-inbox/page.tsx:2811-2817`,
`role="complementary"`). `docs layout/side-panels` does not require a role in its example, so this is a
template-over-doc gap, not a doc violation.

Cross-screen note: Slots' panel has the identical gap (`web/src/SlotTable.tsx:634-641`, `label="Slot
details"`, no `role`). The spec's ownership list does not assign this duplicate, so this issue covers Exits
only; if the Slots audit raises its own copy it should be closed against this one.

## Fix

Add `role="complementary"` to the `LayoutPanel` at `web/src/ExitTable.tsx:968`, keeping
`label="Exit details"`:

```tsx
<LayoutPanel
  resizable={detailWidth.props}
  hasDivider
  padding={0}
  role="complementary"
  label="Exit details"
  data-testid="exit-inspector">
```

## Behaviour change

No visual change. The Inspector becomes a landmark a screen reader can jump to, named "Exit details".

## Verify

- Inspect the accessibility tree with the Inspector open and confirm a `complementary` landmark named
  "Exit details".
- Confirm the rendered panel is unchanged (`app-exit-inspector-1440.png`: x=1060-1440, 1px rule at x=1060,
  content padding 20px).
- Check the `BottomSheet` branch at a compact width still labels itself (`web/src/ExitTable.tsx:979-989`
  already passes `label="Exit details"`).

## Not verified

No accessibility tree or screen-reader pass was run on this screen. The panel's own scroll was not
exercised: `LayoutPanel` scrolls by default (`isScrollable` = `true`), and R3 notes the panel's lower rows
("Requested" at y≈897) fall below the 900px fold. The `BottomSheet` Inspector at a compact width was never
captured.
