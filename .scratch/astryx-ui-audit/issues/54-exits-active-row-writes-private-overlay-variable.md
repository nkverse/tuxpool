# 54: The active-row tint writes a private CSS variable that nothing in this table reads

**What to build:** The open Exits row keeps its pressed-overlay tint through the supported property only, and the screen looks the same.

**Blocked by:** None (can start immediately)

**Status:** ready-for-agent

Severity: low
Screen: Exits
Source finding: Exits-F6; exits.md Rendered evidence R2
Pass: second

## Acceptance criteria

- [ ] With `[data-testid="exit-inspector"]` open, the open row still measures (60,60,60) on a (38,38,38) base. Proven by a browser render of Exits.
- [ ] `astryx doctor --built .` still reports the accepted `stylex.create` finding and nothing new. Proven by `astryx doctor --built .`.

## Problem

`activeRow` writes two things (`web/src/ExitTable.tsx:189-192`): the supported
`backgroundColor` at `:190` and the CSS variable `--table-row-overlay` at `:191`.

`--table-row-overlay` is documented `private: true`, "The row's current fill (its stripe, hover or
selection wash), which a pinned column's cells replay over their opaque base"
(`web/node_modules/@astryxdesign/core/src/Table/Table.doc.mjs:150-158`). Its only reader is the sticky
columns plugin (`Table/plugins/stickyColumns/useTableStickyColumns.tsx:268-276`,
`backgroundColor: 'var(--table-row-overlay, transparent)'`) and its only other writer is the selection
plugin (`plugins/selection/useTableSelection.tsx:358`). This table registers `sort`, `rowTestId` and
`rowActivation` only (`web/src/ExitTable.tsx:604-611`), no sticky columns, so the write has no reader.

R2 settles the visible half. The open row in `app-exits-1440.png` measures (60,60,60) on a (38,38,38) base,
which is exactly `--color-overlay-pressed` composited over that base (38 + 217 × 0.102 = 60), the token
`table-filter` uses (`table-filter/page.tsx:1763-1764`). The `backgroundColor` at `:190` is what paints the
row; nothing a screenshot can see needs `:191`.

The rule is copied from `table-filter`, which **does** register a sticky plugin (`:2776-2781`) and says so in
its comment: "Publishing the overlay is how the sticky plugin picks it up" (`:1766-1768`).

## Reference

Spec decision 17 keeps the template's `stylex.create` in this file and accepts the `built-astryx-purity`
warning from `astryx doctor --built .` ("`src/ExitTable.tsx:178` a `stylex.create` declaration: use a
component prop or token first"), which does not appear in either CI gate.

So this issue is **an optional cleanup, not a warning to clear**: deleting `:191` does not remove the
`doctor --built` finding, and deleting the `activeRow` block as a whole (`:189-192`) would remove the
open-row highlight entirely, the highlight is `backgroundColor` at `:190`, and decision 17 requires the
template's active highlight to stay.

No supported row-tint API exists in 0.7.17: `useTableRowStatus` is a per-row status **column**,
`useTableSelection`'s wash is an inline style the doc calls "not overridable from userland"
(`hasRowHighlight: false` exists only to turn it off), and `Table` has no row-level prop.

## Fix

Optional. If the maintainer wants the dead write gone, delete **only**
`web/src/ExitTable.tsx:191` and keep `activeRow.backgroundColor` (`:190`) and `clickableRow` (`:184-186`),
both of which decision 17 requires.

## Behaviour change

No.

## Verify

- Re-render with the Inspector open and confirm the open row still measures (60,60,60) on a (38,38,38) base.
- `astryx doctor --built .` will still report the `stylex.create` finding at `:178`; that is accepted under
  decision 17 and is not a regression.

## Not verified

Decision annotation: the open question that held this ticket at its previous status, recorded in the Fix section where stated and in this section where stated, is resolved by the decision in the Decision section below.

The variable is dead only in this configuration: if a sticky-columns plugin is ever registered here it
becomes load-bearing again, exactly as `table-filter`'s comment says. No hover shot exists, so the open-row
tint has not been distinguished from the hover wash, the measured value is `--color-overlay-pressed`, not
`--color-overlay-hover` (which would composite to (49,49,49) on the same base). `table-filter` was never
rendered (decision 22).

## Decision

Decided in the implementation pass (user delegated): Delete only the table-row-overlay variable
write in activeRow, keeping the pressed-overlay background colour and clickableRow as required by
decision 17. There is no visual change and the accepted stylex purity warning remains.
