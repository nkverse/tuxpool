# 61: `EXIT_COLUMNS` restates every column header that `columnsFor()` already declares

**What to build:** The column picker lists the same ten labels in the same order, derived from the column definitions instead of a second hand-written list.

**Blocked by:** 46

**Status:** ready-for-agent

Severity: low
Screen: Exits
Source finding: Exits-F11 (duplicated column-label list)
Pass: second

## Acceptance criteria

- [ ] The View options picker shows Exit, Role, City, Country, Lease, Probe, Verified, Slot, First seen and Status, in that order. Proven by a browser render of the picker; no testid exists for the picker, so one would need adding.
- [ ] `npm run lint` passes and no unused constant is left behind. Proven by `npm run lint`.

## Problem

`EXIT_COLUMNS` (`web/src/ExitTable.tsx:129-143`) lists ten `{key, label}` pairs whose labels are the same
strings as the `header` of each column declared in `columnsFor()` (`:259-381`), Exit, Role, City, Country,
Lease, Probe, Verified, Slot, First seen, Status. The two lists must be kept in step by hand, and they
drive different things: `EXIT_COLUMNS` order is what the picker shows (`:738`, `:745-751`) while
`DEFAULT_COLUMNS` (`:148-158`) is what the table shows.

## Reference

`npm run lint` (typecheck + knip) passes, so nothing catches a label that drifts from its header.

The declaration order of `columnsFor()` (address, role, city, country, lease, probe, verified, slot, age,
live) is identical to `EXIT_COLUMNS`' order, so deriving the options preserves what the picker shows today.

## Fix

Derive the picker options from the column definitions instead of restating them. Do it inside issue 46's
change, which replaces `EXIT_COLUMNS` with the `columns` option of `useTableColumnSettingsState`, that
option needs `{key, label, isAlwaysVisible}` entries, and the labels should come from the same source as the
headers:

```tsx
const columnOptions = useMemo(
  () =>
    (Object.keys(allColumns) as ExitColumnKey[]).map(key => ({
      key,
      label: allColumns[key].header,
      isAlwaysVisible: key === "address",
    })),
  [allColumns],
);
```

`allColumns` is already memoised at `:613`. If a module-level constant is preferred, lift `columnsFor()` to
module scope and derive `EXIT_COLUMNS` from it once.

## Behaviour change

No. The picker shows the same ten labels in the same order.

## Verify

- Open the "View options" popover and confirm the labels read Exit, Role, City, Country, Lease, Probe,
  Verified, Slot, First seen, Status, in that order.
- `npm run lint` must stay green, and `knip` must not flag the removed constant.

## Not verified

The picker popover was never rendered at any width (R3, "Not captured in this pass"), so the labels'
rendering is unverified both before and after. Whether `TableColumn.header` in 0.7.17 is always a string,
it is used as one here, was read from the app's own column definitions, not from the component docs.
