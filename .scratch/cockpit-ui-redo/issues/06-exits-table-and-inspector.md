# 06: Rebuild Exits with the template filter bar and exit inspector

**What to build:** The Exits destination uses the template's own filter bar for slot and
country instead of two hand-made selects, gains column visibility, density and sorting, and
opens an exit inspector from a row. Rotate lives in the inspector with its one-change cost
and its refusal reason when allowance is spent.

**Blocked by:** 03.

**Status:** resolved

- [x] Exits can be filtered by slot and by country through the template's filter bar.
- [x] Column visibility, density and sorting come from the template, not hand-made controls.
- [x] Activating an exit row opens the inspector with address, slot, city, country, age and
      leasable state.
- [x] Rotate is in the inspector, states that it spends one change, and is refused with a
      reason when the allowance is gone.
- [x] The exit table still renders from live data, including the seeded exit the browser
      scenario asserts on, and its rows keep their identifiers.


## Comments

- Branch: `ticket/06-exits-table`
- Implementation commit: `b0b936f4`; merge of `feat/cockpit-ui-redo` at `29dde639` into
  `d483c577`. The resolution commit below also carries the default column order.
- Frame: `ExitTable` now renders the template's full-height `Layout` with a
  `LayoutHeader` filter/actions band and a `LayoutContent` table. The local StyleX block
  is only the template's page surface, clickable/active row and panel styles.
- Filter bar: the template's hidden-label `Selector`s for `Slot` and `Country` (closed
  trigger reads `All slots` / `All countries` / `Slot is …` / `Country is …`), with the
  existing `exit-count` readout. `exit-slot-filter`, `exit-country-filter` and
  `clear-exit-filters` are unchanged.
- View: the template's View options popover now carries `CheckboxList` column visibility
  and a density `RadioList`; sorting is the template's `useTableSortableState` +
  `useTableSortable` header controls. All six columns are visible by default; Exit, City,
  Country and Status (`leasable`/`held`) lead the order so the asserted live data stays on
  screen beside the open inspector.
- Inspector: row activation uses the template's `transformBodyRow` plugin (click, Enter,
  Space; inner controls keep their own events). The resizable `ResizeHandle` +
  `LayoutPanel` inspector shows address, slot, city, country, age and leasable state, and
  swaps to the template `BottomSheet` below the compact surface query. Added
  `exit-inspector`, `exit-inspector-handle` and `inspector-close`.
- Rotate: lives in the inspector behind the existing `rotate-<ip>` test id, with the
  one-change cost line and the existing `Rotate: <reason>` refusal line. The confirm dialog, `confirm-rotate`,
  `rotate-error`, `rotate-status`, announcements and the request body
  (`action: "rotate"`, `slot`, `arg: ip`) are unchanged.
- Checks: `npm run lint` pass; `npm test` 297 pass; `npm run e2e:browser` pass
  (seeded exit row, stop delivered → acked, start dispatched); `npm --prefix web run build`
  pass; `npx astryx doctor --built dist` pass 26, warn 0, fail 0.
- Screenshots (agent-browser, inspector open):
  `/tmp/opencode/cockpit-ui-redo-notes/screens/06-exits-desktop.png` at 1280×900 and
  `/tmp/opencode/cockpit-ui-redo-notes/screens/06-exits-narrow.png` at 700×800.
- Deviations: the seeded slot is stopped when the screenshots are taken, so Rotate correctly
  shows its `slot is not connected` refusal rather than the confirm dialog; dialog wiring is
  unchanged.
