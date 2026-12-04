# 02: The slot machine, with tests

**What to build:** One slot machine with intent and runtime as independent regions, covering every transition in the spec's table, the runtime deadlines and the reachability guard, proven by pure unit tests that need no browser, worker or network. The glossary and the state map are committed with it. Nothing in production imports it yet.

**Blocked by:** 01

**Status:** ready-for-agent

## Context

Intent is `running` or `stopped` and changes only on the operator's start, stop, add and remove. Runtime is `awaiting-supervisor`, `building`, `holding`, `draining`, `stopping`, `stopped` or `lost`, and changes only on runner events, command acknowledgements and deadlines. One flat enum would make illegal combinations representable; as two regions the invariant is structural.

A slot added to config is `awaiting-supervisor` with no deadline. A slot with a dispatch in flight is `awaiting-supervisor` with a deadline. A draining slot that loses its runner returns to `awaiting-supervisor` because a recycle is expected.

## Acceptance

- [ ] Every legal runtime edge in the spec's transition table is covered by a test.
- [ ] Every illegal event leaves both regions untouched, including a start while holding and a second drain while draining.
- [ ] A runner event can change runtime but never intent.
- [ ] A stopped slot has no deadline that moves it to another runtime state.
- [ ] An added slot is `awaiting-supervisor` with no deadline; a dispatched slot is `awaiting-supervisor` with a deadline.
- [ ] Deadlines advance under mocked timers and land in the documented state: `awaiting-supervisor`, `building` and `draining` reach `lost`; `stopping` reaches `stopped`.
- [ ] A reachability walk proves no path reaches `holding` without a runner report and none reaches `stopped` from a start.
- [ ] `GLOSSARY.md` and `docs/state-map.md` are committed with the model.
- [ ] Nothing in the worker or the cockpit imports the machine yet.

## Notes

The machine library becomes a dependency of the shared package. It must not pull React or a development inspector into the worker bundle. Runtime deadline values live in one table, not scattered constants.
