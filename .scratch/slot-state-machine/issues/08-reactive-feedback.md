# 08: Reactive feedback on every action

**What to build:** One request actor per operator action. The button shows progress and disables the moment it is clicked; the row changes only when the server accepts; a refusal keeps the dialog open with the server's reason and leaves the slot exactly as it was; a request that is never answered times out. The browser scenario proves all of it.

**Blocked by:** 07

**Status:** ready-for-agent

## Context

Six booleans, six error strings and two local command arrays across the cockpit all express one shape: `idle → submitting → accepted | rejected | timed-out`. The client may be optimistic about its own request, never about slot state. "Starting…" is the request actor, not a runtime state.

## Acceptance

- [ ] The start trigger shows progress and is disabled before the response arrives.
- [ ] The row changes only after the server accepts, never on click.
- [ ] A refused command leaves the dialog open with the server's reason and does not move the row.
- [ ] A refused command renders in the same banner or field treatment as the rest of the cockpit.
- [ ] A request resolves from the snapshot when its command id appears; a request whose acknowledgement never comes times out instead of staying pending forever.
- [ ] The local issued-command arrays and the six ad-hoc request flags are gone.
- [ ] The request machine's React binding is used in the cockpit; the machine inspector is development-only and absent from the production bundle.
- [ ] The browser scenario asserts progress before the response, the row changing only on acceptance and the refusal path, and finishes with no page or console error.

## Notes

This is the wave the operator feels. If the button still looks dead for a second, the wave is not done, whatever the tests say.
