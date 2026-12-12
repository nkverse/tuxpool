# 58: The Inspector's only action and the no-match state's only action are both `secondary`

**What to build:** The Inspector's only action and the no-match state's only action read as primary actions.

**Blocked by:** None (can start immediately)

**Status:** ready-for-agent

Severity: low
Screen: Exits
Source finding: exits.md Rendered evidence R3 and R4
Pass: second

## Acceptance criteria

- [ ] With `[data-testid="exit-inspector"]` open on a leasable exit, the Rotate button's fill differs from the secondary fill measured today. Proven by a browser render.
- [ ] `[data-testid="clear-exit-filters"]` in the no-match state reads as the primary action. Proven by a browser render of the no-match state.

## Problem

Two places where the app's sole action is styled as the secondary action:

- **Panel action.** The Inspector's one action is a full-width `variant="secondary"` Rotate button
  (`web/src/ExitTable.tsx:803-817`, variant at `:810`). In `app-exit-inspector-1440.png` it measures
  x=1081-1419, y=394-428, fill (60,60,60), with a supporting caption under it (`:818-820`).
- **Empty-state action.** The no-match state's only action is a `variant="secondary"` "Clear filters"
  (`:1058-1063`, variant at `:1060`), a grey fill at y≈255 in
  `app-exits-filter-no-match-1440.png`.

`table-filter` renders two full-width buttons side by side with the first on the default (primary) variant
(`table-filter/page.tsx:4207-4224`), and two empty-state actions with the first primary ("Clear all") and
the second secondary ("Power search", `:4524-4528`).

## Reference

Spec decision 16 makes `table-filter` the yardstick (issue 43). The app has one action to offer in each
place, and styling the Rotate trigger secondary while the confirmation's action is primary
(`web/src/ExitTable.tsx:1146`) is internally coherent, but no spec, glossary entry or comment cites that
choice, so it stays a deviation from the yardstick.

## Fix

A person decides which of these to promote, and records the choice:

- **(a)** promote the panel's Rotate trigger (`:810`) and/or the empty-state "Clear filters" (`:1060`) to the
  default (primary) variant, matching the template's first action;
- **(b)** keep both secondary and add a comment at each site saying the screen deliberately demotes its
  single action because the destructive step lives in the confirmation dialog
  (`web/src/ExitTable.tsx:1087-1156`).

## Behaviour change

Yes, under (a): one or both buttons change from the secondary fill to the primary fill. No change under
(b).

## Verify

Render the Inspector with a leasable exit and the no-match state at 1440, and compare the button fills with
`app-exit-inspector-1440.png` (currently (60,60,60) at x=1081-1419, y=394-428) and
`app-exits-filter-no-match-1440.png` (grey fill at y≈255).

## Not verified

Decision annotation: the open question that held this ticket at its previous status, recorded in the Fix section where stated and in this section where stated, is resolved by the decision in the Decision section below.

`table-filter` was never rendered, so its two-button rows are source readings (decision 22). The Rotate
trigger's disabled (`isDisabled={!activeAction.enabled}`, `:813`) and loading (`isLoading`, `:812`) states
were never captured, only the enabled default state appears in `app-exit-inspector-1440.png`. The panel at
a compact width (`BottomSheet`) was never captured.

## Decision

Decided in the implementation pass (user delegated): Promote both sole actions to the default
primary variant by removing variant secondary from the Inspector Rotate trigger and the no-match
Clear filters action. With the destructive rotate confirmation this reads as primary trigger then
destructive confirmation, matching the template first-action-primary pattern.
