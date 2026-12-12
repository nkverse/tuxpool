# 42: The Start popover renders translucent while a start is in flight

**What to build:** Nothing is built: the translucent Start popover in `app-start-busy-1440.png` is a capture artefact, not a rendering defect, so the observation is closed.

**Blocked by:** None (can start immediately)

**Status:** wontfix

Severity: low
Screen: Slots
Source finding: slots.md Rendered evidence R17 (busy half)
Pass: first

## Acceptance criteria

- [ ] No change is made to the Start popover for this observation. Proven by the ticket's `Status: wontfix` and by the re-capture it records.
- [ ] A settled capture of the Start popover is opaque: with `[data-testid="start-slot-0"]` open and no start in flight, the panel's actions and rows are not legible through the popover. Proven by a browser render taken after the popover's entry animation has settled; no testid exists for the popover surface, so one would need adding.

## Problem

In `app-start-busy-1440.png` the popover surface is translucent: the panel's Start / Stop / Drain buttons, "Rotate an exit…", "Sending Start…" and the Runtime / Waited / Desired rows are legible through the form fields (`findings/slots.md`, R17, busy half). The same popover at the same position is fully opaque in `app-start-popover-1440.png` and `app-start-refusal-error-1440.png`.

## Reference

- The popover is `Popover width={320} padding={3} placement="below" alignment="start"` (`web/src/SlotControls.tsx:234-346`), and it sets no opacity.
- `findings/slots.md` R17 recorded the observation as unresolved and asked for a re-capture, because a mid-transition frame could not be ruled out from the captures alone.

## Fix

None. The re-capture settles it: the popover runs an entry animation of about 165ms, three captures taken inside that window are translucent, and every capture taken after it settles is opaque.

## Behaviour change

None.

## Verify

A settled capture of the Start popover is opaque: with the popover open and no start in flight, the panel's actions and rows are not legible through the form fields.

## Not verified

- The entry animation's duration is measured from the captures, not read from the component source.
- No accessibility tree or screen-reader pass was run for this observation.

## Reason for wontfix

The re-capture `findings/slots.md` R17 asked for has landed and settles it: the popover runs an entry animation of about 165ms, three captures taken inside that window are translucent, and every capture taken after it settles is opaque. `web/src/SlotControls.tsx:233-346` sets no opacity, so nothing in this screen's code produces it.
