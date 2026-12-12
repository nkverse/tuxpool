# 31: The no-match `EmptyState` has no icon and demotes its primary action

**What to build:** When a search matches nothing, the empty state shows an icon and its "Clear filters" action is the primary action, and it still clears both filters.

**Blocked by:** None (can start immediately)

**Status:** ready-for-agent

Severity: medium
Screen: Slots
Source finding: R11
Pass: first

## Acceptance criteria

- [ ] Searching `zzz-no-such-slot` shows an empty state with a search icon and a primary "Clear filters" button. Proven by a browser render of the no-match state; no testid exists for the no-match empty state, so one would need adding.
- [ ] Clicking "Clear filters" clears both the query and the runtime filter, and the table returns. Proven by the same render.

## Problem

`web/src/SlotTable.tsx:762-776` replaces the whole table, column header
included, with an `EmptyState` that has a title, a description and one
**secondary** "Clear filters" button, and **no icon**.

Visible in `app-slots-search-no-match-1440.png`: the empty state starts at
y≈215 in an otherwise empty content area, with no icon and the only action
rendered as a secondary button.

## Reference

- The scaffolded template's no-match state
  (`/tmp/opencode/astryx-templates/table-filter/page.tsx:4517-4532`) is the same
  replace-the-table shape, but with `icon={<Icon icon={SearchIcon} size="lg" />}`
  and two actions, the first at the default (primary) variant.
- `component EmptyState --dense`: "Always include a title and next step."

## Fix

In `web/src/SlotTable.tsx:762-776`:

1. Add `icon={<Icon icon={SearchIcon} size="lg" />}` to the `EmptyState`
   (`Icon` is already imported at `web/src/SlotTable.tsx:13`; add
   `SearchIcon` to the `@heroicons/react/24/outline` import at
   `web/src/SlotTable.tsx:50`).
2. Drop `variant="secondary"` from the "Clear filters" `Button`
   (`web/src/SlotTable.tsx:767-774`) so it renders at the default primary
   variant, as the template's first action does.

The template's second action is "Power search", a feature this app does not
have, so no second action is added.

## Behaviour change

No. Same state, same reset behaviour; the action is promoted and the state
gains an icon.

## Verify

- Search with no matches (`zzz-no-such-slot`, the
  `app-slots-search-no-match-1440.png` state): the empty state shows a search
  icon and a primary "Clear filters" button.
- Clicking "Clear filters" still clears both the query and the runtime filter.

## Not verified

- The template half of the comparison is source-only: `table-filter` was never
  rendered (spec decision 22).
- The Exits Destination renders the same shape without an icon and with a
  secondary action (`web/src/ExitTable.tsx:1053-1066`), so this is a
  cross-screen duplicate; the spec assigns no owner for it. If the Exits audit
  is given ownership, this file becomes `wontfix` naming Exits.
- The "No slots yet" `EmptyState` at `web/src/SlotTable.tsx:749-761` remains
  uncaptured, the state is unreachable without a 30-minute TTL (R18).
