# 05: Runner events must come from the owning socket

**What to build:** Reject any runner event whose slot claim does not match the socket that sent it, settle an acknowledgement only when it comes from the socket the command was delivered to, and refuse a second runner connecting to a slot that already holds one. A socket closing for a slot it does not own changes nothing.

**Blocked by:** 04

**Status:** ready-for-agent

## Context

Without these guards the slot actor's authority is a fiction: any runner can rewrite any slot's view by naming it in a report, and a stray close can zero a slot another socket holds. This is only the ownership subset that protects the slot model; pool-wide pruning, exit registration and configuration timestamps belong to the authorization spec.

## Acceptance

- [ ] A report naming a slot other than the socket's own claim is rejected and changes nothing.
- [ ] An acknowledgement from a socket that did not receive the command is rejected.
- [ ] An acknowledgement cannot move a command out of a terminal status.
- [ ] A second runner connecting to a slot that already holds one is refused.
- [ ] A close from a socket that does not own the slot changes nothing.
- [ ] Each of the above is asserted through the local edge checks.

## Notes

Refusal is visible to the caller; a silently dropped event is the failure mode that made the current drift hard to find.
