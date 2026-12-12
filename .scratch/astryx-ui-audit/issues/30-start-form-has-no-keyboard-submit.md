# 30: The Start form has no keyboard submit path and no adaptive presentation

**What to build:** A user can start a slot from the keyboard by pressing Enter in any Start field, and on a phone the Start form opens as a bottom sheet.

**Blocked by:** None (can start immediately)

**Status:** ready-for-agent

Severity: medium
Screen: Slots
Source finding: Slots-F9, R14
Pass: first

## Acceptance criteria

- [ ] With the Start form open, Enter in each of the five fields submits the start request exactly once. Proven by a browser run that opens `[data-testid="start-slot-0"]` and presses Enter in `[data-testid="start-country-slot-0"]` and its sibling fields.
- [ ] At 390x844 on a coarse pointer the Start form opens as a bottom sheet; at 1440x900 it stays a popover. Proven by renders at both widths.
- [ ] A refused start still keeps the form open with the server's words in `[data-testid="start-error-slot-0"]`. Proven by `npm run e2e:browser`.

## Problem

`web/src/SlotControls.tsx:233-346` puts a five-field form in a `Popover`
(`width={320}` at `:236`, `placement="below"`, `alignment="start"`) with no
`form` and no `onEnter` on any field. The only submit is the `Button onClick`
at `web/src/SlotControls.tsx:325-332`, so Enter in the Country field does
nothing.

On a phone the same five-field form renders in a 320px popover even though the
screen already knows it is on a compact surface
(`web/src/SlotTable.tsx:204`). The Start form at 390 was not captured, so this
half is source-only (R14).

## Reference

- `component Popover --dense`: "Use it for secondary actions, inline
  confirmations, or supplementary information that does not warrant a full
  dialog", and `presentation: 'popover' | 'bottom-sheet' | 'adaptive'`, where
  `'adaptive'` is "BottomSheet on a coarse pointer on a compact screen, popover
  elsewhere".
- `component TextInput --dense` and `component NumberInput --dense` both expose
  `onEnter`.
- The rubric keeps "a `form` that provides native submission" as a legitimate
  native element.

## Fix

Two changes; a person must confirm both before implementation:

1. Keyboard submit: add `onEnter={() => void submit()}` to the Country
   `TextInput` (`web/src/SlotControls.tsx:250-257`) and the four `NumberInput`s
   (`:259-269`, `:270-280`, `:283-294`, `:295-305`), **or** wrap the popover
   content in a native `<form onSubmit>` with `<Button type="submit">`.
   Enter-to-submit against `isRequired` fields with no client-side validation
   needs a decision.
2. Presentation: pass `presentation="adaptive"` (or
   `presentation={isCompactSurface ? "bottom-sheet" : "popover"}`) to the
   `Popover` at `web/src/SlotControls.tsx:234`.

## Behaviour change

Yes, Enter in any field submits the start request, and on a coarse-pointer
phone the Start form opens as a bottom sheet instead of a popover.

## Verify

- With the popover open, Enter in each of the five fields submits the start
  request exactly once.
- At 390x844 on a coarse pointer the Start form opens as a bottom sheet; at
  1440x900 it stays a popover.
- The refused state still keeps the popover open with the server's words
  (`app-start-refusal-error-1440.png`).

## Not verified

Decision annotation: the open question that held this ticket at its previous status, recorded in the Fix section where stated and in this section where stated, is resolved by the decision in the Decision section below.

- The Start form at 390x844 was never captured, so the adaptive-presentation
  claim is unverified in either direction.
- Whether the sheet presentation is wanted on a phone is a product decision, not
  a doc requirement.

## Decision

Decided in the implementation pass (user delegated): Add onEnter submit to all five Start fields,
which fires exactly once because submit already guards pending state, and set the Popover
presentation to adaptive for a bottom sheet on compact coarse-pointer screens. Leave refused-start
behaviour unchanged with the form staying open showing the reason.
