# 95: "Remove" ends 20px short of the row's right edge while "Edit" in the sibling panel is flush with it

**What to build:** The Inventory row's Remove label ends flush with the row's right edge, as Edit does in the Defaults panel.

**Blocked by:** None (can start immediately)

**Status:** wontfix

Severity: low
Screen: Config
Source finding: config.md Rendered evidence D4; related to Config-F7 (issue 84)
Pass: second

## Acceptance criteria

- [ ] At 1440x900 the Remove label's right edge matches the row divider's end, as the Edit row does in the Defaults panel. Proven by a browser render of the Config Destination; the control carries `config-remove-${slot}`, so the criterion can select it.

## Problem

In `app-config-1440.png` the Remove label's right edge is at x1403 while the row's divider ends at x1423, 20px short. In
the sibling panel, `app-config-defaults-1440.png`, the Edit label's right edge is at x1423, flush with the divider, and in
`settings-sidebar-1440.png` the template's row action is flush as well (x1303 = divider end x1303).

The cause is the control type: the ghost `Button` at `web/src/ConfigEditor.tsx:318-330` carries its own padding, where the
template's row action is a bare `Link` (`settings-sidebar/page.tsx:135`). This is the measurable half of Config-F7's "two
controls for the same row-level job"; the control-type question itself is closed as `wontfix` in issue 84, because the
template ships `Link`.

## Reference

- `settings-sidebar/page.tsx:135`, `:184-191`, the template's row actions are bare links with no control padding.
- `component Button` carries its own padding by design; `Link` does not.

## Fix

Pending the answer below.

- **(a) accept** the 20px as the ghost `Button`'s own padding and close this issue;
- **(b) convert Remove to a `Link`** matching the template's row action, which makes both row actions flush and one
  control type, but `Link` cannot express `isDisabled={removeRequest.isPending}` or `isLoading={isRemoving}`
  (`web/src/ConfigEditor.tsx:323-324`), so the pending and disabled affordance would have to move to the row or the dialog;
- **(c) keep the `Button`** and find a props-only way to take the trailing padding off the row action.

## Behaviour change

Yes for (b) and (c); none for (a).

## Verify

- Re-render at 1440×900 and compare the Remove label's right edge with the row's divider end, against the Edit row in the
  Defaults panel.

## Not verified

Decision annotation: the open question that held this ticket at its previous status, recorded in the Fix section where stated and in this section where stated, is resolved by the decision in the Decision section below.

- **Blocking question:** is the 20px a defect or the `Button`'s intended padding?
- The pending state ("Removing…") was never rendered, and no interaction test was run.
- Only 1440 was captured for the Inventory rows.

## Decision

Decided in the implementation pass (user delegated): No change will be made: accept the ghost Button
padding on Remove as intended. Converting Remove to a Link would lose disabled and loading states
for the pending Removing label and would misclassify a destructive-dialog action as navigation,
while Edit is flush because a bare Link carries no padding and the two controls do different jobs.
