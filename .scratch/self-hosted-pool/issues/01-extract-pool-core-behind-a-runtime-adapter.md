# 01: Extract Pool core behind a runtime adapter

**What to build:** The Pool state machine, HTTP fetch handling, alarm pass and WebSocket message handling run against a small runtime adapter instead of Cloudflare runtime types. The adapter covers pool-document `get` and `put`, alarm read and write, the single-writer critical section that replaces `blockConcurrencyWhile`, WebSocket accept, get and attachment access, and the request handler surface. The state document shape, version 2, load migrations, prune rules, spawning rules, Lease logic, command lifecycle and snapshot schema 10 stay identical. Existing fake-context Pool state machine tests keep passing unchanged.

**Blocked by:** None (can start immediately)

**Status:** resolved

## Acceptance criteria

- [x] The Pool core runs its existing state machine, fetch handling, alarm pass and WebSocket handling through the runtime adapter and imports no Cloudflare runtime types.
- [x] Existing fake-context Pool unit tests for storage, alarms, fake sockets, Slots, Leases, Commands and auto-spawn pass unchanged.
- [x] `npm test` and `npm run lint` pass.

## Comments

- 2026-12-25: Resolved on branch `self-hosted-pool/01-pool-core` at commit `ce2e648380ec01218abe10c1f337bff0df46ab09`.
- The runtime-agnostic Pool core lives in `src/pool/core.ts` with the adapter contract in `src/pool/runtime.ts`; `src/edge/pool-object.ts` is the Cloudflare Durable Object adapter that keeps the `PoolObject(fake.ctx, env, leaseMaxMs)` constructor and `WebSocketPair` compatibility.
- `npm test`: pass (1359 tests, 0 fail), including the unchanged `src/edge/pool-object.test.ts` suite (207 pass) and the new adapter boundary test `src/pool/core.test.ts` (2 pass).
- `npm run lint`: pass (typecheck, worker typecheck, web typecheck, test typecheck, knip, canonical check).
- `npm run check:issues`: pass.
