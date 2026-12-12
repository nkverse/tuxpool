# 52: Row rules, per-column filter icons, the single-icon pane header and the weaker open-row tint exist only against `table-page` and `table-inbox`

**What to build:** Nothing is built here: the row rules, the per-column filter icons, the single-icon pane header and the weaker open-row tint differ only against templates Exits is no longer judged against.

**Blocked by:** None (can start immediately)

**Status:** wontfix

Severity: low
Screen: Exits
Source finding: Exits-F1 (visible half); exits.md Rendered evidence R1, R2, R3, R5
Pass: second

## Acceptance criteria

- [ ] No change is made to the Exits table. Proven by the ticket's `Status: wontfix` and spec decision 16.
- [ ] The open row still measures (60,60,60) on a (38,38,38) base with `[data-testid="exit-inspector"]` open. Proven by a browser render.

## Problem

Four rendered differences that the source audit measured against `table-page` or `table-inbox`, and that
disappear against `table-filter`, the template the screen was scaffolded from (issue 43).

- **Row rules.** `app-exits-1440.png` draws a 1px `--color-border`-family rule between every row, full-bleed
  from x=300 to x=1439 (measured at y=209 and y=250), and keeps it at 390 (`app-exits-390.png`).
  `table-page-1440.png` and `table-inbox-1440.png` draw none: both pass `dividers="none"`
  (`table-page/page.tsx:959`, `table-inbox/page.tsx:2777`). The app passes `dividers="rows"`
  (`web/src/ExitTable.tsx:1074`), which is exactly what `table-filter` passes
  (`table-filter/page.tsx:4541`).
- **Per-column filter affordance.** `table-page-1440.png` shows a ▽ filter icon beside the sort icons on
  Description, Category and Qty; every header in `app-exits-1440.png` carries sort icons only (Exit ↑,
  Role/City/Country/Lease/Probe/Verified/Status ↑↓, Slot ↑). `table-filter` puts no `filter:` on its
  columns, so its headers look like the app's.
- **Pane header.** `table-inbox-1440.png`'s pane header is a four-icon action toolbar (archive, folder,
  trash, close). The app's is a single ghost close `IconButton` (`web/src/ExitTable.tsx:791-798`), which is
  what `table-filter` has (`table-filter/page.tsx:4196-4203`).
- **Open-row tint strength.** `table-inbox-1440.png`'s open row measures (71,71,71) on an (18,18,18) base,
  `--color-accent-muted` (`table-inbox/page.tsx:590`). The app's open row measures (60,60,60) on a
  (38,38,38) base, exactly `--color-overlay-pressed` composited over that base (38 + 217 × 0.102 = 60),
  i.e. the same token `table-filter` uses (`table-filter/page.tsx:1763-1764`). The app's tint is correct
  for `table-filter` and only looks weak next to `table-inbox`.

## Reference

Spec decision 16 re-maps the yardstick for Exits to `table-filter`. Each item above is template-faithful to
`table-filter`, so none of them is a deviation from the yardstick the screen is now judged against.

The open-row tint's token is also settled here: R2 confirms it is painted by the `backgroundColor` at
`web/src/ExitTable.tsx:190`, which is what decision 17 requires to stay (issue 54 covers the dead
`--table-row-overlay` write next to it).

## Fix

None. Closed by decision 16. Changing `dividers`, adding per-column `filter:` config, adding pane-header
actions or swapping the tint to `--color-accent-muted` would each move the screen away from `table-filter`.

## Behaviour change

No.

## Verify

Nothing to verify, no change is made.

## Not verified

`table-filter` was never rendered, so every "matches `table-filter`" statement above is a source reading
(decision 22). The "View options" popover was never captured at any width. No hover shot exists, so the
open-row tint has not been compared against the hover wash.
