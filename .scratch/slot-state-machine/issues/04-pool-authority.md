# 04: The pool becomes the authority

**What to build:** The Durable Object drives the slot and command machines behind the existing HTTP and WebSocket surface. A command is validated, a transition is accepted, then the dispatch happens, then the document is persisted, so a refused command changes nothing and a failure never looks like a success. The snapshot carries each slot's runtime state, the existing alarm narrates `lost` slots, and an old stored document still loads. The operator sees no change except illegal transitions disappearing.

**Blocked by:** 03

**Status:** ready-for-agent

## Context

Today intent is written before dispatch, so a refused start still records the slot as wanted-running; stop and drain mutate phase directly; and a stopped slot's view expires while its intent survives. The slot actor becomes the only writer of slot state, and runner messages become inputs rather than writes.

The external supervisor keeps its role of re-dispatching when intent is running; the cockpit no longer depends on its cadence.

## Acceptance

- [ ] The existing edge checks pass unchanged.
- [ ] A refused start leaves intent unchanged.
- [ ] A dispatched slot with no runner reaches `lost` when its deadline elapses.
- [ ] A stopped slot stays `stopped` past the record-expiry window.
- [ ] A second drain is refused rather than accepted.
- [ ] Acceptance is the transition: a command that will be refused records no success and changes no intent.
- [ ] A delivered command never acknowledged ages to `failed` at the deadline for the runtime state it landed in.
- [ ] The snapshot carries runtime state and desired state; desired state keeps its current meaning.
- [ ] An old stored document loads, mapping its stored phase to `lost` when intent is running and to `stopped` when intent is stopped, without data loss.
- [ ] The cockpit still renders from the existing fields during this wave.
- [ ] A legacy phase projection keeps the existing edge checks and browser identifiers green; it is removed in ticket 07.

## Notes

The ordering is validate, transition, dispatch, persist. If the dispatch fails after acceptance the command is failed and the slot's runtime state reflects the attempt; a runner event never rewrites intent.
