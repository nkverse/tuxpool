# 50: Exits has no free-text search: 23 rows can only be narrowed by two `Selector`s

**What to build:** A user can narrow the Exits inventory by typing free text, not only with the two selectors.

**Blocked by:** None (can start immediately)

**Status:** ready-for-agent

Severity: medium
Screen: Exits
Source finding: exits.md Rendered evidence R1 (render-only; no source finding)
Pass: second

## Acceptance criteria

- [ ] A search box appears in the Exits masthead at 1440x900 and 390x844, and a query that matches nothing still offers a way out through `[data-testid="clear-exit-filters"]`. Proven by a browser render of the no-match state.
- [ ] `[data-testid="exit-count"]` stays correct with a query applied. Proven by the same render.

## Problem

Neither candidate template's search affordance exists on this screen:

- `table-page` puts a `TextInput` "Search…" flush right in its toolbar (`table-page-1440.png`);
- `table-filter` puts a `PowerSearch` query bar above the table (`table-filter/page.tsx:4417`).

`app-exits-1440.png` shows neither, and the file imports no `TextInput` or search component, the only way
to narrow the inventory is the two `Selector`s at `web/src/ExitTable.tsx:664-693` (Slot and Country). The
gap shows in the states too: `app-exits-filter-no-match-1440.png` offers only "Clear filters", and
`app-exits-empty-1440.png` offers nothing, so an operator looking for one address has to scan the rows or
filter by a slot they already know.

This is the one render observation in R1 that is a deviation from **both** templates, so decision 16's
re-mapped yardstick does not close it.

## Reference

Spec decision 16 re-maps the yardstick to `table-filter`; `table-filter` ships a query bar. Spec decision 2
wants the app to look as if it were scaffolded from the shipped templates with only the content replaced.

## Fix

Needs a product decision before it can be specified, so it is not `ready-for-agent`:

- **(a)** a `TextInput` search over address and slot, in `table-page`'s shape (toolbar-end, flush right);
- **(b)** `table-filter`'s `PowerSearch` query bar, which is the template this screen was scaffolded from
  (issue 43) and would match its filter row;
- **(c)** leave it, and record that Exits deliberately ships only the two field filters.

## Behaviour change

Yes, under (a) or (b): a search box appears in the masthead and the filtered-empty state gains a second
way out. No change under (c).

## Verify

If (a) or (b) is chosen: render at 1440 and 390 with a query that matches nothing, and confirm the no-match
state still offers "Clear filters" and that the Summary line's count (`:694-698`) stays correct.

## Not verified

Decision annotation: the open question that held this ticket at its previous status, recorded in the Fix section where stated and in this section where stated, is resolved by the decision in the Decision section below.

`table-filter` was never rendered, so its query bar's appearance is a source reading (decision 22). Whether
operators need free-text search on this Destination is a product question the audit cannot answer, hence
`needs-triage`. The search interaction was never exercised.

## Decision

Decided in the implementation pass (user delegated): Add a TextInput search as the first filter-bar
control, not PowerSearch, labelled Search exits with hidden label, placeholder, small size, width
260, clear control, search icon and testid exit-search. Match case-insensitively over address, slot,
city, country, probed country and lease label, include the query in hasFilters and clearFilters,
keep exit-count unchanged, and announce the count through a dedicated replace announcer.
