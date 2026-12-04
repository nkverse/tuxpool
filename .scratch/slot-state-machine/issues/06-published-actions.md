# 06: The pool publishes the actions it would accept

**What to build:** For each slot, the snapshot publishes the actions the server would accept and, for each action it would refuse, the reason. The list and the reasons are derived from the same machine that enforces them, and the snapshot also carries the deadline for the runtime state so the cockpit can say how long a slot has waited.

**Blocked by:** 04

**Status:** ready-for-agent

## Context

The cockpit decides action availability for itself today and already disagrees with the server about a second drain. After this wave the server publishes a decision and the cockpit renders it.

## Acceptance

- [ ] The snapshot carries, per slot, the accepted actions and a reason for every refused action.
- [ ] Accepted actions and reasons come from the machine's transition rules; no second permission table exists.
- [ ] A draining slot refuses a second drain; a connected slot refuses start; a slot with no allowance refuses rotate.
- [ ] The deadline published for a runtime state matches the single deadline table.
- [ ] The local edge checks assert the action list and reasons for connected, draining, stopped and `lost` slots.
- [ ] Desired state and the existing snapshot fields are unchanged.

## Notes

If an action list can be computed anywhere except from the machine's transitions, the drift has simply moved. Keep one source.
