# 02: The slot machine, with tests

**What to build:** One slot machine with intent and runtime as independent regions, covering every transition in the spec's table, the runtime deadlines and the reachability guard, proven by pure unit tests that need no browser, worker or network. The glossary and the state map are committed with it. Nothing in production imports it yet.

**Blocked by:** 01

**Status:** resolved

## Context

Intent is `running` or `stopped` and changes only on the operator's start, stop, add and remove. Runtime is `awaiting-supervisor`, `building`, `holding`, `draining`, `stopping`, `stopped` or `lost`, and changes only on runner events, command acknowledgements and deadlines. One flat enum would make illegal combinations representable; as two regions the invariant is structural.

A slot added to config is `awaiting-supervisor` with no deadline. A slot with a dispatch in flight is `awaiting-supervisor` with a deadline. A draining slot that loses its runner returns to `awaiting-supervisor` because a recycle is expected.

## Acceptance

- [x] Every legal runtime edge in the spec's transition table is covered by a test.
- [x] Every illegal event leaves both regions untouched, including a start while holding and a second drain while draining.
- [x] A runner event can change runtime but never intent.
- [x] A stopped slot has no deadline that moves it to another runtime state.
- [x] An added slot is `awaiting-supervisor` with no deadline; a dispatched slot is `awaiting-supervisor` with a deadline.
- [x] Deadlines advance under mocked timers and land in the documented state: `awaiting-supervisor`, `building` and `draining` reach `lost`; `stopping` reaches `stopped`.
- [x] A reachability walk proves no path reaches `holding` without a runner report and none reaches `stopped` from a start.
- [x] `GLOSSARY.md` and `docs/state-map.md` are committed with the model.
- [x] Nothing in the worker or the cockpit imports the machine yet.

## Notes

The machine library becomes a dependency of the shared package. It must not pull React or a development inspector into the worker bundle. Runtime deadline values live in one table, not scattered constants.

## Comments

- Branch: `ticket/02-slot-machine`
- Code commit: `f3544a8e` — adds the `lost` + `RUNNER_CONNECTED` → `building` edge on top of `eecb298d` (machine and deadline table)
- Files: `packages/protocol/src/deadlines.ts`, `packages/protocol/src/machines/slot.ts`, `packages/protocol/src/machines/slot.test.ts`, `tsconfig.worker.json`
- `node --import tsx --test 'packages/protocol/src/**/*.test.ts'` — pass, 82/82
- `npm test` — pass, 379/379
- `npm run lint` — pass
- `npm run check:issues` — pass (8 tickets)
- `tsconfig.worker.json` excludes `packages/**/*.test.ts` so worker type-checking does not need `node:test` types; production files still compile there.
- `GLOSSARY.md` and `docs/state-map.md` needed no correction: the added slot (no deadline), dispatched slot (waiting with a deadline), start-now retry and removal-while-attached behaviour all match the committed wording.
