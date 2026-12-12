# 29: Transport refusals and timeouts that never produce a record are never announced

**What to build:** A screen-reader user hears a refusal or timeout that never produced a command record, once, and never hears a snapshot-backed refusal twice.

**Blocked by:** None (can start immediately)

**Status:** ready-for-agent

Severity: medium
Screen: Slots
Source finding: Slots-F8
Pass: first

## Acceptance criteria

- [ ] With the socket refusing and with a request that times out, the error text shown in `[data-testid="start-error-slot-0"]` is announced exactly once. Proven by reading the live region in a browser run of the refused-start state.
- [ ] A snapshot-backed refusal is still announced once, with no double announcement when a record arrives after a timeout. Proven by the same run.
- [ ] `npm run lint` and `npm test` pass. Proven by `npm run lint` and `npm test`.

## Problem

`web/src/SlotControls.tsx:75-81` announces only when `latest`, a snapshot
`CommandRecord`, changes. A snapshot-backed refusal (`status: "failed"`) is
therefore spoken, but a request that never produced a record never is:
`state.status === "rejected"` with `serverId === null`
(`web/src/SlotControls.tsx:84-89`, rendered at `:101-105`) and
`state.status === "timed-out"` (`web/src/request-model.ts:37-43`) reach the
operator only through a non-live `Banner` and a plain `Text`
(`web/src/SlotControls.tsx:177-184`).

## Reference

- `component Banner --dense` and `Banner/Banner.doc.mjs:21`: "Banner status
  controls color and icon only; it does not create a live region. Announce async
  outcomes from the transition handler with useAnnounce. Pass role='alert' only
  for an urgent message the person must act on now… Do not also announce that
  message with useAnnounce."
- `component useAnnounce --dense` covers "validation errors (WCAG 4.1.3)".

## Fix

In `web/src/SlotControls.tsx`, announce once per settled request that produced
no record:

1. In the `failedWithoutRecord` branch (`web/src/SlotControls.tsx:84-89`) and
   for a request whose state is `"timed-out"`, call
   `announce(requestErrorText(state), "assertive")` once per settled request.
2. Keep the existing `latest` effect (`web/src/SlotControls.tsx:75-81`) for
   snapshot records so nothing is spoken twice.
3. Do not add `role="alert"` to the `Banner`.

## Behaviour change

No visible change; a refusal or timeout that never produced a record is now
spoken to a screen reader.

## Verify

- With the socket refusing (`proxy.mjs ?socket=refuse` state) and with a
  request that times out, a screen reader announces the error text once.
- A snapshot-backed refusal is still announced exactly once, no double
  announcement when a snapshot record arrives after a timeout.
- The per-command `announced` map at `web/src/SlotControls.tsx:57` still dedupes
  snapshot records.
- `npm run lint` and `npm test` pass.

## Not verified

- No accessibility tree was inspected and no axe run; the announcement gap is
  read from the Astryx doc, not measured.
- No render captured a timed-out request; the refusal state was captured only
  for the Start popover (`app-start-refusal-error-1440.png`).
