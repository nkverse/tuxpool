# 25: The Slots frame derives from `table-filter`, not the accepted `table-page`

**What to build:** Nothing is built here: the spec's template mapping for Slots is corrected to `table-filter`, and the screen keeps the frame it was scaffolded from.

**Blocked by:** None (can start immediately)

**Status:** wontfix

Severity: medium
Screen: Slots
Source finding: Slots-F4, R1, R5, R11
Pass: first

## Acceptance criteria

- [ ] No change is made to the Slots frame. Proven by the ticket's `Status: wontfix` and spec decision 16.

## Problem

`web/src/table-view.ts:7-8` is byte-identical to `COMPACT_SURFACE_QUERY` in
`/tmp/opencode/astryx-templates/table-filter/page.tsx:1131-1132`, and
`isCompactSurface` (`web/src/SlotTable.tsx:204`), `detailWidth`
(`web/src/SlotTable.tsx:205-209`), the active-row id and the View options
popover with columns and density (`web/src/SlotTable.tsx:645-674`) reuse the
same names and shapes. `table-filter` is "Filterable Table", token bar, saved
views, column and grouping options, resizable detail pane, a different frame
from `table-page`'s "block of record-level facts, narrowed three ways". The
spec's accepted mapping at `.scratch/astryx-ui-audit/spec.md:31` was
`table-page` + `layout/side-panels`.

Three independent render facts confirm the `table-filter` frame: the pinned
header slot (R1, `app-slots-1440.png`), `dividers="rows"` row hairlines (R5,
`app-slots-1440.png`) and the no-match `EmptyState` that replaces the whole
table including its column header (R11,
`app-slots-search-no-match-1440.png`).

## Reference

- Spec decision 16: "**Re-mapped yardstick**: Slots and Exits are judged against
  `table-filter`, the template they were scaffolded from. Findings that existed
  only because they were measured against `table-page` are closed as `wontfix`
  with that reason."
- The re-mapping is why issue 23 (pinned masthead) is closed.

## Fix

None. Closed by spec decision 16: the spec's template mapping for Slots is
`table-filter`, not `table-page`. No code change and no restructuring to
`table-page` (which would also have required the masthead move of issue 23).

## Behaviour change

No.

## Verify

Nothing to verify for this issue. The spec's mapping table (decision 7) is the
artefact that changed, not the app.

## Not verified

- `table-filter` itself was never rendered, so "the app matches the template it
  derives from" is a source reading plus three app-side render facts, not a
  rendered pair (spec decision 22).
