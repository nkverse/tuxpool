# 24: Row activation on `<tr>` contradicts the `Table` component docs

**What to build:** Nothing is built here: whole-row activation stays, per spec decision 17, and the `Table` component doc's opposite advice is recorded as closed.

**Blocked by:** None (can start immediately)

**Status:** wontfix

Severity: high
Screen: Slots
Source finding: Slots-F3
Pass: first

## Acceptance criteria

- [ ] No change is made to row activation. Proven by the ticket's `Status: wontfix` and spec decision 17.
- [ ] A row still opens the Inspector from the keyboard: focusing `[data-testid="slot-row-slot-0"]` and pressing Enter opens `[data-testid="slot-detail"]`. Proven by `npm run e2e:browser`.

## Problem

`web/src/SlotTable.tsx:285-321` opens the Inspector from the row itself:
`tabIndex: 0`, `"aria-current"`, `onClick` and `onKeyDown` on the `<tr>`.

`component Table --dense` states the opposite: "Table has no onRowClick prop: to
open a row, put a Link or Button in its main cell's renderCell", repeated in
`web/node_modules/@astryxdesign/core/src/Table/Table.doc.mjs:502` and
exemplified at `Table.doc.mjs:405-425`. The consequence today: the focused
`<tr>` has no role and no accessible name, so nothing announces that it is
activatable, and `aria-current` on a `<tr>` is not a row-selection state in the
table pattern. The keyboard path itself works.

## Reference

- The shipped `table-filter` template does exactly what this screen does,
  `tabIndex: 0`, `"aria-current"`, `onClick` with the identical
  `closest('input, button, a, select, textarea')` guard, `onKeyDown` for
  Enter/Space, under the comment "There is no first-class row activation
  plugin, so this reaches the `<tr>` through transformBodyRow"
  (`/tmp/opencode/astryx-templates/table-filter/page.tsx:2720-2776`).
- The installed 0.7.17 offers no row-activation API:
  `useTableRowExpansion.hasRowClickExpansion` is documented "pointer-only" and
  opens an inline panel, not an Inspector; `useClickableContainer` is
  pointer-only; `onRowFocus`/`onRowBlur` at `Table/BaseTable.tsx:354-355` are
  internal windowing props.
- Spec decision 17: "Row activation follows the template: whole-row activation
  stays. … The `Table` component docs say the opposite; the template wins."

## Fix

None. Closed by spec decision 17: the template wins over the component doc, so
the `Button`-in-`renderCell` alternative (b) is not taken and the announcement
gap is not closed in this pass. Keep `tabIndex`, `onClick`, `onKeyDown` and
`aria-current` as they are; issue 22 adds only the `xstyle` the template
returns.

## Behaviour change

No change is made. (Had option (b) been taken: before, the whole row is a click
target and one tab stop per row, Enter/Space anywhere on the row opens the
Inspector, and clicking the Run `Link` does not open it; after, only the Slot
cell's `Button` is a tab stop and a click target, clicking elsewhere does
nothing, the Run link is unchanged, and `lastRowRef`
(`web/src/SlotTable.tsx:217`) must become a button ref for the close-focus
return at `web/src/SlotTable.tsx:481-485`.)

## Verify

Nothing to verify for this issue. The screen-reader claim stays unmeasured,
see below.

## Not verified

- No accessibility tree was inspected and no axe run; the announcement gap is
  read from the Astryx doc and the ARIA table pattern, not measured.
- No render captured keyboard focus on a row.
