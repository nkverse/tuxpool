# 04: The pool becomes the authority

**What to build:** The Durable Object drives the slot and command machines behind the existing HTTP and WebSocket surface. A command is validated, a transition is accepted, then the dispatch happens, then the document is persisted, so a refused command changes nothing and a failure never looks like a success. The snapshot carries each slot's runtime state, the existing alarm narrates `lost` slots, and an old stored document still loads. The operator sees no change except illegal transitions disappearing.

**Blocked by:** 03

**Status:** resolved

## Context

Today intent is written before dispatch, so a refused start still records the slot as wanted-running; stop and drain mutate phase directly; and a stopped slot's view expires while its intent survives. The slot actor becomes the only writer of slot state, and runner messages become inputs rather than writes.

The external supervisor keeps its role of re-dispatching when intent is running; the cockpit no longer depends on its cadence.

## Acceptance

- [x] The existing edge checks pass unchanged.
- [x] A refused start leaves intent unchanged.
- [x] A dispatched slot with no runner reaches `lost` when its deadline elapses.
- [x] A stopped slot stays `stopped` past the record-expiry window.
- [x] A second drain is refused rather than accepted.
- [x] Acceptance is the transition: a command that will be refused records no success and changes no intent.
- [x] A delivered command never acknowledged ages to `failed` at the deadline for the runtime state it landed in.
- [x] The snapshot carries runtime state and desired state; desired state keeps its current meaning.
- [x] An old stored document loads, mapping its stored phase to `lost` when intent is running and to `stopped` when intent is stopped, without data loss.
- [x] The cockpit still renders from the existing fields during this wave.
- [x] A legacy phase projection keeps the existing edge checks and browser identifiers green; it is removed in ticket 07.

## Notes

The ordering is validate, transition, dispatch, persist. If the dispatch fails after acceptance the command is failed and the slot's runtime state reflects the attempt; a runner event never rewrites intent.

## Comments

- Branch: `ticket/04-pool-authority`
- Code commit: `8fea8cac` — pool authority, machine additions, subpath export, edge checks
- Files: `packages/protocol/src/machines/slot.ts`, `packages/protocol/src/machines/slot.test.ts`, `packages/protocol/src/machines/index.ts`, `packages/protocol/src/index.ts`, `packages/protocol/package.json`, `src/edge/pool-object.ts`, `src/edge/pool-object.test.ts`, `scripts/edge-check.mts`, `.github/workflows/ci.yml`, `tsconfig.json`, `tsconfig.test.json`, `tsconfig.worker.json`, `web/src/slot-table-model.ts`, `web/src/slot-table-model.test.ts`
- `npm run lint` — pass (typecheck, test typecheck, knip)
- `npm test` — pass, 418/418
- `npm run web:build` — pass (run by the browser scenario)
- `npm run check:issues` — pass (8 tickets)
- `npm run typecheck` — pass
- `npm run web:typecheck` — pass
- `npm run preflight` — pass (Node v22.23.2)
- Local edge check against `wrangler dev --var POOL_DEADLINE_SCALE:0.02` — pass, 55 checks
- `npm run e2e:browser` — pass (cockpit scenario, 19.5s)
- Deviations:
  - Two existing edge-check assertions asserted transitions the new model refuses: a report while intent is `stopped` used to force `phase: holding`, and a second stop on an already-stopped slot used to be delivered. They now assert the stopped runtime/phase and the exact `slot is already stopped` refusal, because the ticket makes a stopped slot stay stopped and makes acceptance the transition. Everything else in the suite is unchanged.
  - `POOL_DEADLINE_SCALE` is also applied to a delivered command's acknowledgement window at delivery time. The command machine has no scale input (ticket A scopes it to the slot machine), but without scaling the stale-command edge check would wait the full 120 s.
  - `web/src/slot-table-model.ts` and its test gained the three new `SlotView` fields in fallback/test fixtures so the new required wire fields typecheck. No rendering or behaviour changed; the cockpit work stays in ticket 07.
