# 90: `renderRemoveDialog` is declared after both `return` statements

**What to build:** The remove-slot dialog is declared where a reader can see that it is mounted alongside both layouts.

**Blocked by:** None (can start immediately)

**Status:** ready-for-agent

Severity: low
Screen: Config
Source finding: Config-F15
Pass: second

## Acceptance criteria

- [ ] The narrow and the wide Config layouts both still render the dialog: removing a slot confirms through `[data-testid="confirm-remove-slot"]` at 390x844 and at 1440x900. Proven by browser renders at both widths.
- [ ] `npm run lint` passes. Proven by `npm run lint`.

## Problem

`ConfigEditor` returns from the narrow branch at `web/src/ConfigEditor.tsx:408-422` and from the wide branch at
`:424-472`, and only then declares `renderRemoveDialog` (`:474-496`), which both branches call (`:419`, `:470`). It works
through function hoisting, but a reader scanning the returns cannot see that a dialog is mounted alongside them.

## Reference

- `.scratch/astryx-ui-audit/rubric.md`, Code health, "no dead code or wrapper hides a finding".

## Fix

Hoist `renderRemoveDialog` above the `if (isNarrow && mobileView === "nav")` return at
`web/src/ConfigEditor.tsx:408`, keeping the body unchanged.

## Behaviour change

None.

## Verify

- Type-check passes and both branches still render the dialog: the narrow nav view and the wide view.

## Not verified

- The remove dialog was never rendered in the render pass (no shot).
- `npm run lint` and `npm test` were not run.
