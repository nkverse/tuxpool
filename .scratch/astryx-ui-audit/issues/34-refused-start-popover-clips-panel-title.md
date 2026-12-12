# 34: The refused Start popover clips the Inspector's panel title

**What to build:** When a start is refused, the refusal stays readable without the popover covering or clipping the Inspector's panel title and its Actions heading.

**Blocked by:** None (can start immediately)

**Status:** ready-for-agent

Severity: medium
Screen: Slots
Source finding: R17
Pass: first

## Acceptance criteria

- [ ] With a refused start (`[data-testid="start-country-slot-0"]` set to `USA`, then `[data-testid="confirm-start"]`), the popover does not cover or clip `slot-1` or the "Actions" heading in `[data-testid="slot-detail"]`. Proven by a browser render of the refusal state.
- [ ] The server's exact reason is still readable next to the values that caused it, in `[data-testid="start-error-slot-0"]`. Proven by the same render.

## Problem

When a start is refused, the error `Banner` inside the popover grows the popover
and it repositions upward: in `app-start-refusal-error-1440.png` its top edge
(y≈232) cuts through the Inspector's panel title, `slot-1` is clipped
mid-glyph, and it covers the "Actions" heading. The same popover at the same
position sits clear of both in `app-start-popover-1440.png`, so the defect
appears only with the error banner present.

The popover's 320px width and its ~25px overhang of the table are normal popover
behaviour and not part of this issue.

## Reference

- The popover is `Popover width={320} padding={3} placement="below" alignment="start"`
  with the error `Banner` as its last content block
  (`web/src/SlotControls.tsx:234-346`, banner at `:307-314`).
- The panel title it covers is the `Heading level={2}` at
  `web/src/SlotTable.tsx:503`, with the "Actions" `Heading level={3}` at
  `web/src/SlotTable.tsx:521`.
- The template has no comparable popover, so there is no template reference;
  this is an app-owned layout defect.

## Fix

Not yet specified, a maintainer must choose. Candidates, none verified:

1. Let the popover flip rather than grow upward past the panel header
   (placement/collision behaviour of `Popover` in 0.7.17, check
   `component Popover --dense` before assuming a prop exists).
2. Render the refusal outside the popover, in the Inspector, so the popover's
   height does not change.
3. Give the popover a max height with internal scroll so it cannot reach the
   panel title.

Do not invent a `Popover` prop that 0.7.17 does not provide.

## Behaviour change

Depends on the chosen fix. Option 2 moves the server's refusal text out of the
popover, which is a visible change; the popover currently stays open on refusal
by design (`web/src/SlotControls.tsx:228-231`).

## Verify

- With a refused start (`app-start-refusal-error-1440.png` state: country
  `USA` → `confirm-start`), the popover does not cover or clip `slot-1` or the
  "Actions" heading.
- The server's exact reason is still readable next to the values that caused it.

## Not verified

Decision annotation: the open question that held this ticket at its previous status, recorded in the Fix section where stated and in this section where stated, is resolved by the decision in the Decision section below.

- Only the 1440x900 state was captured; the refusal at 390x844 was not.
- The `Popover` component's collision behaviour in 0.7.17 was not read for this
  issue, so no fix is proposed as ready.
- The related observation in the same shots, the popover surface rendering
  translucent while a start is in flight (`app-start-busy-1440.png`), is
  **not** part of this issue: the re-capture landed and closed it as a capture
  artefact, recorded in ticket 42.

## Decision

Decided in the implementation pass (user delegated): Stop the popover growing on refusal: on compact
surfaces keep the error Banner inside the sheet, and everywhere else move the Banner out to a
sibling under StartControl in the Inspector using the same start-error pattern as Stop and Drain.
This keeps popover height identical to the clean open state, and update the related comment
accordingly.
