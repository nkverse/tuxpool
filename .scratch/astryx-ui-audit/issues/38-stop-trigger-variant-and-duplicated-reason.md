# 38: Stop's trigger is `secondary` while its confirmation is destructive, and the reason shows twice

**What to build:** With Stop disabled, a user reads the reason once, and the Stop confirmation still confirms with the destructive action.

**Blocked by:** None (can start immediately)

**Status:** ready-for-agent

Severity: low
Screen: Slots
Source finding: Slots-F13, R10
Pass: first

## Acceptance criteria

- [ ] With Stop disabled, the reason appears once, not as both a tooltip and visible text. Proven by a browser render of the Inspector for a slot that cannot be stopped, where `[data-testid="stop-slot-0"]` is the trigger.
- [ ] `[data-testid="confirm-stop"]` still opens and confirms with the destructive action. Proven by `npm run e2e:browser`.

## Problem

`web/src/SlotControls.tsx:416-427` triggers the Stop confirmation with
`variant="secondary"` and `tooltip={action.reason}` (`:422`), while the
`AlertDialog` confirms with `actionVariant="destructive"`
(`web/src/SlotControls.tsx:442`). The same disabled reason is also rendered as
a visible `Text` directly below the button
(`web/src/SlotControls.tsx:144-148`), so it shows twice.

R10 (`app-slot-inspector-1440.png`) half-confirms this: the reason is visible as
text under the action; no shot shows the tooltip.

## Reference

- `component Button --dense`: `variant: 'primary' | 'secondary' | 'ghost' |
  'destructive'` and `tooltip: string - tooltip on hover`.
- The `AlertDialogDeleteConfirmation` block keeps the destructive variant on
  the confirming action.

## Fix

Two changes; a person must decide the first:

1. Use `variant="destructive"` on the Stop trigger at
   `web/src/SlotControls.tsx:416-427`, or keep `secondary` deliberately, the
   sibling's Rotate trigger stays `secondary`, so consistency cuts both ways.
2. Drop `tooltip={action.reason}` from the trigger, since the reason is already
   visible below it.

## Behaviour change

No. Same actions, same enablement, same confirmation.

## Verify

- With Stop disabled, the reason appears once, not as both a tooltip and text.
- The Stop confirmation still opens and confirms with the destructive action.
- The sibling's Rotate trigger is unchanged.

## Not verified

Decision annotation: the open question that held this ticket at its previous status, recorded in the Fix section where stated and in this section where stated, is resolved by the decision in the Decision section below.

- The tooltip half: no shot shows a tooltip on the Stop trigger.
- Whether Stop should read as destructive at the trigger is a product decision.

## Decision

Decided in the implementation pass (user delegated): Keep the Stop trigger variant secondary because
destructive styling belongs on the confirming action, and delete only the tooltip carrying the
reason. The reason already renders as visible text below the button when disabled, and the
AlertDialog confirmation keeps its destructive action variant.
