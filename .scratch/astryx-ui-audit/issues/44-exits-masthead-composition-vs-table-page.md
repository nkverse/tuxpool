# 44: Exits' one-band masthead differs from `table-page`'s heading + metadata grid + in-content toolbar

**What to build:** Nothing is built here: the one-band Exits masthead is the frame of the template the screen was scaffolded from, so the finding is closed.

**Blocked by:** None (can start immediately)

**Status:** wontfix

Severity: high
Screen: Exits
Source finding: Exits-F1 (visible half); exits.md Rendered evidence R1 and R5
Pass: second

## Acceptance criteria

- [ ] No change is made to the Exits masthead. Proven by the ticket's `Status: wontfix` and spec decision 16.
- [ ] The masthead still renders its heading, its two filter triggers (`[data-testid="exit-slot-filter"]` and `[data-testid="exit-country-filter"]`) and `[data-testid="exit-count"]`. Proven by `npm run e2e:browser`.

## Problem

Measured against `table-page`, the masthead is a visible frame difference.

- **One band, not three.** `app-exits-1440.png` draws `Heading level={1}` "Exits" at y≈38, then a filter row
  (two `Selector` pills at x=320-427 and x=442-577, the Summary line, and "View options" flush right),
  closed by a 1px rule at y=127. `table-page-1440.png` instead puts the heading and one action in the
  header, then a four-column metadata grid, then a toolbar row inside the content, a `SegmentedControl`
  flush left and a `TextInput` "Search…" flush right, with no rule under the header.
- **Pinned, not scrolling.** `table-page` keeps its document title and toolbar in the content slot, so they
  scroll with the table ("The masthead scrolls. … A document's own title is not chrome",
  `table-page/page.tsx:112-119`, `:872-879`). Exits keeps all of it in the `Layout` `header` slot
  (`web/src/ExitTable.tsx:998-1041`), which `table-filter` pins under `LayoutHeader hasDivider`.
- **Stacking at 390.** `app-exits-390.png` stacks heading (y≈83), the two `Selector`s side by side (y≈138),
  the Summary line, "View options" on its own line (y≈220), a rule at y≈250, then the table.
  `table-page-390.png` stacks heading + action, the metadata list, the `SegmentedControl`, the search box,
  then the table.

## Reference

Spec decision 16 closes the masthead-composition items in Exits as `wontfix`: they exist only because the
screen was measured against `table-page`. `table-filter` builds the same two-row band the app does, a
heading row, then `filterBar` plus a toolbar-end cluster holding the View options trigger, under
`LayoutHeader hasDivider` (`table-filter/page.tsx:4369`), which is what `web/src/ExitTable.tsx:999`
renders.

## Fix

None. Closed by decision 16. Do not move the heading, filter row, View options or rotate status line out of
the `header` slot: that would make the screen diverge from `table-filter`, the template it was scaffolded
from (issue 43), and would turn a pinned masthead into a scrolling one for no gain the user asked for.

## Behaviour change

No.

## Verify

Nothing to verify, no change is made.

## Not verified

Whether the band is actually pinned while the table scrolls was **not observed**: no scrolled shot exists
(R1, "Not captured in this pass"). The pin-versus-scroll difference above is therefore a source reading of
`table-page`'s docstring and `table-filter`'s frame, not a measurement. `table-filter` was never rendered
(decision 22).
