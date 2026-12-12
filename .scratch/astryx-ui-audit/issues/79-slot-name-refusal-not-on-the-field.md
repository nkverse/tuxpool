# 79: The slot-name refusal lands on a full-width banner below the add row while the `TextInput` that caused it shows no error state

**What to build:** A refused slot name is reported on the field that caused it, and the list header no longer moves down.

**Blocked by:** 78

**Status:** ready-for-agent

Severity: medium
Screen: Config
Source finding: Config-F13; config.md Rendered evidence D9
Pass: second

## Acceptance criteria

- [ ] A client-side refusal marks `[data-testid="config-slot-input"]` with an error state and the message sits with the field, and "Current slots" stays at y=206. Proven by a browser render of the refusal at 1440x900.
- [ ] A server refusal still shows the banner and also marks the field. Proven by the same run.

## Problem

The add-slot `TextInput` (`web/src/ConfigEditor.tsx:266-274`) carries a `description` and a `placeholder` but no `status`.
A refusal from `addSlot` goes to `validationError` (`web/src/ConfigEditor.tsx:190-196`) and is rendered as a `Banner` above
the list (`web/src/ConfigEditor.tsx:283-287`). The rule the operator has to satisfy lives only in the refusal string,
`slot-[a-z0-9-]{1,24}` (`web/src/config-editor-model.ts:18`); the description says "Lowercase, for example slot-10", which
is an example, not the rule.

The render makes the cost visible, and this is the most visible problem on the screen. In `app-config-error-1440.png` the
refusal is a full-width red card at y196–239, x536–1423, 17px below the add row (input and button at y148–179), and it
pushes "Current slots" down by 60px (y206 → y266). The field that caused it is pixel-identical to the non-error shot
`app-config-1440.png`: same border greys, maximum luminance 82 in both, and the value "Slot-10" stays plain. Nothing tells
the operator which control is wrong.

## Reference

- `component TextInput --props`, `status: {type: 'error' | 'warning' | 'success', message?: string}`: "applies a colored
  border and status icon… Error type also sets aria-invalid"; `statusVariant`: `'attached' | 'detached' | 'tooltip'`.
- `component Banner --dense`, Banner is a persistent message, not a field state; it names no control.
- The template ships no error state, so P3 is an execution comparison, not a template deviation.
- The pattern is the server's: `web/src/config-editor-model.ts:17-18`, mirrored from `src/pool/config.ts`.

## Fix

Put the refusal on the field that caused it.

1. Keep a `slotError` state for the client-side refusal from `addSlot` (`web/src/config-editor-model.ts:75-89`) and pass
   `status={slotError === null ? undefined : { type: "error", message: slotError }}` on the `TextInput` at
   `web/src/ConfigEditor.tsx:266`.
2. Name the rule in the description: `description="Lowercase, for example slot-10. Must match slot-[a-z0-9-]{1,24}."`
   (pattern from `web/src/config-editor-model.ts:18`).
3. Leave the `Banner` for the server's reply only, `requestErrorText(addRequest.state) ??
   requestErrorText(removeRequest.state)` (`web/src/ConfigEditor.tsx:283-287`), so an ordinary typo no longer displaces
   "Current slots" by 60px.
4. When the server refuses the add, mark the field too with `status={{ type: "error" }}` and no message: the border, the
   status icon and `aria-invalid` land on the field while the banner keeps the sentence, so the text is not doubled.
5. Scope the state per issue 78 so the Inventory refusal cannot leak into Defaults.

## Behaviour change

Yes. Before: a refused slot name appears only as a full-width banner below the add row, the field looks unchanged, and the
list header moves down 60px. After: the field shows the error state and the message; the banner appears only for a server
refusal.

## Verify

- Re-render the refusal at 1440×900 and confirm the input's border and status icon differ from `app-config-1440.png`, the
  message sits with the field, and "Current slots" stays at y≈206 for a client-side refusal.
- Confirm a server refusal still shows the banner and now also marks the field.

## Not verified

- Only the 1440 refusal was captured; the 390 refusal and the Defaults refusal were never rendered.
- The `statusVariant` placement of the field message was not measured.
- No accessibility-tree or screen-reader pass; the `aria-invalid` claim is read from `component TextInput --props`.
