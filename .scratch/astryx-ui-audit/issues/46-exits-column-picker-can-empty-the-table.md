# 46: The column picker is hand-rolled and can empty the table

**What to build:** A user cannot hide the Exit column or empty the table from the column picker, and can reset the picker to the default set.

**Blocked by:** None (can start immediately)

**Status:** ready-for-agent

Severity: high
Screen: Exits
Source finding: Exits-F5
Pass: second

## Acceptance criteria

- [ ] Unchecking every box in the View options picker leaves the Exit column visible and its checkbox disabled. Proven by a browser run against the picker; no testid exists for the picker or its checkboxes, so one would need adding.
- [ ] A reset control restores the default columns, and `[data-testid="exit-count"]` and the exit rows still render. Proven by the same run and by `npm run e2e:browser`.

## Problem

Column visibility is a hand-written state machine (`web/src/ExitTable.tsx:408-409`, `:614-621`,
`:728-752`) where the sibling uses Astryx's documented hooks, and nothing stops the table being emptied:

- Unchecking all ten boxes leaves `activeColumns` empty, so `columns` is `[]`
  (`web/src/ExitTable.tsx:618-620`) and the `Table` renders no columns at all. The compact branch
  (`:615-617`) can do the same with the three `COMPACT_COLUMNS` keys.
- There is no reset and no always-visible column, so the Exit identifier column, the one column an
  operator needs, can be hidden.
- The app re-implements the kept/added ordering (`:733-742`) that `useTableColumnSettingsState` already
  provides, and its popover is ordered and spaced differently from Slots' (Exits: Columns, Divider, Density
  at `:730-765`; Slots: Density, Divider, Columns at `web/src/SlotTable.tsx:645-674`), with
  `density="compact"` set only on Exits' `CheckboxList` (`:744`).

## Reference

`web/src/SlotTable.tsx:119-120`, `:267-275`, `:455-460`, `:662-669` is the working pattern:
`COLUMN_OPTIONS` marks the identifier column `{ key: "slot", label: "Slot", isAlwaysVisible: true }`,
`useTableColumnSettingsState` owns the active keys, `useTableColumnSettings(columnState.columnSettingsConfig)`
is registered as a plugin, and the `CheckboxListItem` is disabled for the always-visible column.

`component useTableColumnSettings --dense`: "Headless column visibility/ordering … Provides filtered
columns, toggle helpers, MultiSelector options". The 0.7.17 hook returns `toggleColumn`, `showAllColumns`,
`resetToDefault` and `setActiveColumnKeys` ("Enforces that `isAlwaysVisible` columns remain in the active
set"), and its docs say: "Mark essential identifier columns (like name or ID) with `isAlwaysVisible: true`
so users cannot accidentally hide them"
(`web/node_modules/@astryxdesign/core/src/Table/plugins/columnSettings/useTableColumnSettingsState.tsx:104-143`,
`:193-264`).

Spec decision 19: functional bugs, the Exits column picker that can empty the table among them, are
fixed in the second pass, each as its own commit.

## Fix

Rebuild the picker on the hooks, as Slots does.

```tsx
const columnState = useTableColumnSettingsState<ExitColumnKey>({
  columns: EXIT_COLUMNS.map(column => ({
    ...column,
    isAlwaysVisible: column.key === "address",
  })),
  activeColumnKeys: activeColumns,
  onChangeActiveColumnKeys: keys => setActiveColumns([...keys]),
  defaultColumnKeys: DEFAULT_COLUMNS,
});
const columnPlugin = useTableColumnSettings<ExitRow, ExitColumnKey>(
  columnState.columnSettingsConfig,
);
```

Then:

1. register `columnSettings: columnPlugin` in `plugins` (`web/src/ExitTable.tsx:604-611`);
2. read `columnState.activeColumnKeys` in the `columns` memo (`:614-621`) instead of `activeColumns`;
3. drive the `CheckboxList` from `columnState.setActiveColumnKeys` (`:730-752`) and set
   `isDisabled={option.isAlwaysVisible === true}` on the Exit item, as `web/src/SlotTable.tsx:669` does;
4. match Slots' popover order (Density, Divider, Columns) and drop `density="compact"` (`:744`);
5. expose `columnState.resetToDefault` in the popover if a reset control is wanted, `showAllColumns` and
   `resetToDefault` both exist in 0.7.17, and with `defaultColumnKeys: DEFAULT_COLUMNS` a reset restores the
   nine-column default (`:148-158`).

Do issue 61's label de-duplication in the same change: `EXIT_COLUMNS` becomes the hook's option list, so
its ten hand-written labels should come from the column definitions instead.

Commit this alone, per decision 19.

## Behaviour change

Yes. Before: every column can be hidden, including Exit, and there is no way back except re-checking boxes
by hand. After: the Exit column cannot be hidden (its checkbox is disabled), the popover matches Slots'
order and density, and a reset to the default set is available.

## Verify

- Uncheck every box in the picker: the Exit column must stay and its checkbox must be disabled.
- Reset to default restores `DEFAULT_COLUMNS`.
- At a compact width the compact branch still shows address/live/slot.
- Render the "View options" popover at 1440 and 390, it has never been captured, and compare its order and
  density with Slots'.
- `npm run lint` must stay green.

## Not verified

The popover was never rendered at any width (R3, "Not captured in this pass"), so neither the current
picker nor the rebuilt one has a picture. The compact branch at 390 was only seen with the default column
set. The 0.7.17 hook surface was read from the installed package source, not from a rendered picker.
