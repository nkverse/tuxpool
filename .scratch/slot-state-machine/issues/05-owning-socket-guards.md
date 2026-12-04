# 05: Runner events must come from the owning socket

**What to build:** Reject any runner event whose slot claim does not match the socket that sent it, settle an acknowledgement only when it comes from the socket the command was delivered to, and refuse a second runner connecting to a slot that already holds one. A socket closing for a slot it does not own changes nothing.

**Blocked by:** 04

**Status:** resolved

## Context

Without these guards the slot actor's authority is a fiction: any runner can rewrite any slot's view by naming it in a report, and a stray close can zero a slot another socket holds. This is only the ownership subset that protects the slot model; pool-wide pruning, exit registration and configuration timestamps belong to the authorization spec.

## Acceptance

- [x] A report naming a slot other than the socket's own claim is rejected and changes nothing.
- [x] An acknowledgement from a socket that did not receive the command is rejected.
- [x] An acknowledgement cannot move a command out of a terminal status.
- [x] A second runner connecting to a slot that already holds one is refused.
- [x] A close from a socket that does not own the slot changes nothing.
- [x] Each of the above is asserted through the local edge checks.

## Notes

Refusal is visible to the caller; a silently dropped event is the failure mode that made the current drift hard to find.

## Comments

- Branch: `ticket/05-owning-socket-guards`
- Commit: `211f2ba2` (feat(edge): guard runner events by owning socket), merged with `feat/slot-state-machine` before resolving.
- Files: `src/edge/pool-object.ts`, `src/edge/pool-object.test.ts`, `scripts/edge-check.mts`.
- `npm run lint` — pass (typecheck, test typecheck, knip).
- `npm test` — pass, 422 tests, 0 failures.
- `npm run web:build` — pass.
- `npm run check:issues` — pass, 8 tickets.
- Local edge check (`wrangler dev` on 127.0.0.1:39985, `--persist-to .wrangler/state-edge-05`, `--var POOL_DEADLINE_SCALE:0.02`) — 58 checks passed, including the four new ownership checks.
- `npm run e2e:browser` — cockpit scenario passed (local, 19.1 s).
- Deviation: the loopback second-runner check asserts that opening the WebSocket rejects, because the browser WebSocket API does not expose the HTTP status. The 409 plus `slot already has a runner` is asserted directly through `PoolObject.fetch` in `src/edge/pool-object.test.ts`.
- Note: the loopback intent block already depends on a pristine document (a second run against the same persist dir refuses an already-stopped slot). The recorded result used a fresh persist dir, as CI does.
