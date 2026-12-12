# 45: The Probe column's sort control does nothing

**What to build:** Clicking the Probe column header sorts the Exits table by the exit's last probed country, with the unprobed rows grouped together.

**Blocked by:** None (can start immediately)

**Status:** ready-for-agent

Severity: high
Screen: Exits
Source finding: Exits-F3
Pass: second

## Acceptance criteria

- [ ] Clicking the Probe header changes the row order, and the unprobed rows stay grouped. Proven by a browser run that reads the order of `[data-testid^="exit-row-"]` before and after the click.
- [ ] `npm run lint` passes. Proven by `npm run lint`.

## Problem

The Probe column declares `sortable: true` (`web/src/ExitTable.tsx:319`), which means "sortKey = column
key" (`Table/types.ts:152-176`). `ExitRow` has `probedCountry` and `rawProbedCountry` and no `probe`
(`web/src/ExitTable.tsx:82-115`), so the default comparator reads `a["probe"]` and `b["probe"]`, both
`undefined`, and every row compares equal
(`web/node_modules/@astryxdesign/core/src/Table/plugins/sortable/useTableSortableState.tsx:173-205`).
The sort is a stable no-op while the header still offers the control, `app-exits-1440.png` shows "Probe"
with the ↑↓ affordance.

The sibling columns already do it right: `role` uses `{sortKey: "depth"}` (`:272`), `lease`
`{sortKey: "leaseLabel"}` (`:305`), `age` `{sortKey: "ageMs"}` (`:360`).

## Reference

`sortable: true` means "sortKey = column.key" (`Table/types.ts:152-176`); the default comparator reads
`a[sortKey]`/`b[sortKey]` (`useTableSortableState.tsx:179-180`). The `table-page` template names this exact
failure: "**Sort keys default to the column key, so derived columns need comparators.**"
(`table-page/page.tsx:74-78`).

Missing values are handled by the framework, not by the caller: `isMissingSortValue` treats `null` as
missing (`useTableSortableState.tsx:38-44`) and the comparator returns `1` for a missing `a` and `-1` for a
missing `b` (`:185-195`), so rows with no probe sort to the end without a custom comparator.

Spec decision 19: functional bugs, the Exits probe sort no-op among them, are fixed in the second pass,
each as its own commit.

## Fix

One line, at `web/src/ExitTable.tsx:319`:

```tsx
sortable: { sortKey: "rawProbedCountry" },
```

`rawProbedCountry` is `string | null` (`web/src/ExitTable.tsx:107`), so the ", " rows fall into the
framework's missing-value branch and group at the end. No comparator is needed and the `comparators`
option at `useTableSortableState` (`:554-560`) stays untouched.

Commit this alone, per decision 19.

## Behaviour change

Yes. Before: clicking the Probe header re-renders the same order. After: rows sort by the geo endpoint's
last probed country, with the unprobed rows grouped by the framework's missing-value rule.

## Verify

- Click the Probe header in the running Cockpit and confirm the row order changes.
- Confirm the unprobed (", ") rows stay grouped together, and note which end they land on in each
  direction, that is the framework's missing-value handling, not a defect.
- `npm run lint` must stay green.

## Not verified

No rendered evidence of this sort exists: the browser scenario never clicks a Probe header, and the sort
interaction was not exercised in the render pass. The fix is a source reading of the installed
`useTableSortableState`.
