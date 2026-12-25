# 02: Node server with SQLite state, in-process timer and HTTP/WebSocket parity

**What to build:** One Node 22 TypeScript process serves the existing edge routes, auth rules, Session cookie, UI and runner tickets, role and Slot claim headers, CORS behavior, exit-fill candidates, registry routes, commands, config, WebSocket live feed and runner sockets, and the built Cockpit as static files. The Pool state document persists to one SQLite file on a mounted data folder with write-ahead logging and one atomic transaction per persist, behind a persistence interface. The Durable Object alarm is replaced by an in-process timer targeting the earliest reconcile interval, Slot deadline, command ack deadline and Lease expiry, re-armed after every persist and alarm pass; startup loads state, runs constructor reconciliation, persists and arms the timer. The server binds `127.0.0.1:8787` by default with bind host and port overridable by env, and its container stdout and stderr are the only application logging surface. A fresh Pool starts with one declared Slot `slot-0` desired running, maximum total Slots one, auto-spawn disabled, VPN tunnel cap 32, and the existing hold and refill defaults, overridable through config or env. The cpaa-facing protocol and snapshot schema 10 stay frozen.

**Blocked by:** 01

**Status:** resolved

## Acceptance criteria

- [x] A fresh Node server on a new SQLite data folder serves `/health`, the existing HTTP routes, WebSocket live feed, runner sockets, auth and ticket behavior, CORS, exit-fill candidates, registry, commands and config with snapshot schema 10 unchanged.
- [x] `npm run verify:server` starts the Node server against a temporary SQLite file and passes the existing edge check suite for health, auth, sessions, tickets, registry routes, commands, config, exit-fill candidates, WebSocket live feed, runner sockets and command delivery.
- [x] The fresh SQLite snapshot shows one declared Slot `slot-0` with intent running, maximum total Slots one, auto-spawn disabled and VPN tunnel cap 32, with provenance that matches config or env overrides.
- [x] Timer tests show a due Slot deadline, command ack deadline or Lease expiry wakes the Pool before the ordinary reconcile interval and that the timer re-arms after each persist and alarm pass.
- [x] The server binds `127.0.0.1:8787` by default, honors an env bind host and port override, serves the built Cockpit, and writes no application logs outside stdout and stderr.
- [x] Domain docs update the state map for SQLite persistence, the single writer and the in-process timer ownership.
- [x] `npm test`, `npm run lint` and `npm run check:issues` pass.

## Comments

- 2026-12-25: Resolved on branch `self-hosted-pool/02-node-server` at commit `6182b0b817cbec36a687b625f37492067c33022d`.
- Implementation: shared edge logic moved to `src/edge/handler.ts` with the Cloudflare entry delegating to it; `src/node/` adds the SQLite document store (WAL, one transaction per persist), the single-writer `PoolHost` with persisted alarm timer and boot catch-up, the HTTP/WebSocket server using `ws`, static Cockpit serving, and the env config entry point. Fresh Node state seeds `slot-0` desired running, `maxTotalSlots: 1`, `autoSpawnEnabled: false`, `vpnTunnelCap: 32` while keeping the shared hold and refill defaults; env overrides publish `environment` provenance.
- `npm test`: pass (1373 tests, 0 fail), including new Node adapter boundary tests in `src/node/sqlite-store.test.ts`, `src/node/config.test.ts` and `src/node/pool-host.test.ts`.
- `npm run lint`: pass (preflight Node v22.23.2, typecheck, worker typecheck, web typecheck, test typecheck, knip, canonical check).
- `npm run check:issues`: pass (`self-hosted-pool: 11 tickets`).
- `npm run verify:server`: pass (fresh SQLite snapshot defaults, provenance and SQLite-only data folder plus 127 unchanged edge checks).
- `npm run verify:worker`: pass (128 edge checks), keeping the Cloudflare path working until ticket 11.
