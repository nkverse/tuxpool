# 56: Empty states are rendered beside the table instead of through the `emptyState` prop

**What to build:** An empty Exits table shows its empty state in the same slot it shows today, with no table header painted above it.

**Blocked by:** None (can start immediately)

**Status:** wontfix

Severity: low
Screen: Exits
Source finding: Exits-F10; exits.md Rendered evidence R4
Pass: second

## Acceptance criteria

- [ ] In the no-match and snapshot-empty states at 1440x900 and 390x844, `[data-testid="exits-empty"]` is still top-aligned in the content area with no table header above it. Proven by browser renders of both states.
- [ ] `[data-testid="clear-exit-filters"]` still clears both filters. Proven by `npm run e2e:browser`.

## Problem

The `Table` is rendered only when rows exist, so its own empty state is never reached
(`web/src/ExitTable.tsx:1047-1080`): the "No exits yet" branch (`:1048-1052`) and the filtered-empty branch
(`:1054-1066`) both sit in `LayoutContent` beside where the `Table` would be (`:1068`).

R4 confirms it: in `app-exits-empty-1440.png` and `app-exits-filter-no-match-1440.png` both states are
top-aligned in the content area (title at y≈187, about 60px below the masthead rule at y=127), and no
`Table` header or scroll region is painted.

## Reference

`component Table --dense`: `emptyState`, "Content that shows when data is an empty array, for example an
EmptyState that says no rows match the filters", and Best Practices: "When filters or a search can leave no
rows, set emptyState to say so and offer a way out, for example an EmptyState with a 'Clear filters'
Button."

Both shipped templates do what the app does: `table-page` (`:940-951`) and `table-filter` (`:4516-4518`).
The doc and the templates disagree, and under spec decision 16 `table-filter` is the yardstick this screen
is judged against, so the app currently matches its template.

## Fix

Needs a maintainer call, hence `needs-triage`:

- **(a)** keep the "no exits yet" branch as is (it is about the snapshot, not the table) and pass the
  filtered-empty state through the prop instead of the ternary:

  ```tsx
  <Table<ExitRow>
    …
    emptyState={
      <EmptyState
        title="No exits match these filters"
        description="Clear a filter to see the rest of the inventory."
        actions={<Button label="Clear filters" onClick={clearFilters} data-testid="clear-exit-filters" />}
      />
    }
  />
  ```

- **(b)** leave it, since both shipped templates render empty states beside the table, and say so in the
  screen's comments.

## Behaviour change

No, under either path: the same `EmptyState` renders in the same slot. Under (a) the `Table` frame exists
behind it, so verify the header row is not painted above the state.

## Verify

Under (a): render the no-match state at 1440 and 390 and confirm the state is still top-aligned in
`LayoutContent padding={4}` with no table header above it, and that `clear-exit-filters` still clears both
filters (`:642-645`).

## Not verified

Decision annotation: the open question that held this ticket at its previous status, recorded in the Fix section where stated and in this section where stated, is resolved by the decision in the Decision section below.

Neither template was rendered in an empty state (R4), so the comparison is source-only. The empty and
no-match states were never captured at 390. `emptyState`'s exact rendering inside the `Table`'s scroll
region in 0.7.17 was not observed.

## Decision

Decided in the implementation pass (user delegated): No change will be made: accept rendering empty
states beside the table as it stands. Both shipped templates do exactly this and table-filter is
this screen yardstick, so the app matches its template and the Table emptyState prop does not
override the scaffold.
