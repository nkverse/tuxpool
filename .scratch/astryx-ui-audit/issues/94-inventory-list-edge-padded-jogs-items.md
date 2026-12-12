# 94: The Inventory list's `edge="padded"` jogs its items 8px right of its header, its dividers and the Defaults rows

**What to build:** Inventory rows align with the panel heading, the description, the "Current slots" header and the Defaults rows.

**Blocked by:** None (can start immediately)

**Status:** ready-for-agent

Severity: low
Screen: Config
Source finding: config.md Rendered evidence D3
Pass: second

## Acceptance criteria

- [ ] At 1440x900 with 3 slots and with 1 slot, the item labels start at x=536, level with the header and the dividers. Proven by browser renders of both states; no testid exists for an Inventory row, so one would need adding.
- [ ] The Remove control's right edge is unchanged. Proven by the same renders.

## Problem

The slot list sets `edge="padded"` (`web/src/ConfigEditor.tsx:300`), which keeps each row's text inside the row's own
padding while the list's header, the panel description and the dividers sit on the content edge.

Measured in `app-config-1440.png` and `app-config-fresh-1440.png`: item labels start at x544, while the panel heading, the
description, the "Current slots" header and the dividers start at x536, and the Defaults row labels also start at x536
(`app-config-defaults-1440.png`). In `settings-sidebar-1440.png` the row labels start at x374, level with the heading at
x375.

## Reference

- `component List --props`, `edge` **defaults to `'padded'`**; `'flush'` "drops the rows' side padding: text starts on the
  heading's line, and dividers and backgrounds stop at the row's content".
- The template's rows are flush (`settings-sidebar/page.tsx:126-137`).

## Fix

Set `edge="flush"` on the `List` at `web/src/ConfigEditor.tsx:300`. Removing the prop is not enough, `'padded'` is the
default.

## Behaviour change

Yes, slot labels align with the panel heading, the description, the "Current slots" header and the Defaults rows;
dividers and hover backgrounds stop at the row's content instead of spanning the row padding.

## Verify

- Re-render at 1440×900 with 3 slots and with 1 slot and confirm item labels start at x≈536, level with the header and the
  dividers.
- Confirm the Remove control's right edge is unchanged (issue 95).

## Not verified

- `'flush'` also changes where dividers and hover/selection backgrounds stop; that was not measured, and it interacts with
  issue 96's closing divider.
- Only the 1440 Inventory list was captured; the 390 view was never rendered for this panel.
