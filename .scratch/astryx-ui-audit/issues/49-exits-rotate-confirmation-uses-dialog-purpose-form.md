# 49: The rotate confirmation is a `Dialog` with `purpose="form"` where `AlertDialog` is the documented owner

**What to build:** Rotating an exit is confirmed in a dialog that marks the choice as destructive, cannot be dismissed by a backdrop click, and leaves a refused rotate visible after it closes.

**Blocked by:** None (can start immediately)

**Status:** ready-for-agent

Severity: medium
Screen: Exits
Source finding: Exits-F4
Pass: second

## Acceptance criteria

- [ ] Opening the rotate confirmation through `[data-testid="open-exits-rotate"]` and clicking the backdrop does not dismiss it. Proven by a browser run of the rotate confirmation; no testid exists for the dialog itself, so one would need adding.
- [ ] Focus lands on Cancel, and a refused rotate is still visible in `[data-testid="rotate-status"]` after the dialog closes. Proven by the same run.

## Problem

Rotating an exit is irreversible in the app's own words, "The old exit is released and a fresh address is
leased" (`web/src/ExitTable.tsx:1118-1120`), and is confirmed with `<Dialog … purpose="form">`
(`:1087-1156`, `purpose` at `:1098`) and a primary action button (`:1144-1151`).

`purpose="form"` means "disables backdrop click after interaction". It is not the confirmation purpose: a
backdrop click can still dismiss the dialog before the user interacts, and the dialog is not an
`alertdialog`, so nothing marks the choice as destructive.

## Reference

`component AlertDialog --dense` is the documented owner, "AlertDialog confirms destructive/irreversible
action (delete, revoke access, discard changes)", implements the WAI-ARIA APG alert-dialog pattern
(`role="alertdialog"`, `aria-labelledby`, `aria-describedby`, no outside-click dismissal, Escape cancels,
**initial focus on Cancel**), and defaults `actionVariant="destructive"` with `isActionLoading` for the
pending state. The shipped `AlertDialogDeleteConfirmation` block uses it for exactly this.

The app's own doc conflict is real and should be recorded rather than resolved silently:
`component Dialog --dense` also says "Use for delete confirmations", and the shipped `DialogWithSubtitle`
block builds a confirmation with the same `Dialog` + `Layout` + `DialogHeader` + `LayoutContent` +
`LayoutFooter` shape the app uses, but with `purpose="required"` ("Cannot be dismissed by Escape or
backdrop click; the user must explicitly choose an action").

One constraint blocks a straight swap: `AlertDialog` in 0.7.17 takes `title` and `description` strings and
has **no `children`** (`AlertDialog/AlertDialog.tsx:90-158`), so the in-dialog error `Banner`
(`:1121-1128`) cannot move into it.

## Fix

A person picks one of two paths; the choice depends on a question only the user can answer, must a refused
rotate stay visible inside the dialog? The comment at `:538-539` argues it must not be hidden behind a
closed dialog, which favours (b).

- **(a) Switch to `AlertDialog`** and surface the refusal in the `rotate-status` line the header already
  renders (`:1029-1038`), which is where the command's outcome is reported anyway:

  ```tsx
  <AlertDialog
    isOpen
    onOpenChange={…}
    title={`Rotate ${ip}:${port}?`}
    description={…}
    actionLabel="Rotate exit"
    actionVariant="destructive"
    isActionLoading={rotateRequest.isPending}
    onAction={() => void confirmRotate()}
  />
  ```

- **(b) Keep `Dialog`** and change `purpose="form"` to `purpose="required"` at `:1098`, matching the shipped
  block, so the confirmation cannot be dismissed by backdrop click.

## Behaviour change

Yes. Under (a): the dialog becomes `role="alertdialog"`, focus lands on Cancel, the backdrop no longer
dismisses, the action button is destructive-styled, and the error banner moves out of the dialog into the
header line. Under (b): only the backdrop-click dismissal changes.

## Verify

- Render the rotate confirmation (it has never been captured) and confirm a backdrop click no longer
  dismisses it.
- Under (a), confirm focus lands on Cancel and that a refused rotate is still visible after the dialog
  closes, in the `rotate-status` line.
- Under (b), confirm the in-dialog error `Banner` still renders.

## Not verified

Decision annotation: the open question that held this ticket at its previous status, recorded in the Fix section where stated and in this section where stated, is resolved by the decision in the Decision section below.

**The rotate flow has no rendered evidence at all.** `scripts/cockpit-scenario.mts` never opens the Exits
Inspector or the confirmation: it references `exit-row-*` only for text assertions (`:937-950`,
`:1012-1013`, `:1081`), and the testids `exit-inspector`, `inspector-close`, `rotate-<ip>`,
`confirm-rotate` and `rotate-error` appear in no script. The dialog, its error state and its dismissal
behaviour were never seen at any width.

## Decision

Decided in the implementation pass (user delegated): Replace the Dialog form purpose with an
AlertDialog titled with the exit address, describing release of the old exit and bucket spend, with
action label Rotate exit and destructive variant. Closing happens on acceptance and refusal, a
recordless refusal shows in the header rotate-status line, and the in-dialog error Banner is removed
because AlertDialog takes no children.
