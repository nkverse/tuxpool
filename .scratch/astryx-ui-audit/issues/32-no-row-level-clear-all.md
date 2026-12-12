# 32: There is no row-level "Clear all" while a filter is on

**What to build:** While a filter is on, a user can reset the search and the runtime filter together from one control beside the slot count.

**Blocked by:** None (can start immediately)

**Status:** ready-for-agent

Severity: medium
Screen: Slots
Source finding: R4
Pass: first

## Acceptance criteria

- [ ] With a query or a runtime filter set, the readout reads "N slots" followed by a "Clear all" control, and clicking it resets both filters and restores the full table. Proven by a browser render of the filtered state; no testid exists for "Clear all", so one would need adding.
- [ ] With no filter on, no "Clear all" appears, and the no-match state's own "Clear filters" button still works. Proven by the same render.

## Problem

While a filter is on, the filter row offers no single reset. The only resets are
the search input's own X, which clears the query only, and the runtime
`Selector`'s clear. Visible in `app-slots-search-no-match-1440.png`: the readout
reads "0 slots" with no reset next to it.

## Reference

- The scaffolded template ends the readout with `• Clear all` as a `Link`
  whenever a filter is on
  (`/tmp/opencode/astryx-templates/table-filter/page.tsx:3476-3490`):
  `<Text type="supporting" color="secondary">•</Text>` followed by
  `<Link type="supporting" onClick={clearAll}>Clear all</Link>`, with the comment
  "Href-less, so Link renders a `<button>`: this resets the filter array, it
  does not navigate."
- The count `Text` itself already matches the template
  (`web/src/SlotTable.tsx:720-723` against `:3481-3483`).

## Fix

In the filter row, after the count `Text` at
`web/src/SlotTable.tsx:720-723`, render the template's group while a filter is
on (`query !== "" || runtimeFilter !== null`):

```tsx
<Text type="supporting" color="secondary">•</Text>
<Link type="supporting" onClick={clearAll}>Clear all</Link>
```

where `clearAll` clears both `query` and `runtimeFilter`, the same reset the
no-match `EmptyState` already performs at `web/src/SlotTable.tsx:770-773`.
`Link` is already imported at `web/src/SlotTable.tsx:21`.

## Behaviour change

Yes, a new row-level affordance appears while any filter is on; clicking it
clears the search and the runtime filter together. With no filter on, the row is
unchanged.

## Verify

- With a query or a runtime filter set, the readout reads "N slots • Clear all";
  clicking "Clear all" resets both filters and restores the full table.
- With no filter on, no "Clear all" appears.
- The no-match `EmptyState`'s own "Clear filters" button still works.

## Not verified

- The template half of the comparison is source-only: `table-filter` was never
  rendered (spec decision 22).
- Whether the reset should also be reachable from the no-match empty state only
 no; both affordances exist in the template.
