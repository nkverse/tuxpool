# 22: The selected slot row is invisible and no row signals that it is clickable

**What to build:** A user can see which slot row is open in the Inspector, and every row shows a pointer cursor to signal that it can be clicked.

**Blocked by:** None (can start immediately)

**Status:** ready-for-agent

Severity: high
Screen: Slots
Source finding: Slots-F1, R7
Pass: first

## Acceptance criteria

- [ ] With `[data-testid="slot-row-slot-0"]` open at 1440x900, that row's band is lighter than its neighbours (the sibling's step is 38 to 60). Proven by a browser render with the Inspector open.
- [ ] Hovering a row that is not open keeps the hover wash distinguishable from the active band, and the cursor is a pointer over any row. Proven by the same render.

## Problem

The row-activation plugin at `web/src/SlotTable.tsx:285-321` returns only
`htmlProps`; it returns no `xstyle`. Every row therefore paints the page
surface, and nothing marks either the open row or the fact that a row can be
clicked.

Measured in the renders: in `app-slot-inspector-1440.png` every row band at
x=700 is `(38,38,38)`, the page surface, the open `slot-0` row is
pixel-identical to `slot-1` and `slot-2`. In the same app, same theme and same
`Table`, `app-exit-inspector-1440.png` shows the open row as a `(60,60,60)`
band at y=169..209 against `(38,38,38)` for every other row.

This is the most visible defect on the screen and the first fix of the Slots
pass.

## Reference

- The shipped `table-filter` template returns
  `xstyle: isActive ? [...props.xstyle, styles.clickableRow, styles.activeRow] : [...props.xstyle, styles.clickableRow]`
  (`/tmp/opencode/astryx-templates/table-filter/page.tsx:2772-2774`), where
  `clickableRow` is `cursor: pointer` and `activeRow` sets `backgroundColor`
  and `--table-row-overlay` to `colorVars['--color-overlay-pressed']`
  (`:1756-1769`).
- The app's own sibling does the same: `web/src/ExitTable.tsx:184-192` declares
  the two styles and `web/src/ExitTable.tsx:595-597` returns them.
- Spec decision 17: row activation follows the template; Slots must regain the
  template's `xstyle` (pointer cursor on every row, active highlight on the
  selected row). The `stylex.create` this needs stays, so the
  `built-astryx-purity` warning in `astryx doctor --built .` is accepted and
  documented; it appears in neither CI gate (`doctor` on source, `doctor
  --built dist`).
- StyleX is already compiled for this app (`web/vite.config.ts` uses
  `stylex.vite()`), and `ExitTable.tsx` already imports it.

## Fix

In `web/src/SlotTable.tsx`:

1. Add `import * as stylex from "@stylexjs/stylex";` and
   `import { colorVars } from "@astryxdesign/core/theme/tokens.stylex";`
   (both are already used by `web/src/ExitTable.tsx`).
2. Add a `stylex.create` block with exactly the sibling's two rules:
   `clickableRow: { cursor: "pointer" }` and
   `activeRow: { backgroundColor: colorVars["--color-overlay-pressed"], "--table-row-overlay": colorVars["--color-overlay-pressed"] }`.
3. In `transformBodyRow` (`web/src/SlotTable.tsx:285-321`) return, beside the
   existing `htmlProps`,
   `xstyle: isActive ? [...props.xstyle, styles.clickableRow, styles.activeRow] : [...props.xstyle, styles.clickableRow]`
  identical to `web/src/ExitTable.tsx:595-597`.

Do not change `tabIndex`, `onClick`, `onKeyDown` or `aria-current`: decision 17
keeps whole-row activation (issue 24 records why the component doc's opposite
advice is closed).

## Behaviour change

No. The same rows stay clickable and keyboard-activatable; the open row gains
the pressed-overlay band and every row gains a pointer cursor.

## Verify

- Open a slot in the Inspector at 1440x900: the open row band must be lighter
  than its neighbours (the sibling's step is 38 → 60), and must stay legible
  when the table is scrolled under the pointer.
- Hover a row that is not open: the hover wash must stay distinguishable from
  the active band, `Table` is rendered with `hasHover`
  (`web/src/SlotTable.tsx:785`).
- Cursor is a pointer over any row.
- `npm run lint`, `npm test`, and `astryx doctor --built .`, the
  `built-astryx-purity` warning from the new `stylex.create` is expected and
  accepted per decision 17.

## Not verified

- No render captured a row's hover state, so "active is distinguishable from
  hover" is asserted from the token ramp, not measured.
- Nothing in the accessibility tree was inspected; `aria-current` on a `<tr>`
  stays as it is (issue 24).
- `table-filter` itself was never rendered, so the template half of the
  reference is a source reading (spec decision 22).
