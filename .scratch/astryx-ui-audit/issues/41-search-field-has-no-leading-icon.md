# 41: The search field has no leading icon

**What to build:** The slot search field shows a leading search icon at every width, with its value, clear control and hidden label unchanged.

**Blocked by:** None (can start immediately)

**Status:** ready-for-agent

Severity: low
Screen: Slots
Source finding: R4
Pass: first

## Acceptance criteria

- [ ] The search field shows a leading search icon at 1440x900 and 390x844. Proven by a browser render of Slots; no testid exists for the search field, so one would need adding.
- [ ] The field's clear control still clears the query. Proven by the same render.

## Problem

The search `TextInput` at `web/src/SlotTable.tsx:699-708` renders 260×35 with
no leading icon, in both `app-slots-1440.png` and
`app-slots-search-no-match-1440.png`.

## Reference

- The scaffolded template's filter row leads with
  `TextInput size="sm" startIcon={SearchIcon}`
  (`/tmp/opencode/astryx-templates/table-filter/page.tsx:3424-3434`), under the
  comment "Search leads the row: it is the broadest filter".
- The icon is the only visual cue that the field is a search box; the placeholder
  carries it today.

## Fix

Add `startIcon={SearchIcon}` to the `TextInput` at
`web/src/SlotTable.tsx:699-708` and add `SearchIcon` to the
`@heroicons/react/24/outline` import at `web/src/SlotTable.tsx:50`. Keep
`width={260}` and `hasClear` as they are, both are documented props and not
findings.

## Behaviour change

No. The field's value, clear button and behaviour are unchanged; the icon is
decorative and the hidden label (`isLabelHidden`) still names it.

## Verify

- The search field shows a leading search icon at 1440 and at 390
  (`app-slots-390.png` layout).
- `hasClear` still clears the query.

## Not verified

- The template half of the comparison is source-only: `table-filter` was never
  rendered (spec decision 22).
- Exits has no search `TextInput` at all, its filter bar is built from
  `Selector`s (`web/src/ExitTable.tsx:662-690`), so there is no cross-screen
  duplicate.
