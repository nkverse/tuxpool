# 48: Row activation is a hand-wired `<tr>` plugin, which `component Table` rules out as the only way to open a row

**What to build:** Nothing is built here: whole-row activation stays on Exits, per spec decision 17, and the `Table` doc's opposite advice is recorded as closed.

**Blocked by:** None (can start immediately)

**Status:** wontfix

Severity: high
Screen: Exits
Source finding: Exits-F2
Pass: second

## Acceptance criteria

- [ ] No change is made to row activation on Exits. Proven by the ticket's `Status: wontfix` and spec decision 17.
- [ ] A row still opens the Inspector from the keyboard: focusing `[data-testid="exit-row-198.51.100.10:31001"]` and pressing Enter opens `[data-testid="exit-inspector"]`. Proven by `npm run e2e:browser`.

## Problem

The Inspector opens from a click handler on the `<tr>` itself (`web/src/ExitTable.tsx:563-602`): the plugin
adds `tabIndex: 0`, an `onClick` and an Enter/Space `onKeyDown` to the row, plus `styles.clickableRow`
(`:184-186`) and `styles.activeRow` (`:189-192`) through `xstyle`.

`component Table --detail full` says the opposite in Best Practices: "To open a row (go to a detail page,
open a side panel), put a Link or a Button in the row's main cell with renderCell. Table has no row-click
prop. A click handler on the `<tr>` cannot be reached with the keyboard or a screen reader, so do not use it
as the only way to open a row." The doc's own example is this screen's job: "Open a row in a side panel",
`renderCell: user => <Button label={user.name} variant="ghost" onClick={() => setOpenId(user.id)} />`.

The plugin is nevertheless verbatim `table-filter` (`:2735-2775`) and `table-inbox` (`:1142-1188`) practice,
so the templates and the component doc disagree. The keyboard is not locked out, the plugin does add
`tabIndex: 0` and an Enter/Space handler, but the focused element is a `<tr>` with no role and no
accessible name, so a screen reader announces row cells rather than a control.

## Reference

Spec decision 17 settles it: "**Row activation follows the template**: whole-row activation stays. Slots
must regain the template's `xstyle`, pointer cursor on every row, active highlight on the selected row. The
`Table` component docs say the opposite; the template wins. The `stylex.create` this needs stays, so the
`built-astryx-purity` warning in `doctor --built .` is accepted and documented."

Spec decision 13 allows interaction changes where Astryx's documented pattern requires it, but decision 17
is the later, specific ruling for this exact pattern, and it keeps the template's behaviour.

## Fix

None. Closed by decision 17: whole-row activation stays, with `styles.clickableRow` (`:184-186`) and
`styles.activeRow` (`:189-192`) intact. The source audit's alternative, render the address cell as a
`Button` opener and delete the plugin, is explicitly not taken, so do not add a second, redundant opener
inside the row either: the row itself remains the single way in.

## Behaviour change

No.

## Verify

Nothing to verify, no change is made. The current behaviour is the intended one: the whole row is a pointer
target, `tabIndex: 0` sits on the `<tr>`, Enter/Space on the focused row opens the Inspector, and the open
row is tinted with `--color-overlay-pressed` (R2 measures (60,60,60) on a (38,38,38) base in
`app-exits-1440.png`).

## Not verified

The keyboard path was never exercised in the render pass, no shot has a focused row, and the scenario
clicks no exit row (`scripts/cockpit-scenario.mts` references `exit-row-` only for text assertions at
`:937-950`, `:1012-1013`, `:1081`). No screen-reader or accessibility-tree pass was run, so the `<tr>`'s
announcement is unconfirmed. The hover wash was never captured, so `--color-overlay-hover` has not been
distinguished from the measured open-row `--color-overlay-pressed`.
