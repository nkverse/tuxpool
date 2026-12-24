# 01: Extract Pool core behind a runtime adapter

**What to build:** The Pool state machine, HTTP fetch handling, alarm pass and WebSocket message handling run against a small runtime adapter instead of Cloudflare runtime types. The adapter covers pool-document `get` and `put`, alarm read and write, the single-writer critical section that replaces `blockConcurrencyWhile`, WebSocket accept, get and attachment access, and the request handler surface. The state document shape, version 2, load migrations, prune rules, spawning rules, Lease logic, command lifecycle and snapshot schema 10 stay identical. Existing fake-context Pool state machine tests keep passing unchanged.

**Blocked by:** None (can start immediately)

**Status:** ready-for-agent

## Acceptance criteria

- [ ] The Pool core runs its existing state machine, fetch handling, alarm pass and WebSocket handling through the runtime adapter and imports no Cloudflare runtime types.
- [ ] Existing fake-context Pool unit tests for storage, alarms, fake sockets, Slots, Leases, Commands and auto-spawn pass unchanged.
- [ ] `npm test` and `npm run lint` pass.
