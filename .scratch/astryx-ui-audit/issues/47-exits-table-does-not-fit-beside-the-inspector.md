# 47: The nine default columns do not fit beside the open Inspector, so the comment that says they do is wrong

**What to build:** With the Inspector open, the default Exits columns an operator needs are reachable, and the comment that claims they all fit matches what the screen shows.

**Blocked by:** None (can start immediately)

**Status:** ready-for-agent

Severity: high
Screen: Exits
Source finding: Exits-F12; exits.md Rendered evidence R3
Pass: second

## Acceptance criteria

- [ ] With `[data-testid="exit-inspector"]` open at 1440x900 and 1280x800, the last fully visible column is measured and Status is reachable without horizontal scrolling. Proven by browser renders at both widths.
- [ ] The fit is pinned by an Exits equivalent of the Slots fit assertion in `scripts/cockpit-scenario.mts`, and that assertion passes. Proven by `npm run e2e:browser`.

## Problem

The comment at `web/src/ExitTable.tsx:145-147` says the live-data columns come first "so the status word
stays visible beside the table even while the inspector is open". The render contradicts it.

In `app-exit-inspector-1440.png` at 1440×900, with the default 380px panel open:

- the table region is x=300-1060, i.e. **760px**;
- only six of the nine default columns are fully visible, Exit at x=316, Role 555, City 635, Country 755,
  Lease 851, Probe 971;
- the **Verified** column's header sort icon and its status dot are sliced mid-glyph at x=1059-1060;
- **Status** and **Slot** are entirely off-screen.

With the panel closed (`app-exits-1440.png`) all nine fit, the last header "Slot" ending at x=1415. So the
column set only fits at full width, and the comment's claim fails at 1440, it would fail harder at 1280.

The arithmetic matches the picture: the default set's floors are `pixel(80) + pixel(96) + pixel(120) +
pixel(88) + pixel(120) + pixel(80) + pixel(104)` = 688px fixed (`:264-366`) plus
`proportional(2, {minWidth: 120})` and `proportional(1, {minWidth: 120})` = 240px, so `tableMinWidth` is at
least 928px against 760px of table region. The signed-in shell adds a 300px rail
(`web/src/CockpitShell.tsx:161`) and the Inspector takes 380-560px (`web/src/ExitTable.tsx:417-421`).
`table-filter` uses the same `end` slot as the app, so the overflow is the app's column set, not the frame.

## Reference

`component Table --detail full` documents the consequence: "the Table scroll region activates when the
combined floors no longer fit." `table-inbox` avoids the problem by narrowing the table to two columns
beside its pane (`table-inbox-1440.png`).

The Slots scenario asserts the equivalent fit for Slots
(`scripts/cockpit-scenario.mts:1236-1246`); no such assertion exists for Exits.

## Fix

A person picks one of three, and the comment at `web/src/ExitTable.tsx:145-147` must stop claiming what the
render contradicts in every case:

- **(a) Drop columns beside the panel.** Remove `verified` and/or `probe` from `DEFAULT_COLUMNS`
  (`:148-158`), the Inspector already carries both at `:884-924`, so nothing is lost from the reading
  surface.
- **(b) Narrow the fixed columns** at `:264-366` so the nine-column floor fits in the 760px the panel
  leaves at 1440.
- **(c) Accept the overflow** and correct the comment to say the table scrolls horizontally while the
  Inspector is open.

This is not `ready-for-agent`: the choice changes what the operator sees beside the panel, and 1280 was
never rendered.

## Behaviour change

Yes, if columns or widths change. Before: with the Inspector open at 1440 the row is cut at Verified and
Status and Slot are off-screen. After (a): fewer columns beside the panel, all fully visible. After (c):
nothing changes on screen, only the comment.

## Verify

- Re-render with the Inspector open at **1440×900 and 1280×800** and measure the table region and the last
  fully visible column.
- Confirm whether Status is reachable without horizontal scrolling, and exercise the scroll interaction.
- Add the Exits equivalent of the Slots fit assertion (`scripts/cockpit-scenario.mts:1236-1246`) so the
  answer is pinned rather than re-measured.

## Not verified

Decision annotation: the open question that held this ticket at its previous status, recorded in the Fix section where stated and in this section where stated, is resolved by the decision in the Decision section below.

1280 was never rendered. The horizontal scroll was never exercised: no scrollbar is painted in either
`app-exit-inspector-1440.png` or `app-exits-1440.png` (overlay scrollbars; the bottom rows of both shots are
pure background), so the overflow is proven only by the sliced glyph, that the scroll region actually
reaches Status and Slot was not confirmed. The `BottomSheet` Inspector at a compact width was never
captured, so the fit at phone width is unknown.

## Decision

Decided in the implementation pass (user delegated): Set the default Exits columns to address, role,
country, lease and live, whose floors total 520px and fit beside the default Inspector at 1280 and
1440 widths, with city, probe, verified and slot toggleable and age opt-in. Rewrite the fitting
comment with that arithmetic and pin the fit with a scenario assertion at both widths with the
Inspector open, since the Inspector already carries the other fields.
