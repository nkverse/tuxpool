# 02: Node server with SQLite state, in-process timer and HTTP/WebSocket parity

**What to build:** One Node 22 TypeScript process serves the existing edge routes, auth rules, Session cookie, UI and runner tickets, role and Slot claim headers, CORS behavior, exit-fill candidates, registry routes, commands, config, WebSocket live feed and runner sockets, and the built Cockpit as static files. The Pool state document persists to one SQLite file on a mounted data folder with write-ahead logging and one atomic transaction per persist, behind a persistence interface. The Durable Object alarm is replaced by an in-process timer targeting the earliest reconcile interval, Slot deadline, command ack deadline and Lease expiry, re-armed after every persist and alarm pass; startup loads state, runs constructor reconciliation, persists and arms the timer. The server binds `127.0.0.1:8787` by default with bind host and port overridable by env, and its container stdout and stderr are the only application logging surface. A fresh Pool starts with one declared Slot `slot-0` desired running, maximum total Slots one, auto-spawn disabled, VPN tunnel cap 32, and the existing hold and refill defaults, overridable through config or env. The cpaa-facing protocol and snapshot schema 10 stay frozen.

**Blocked by:** 01

**Status:** ready-for-agent

## Acceptance criteria

- [ ] A fresh Node server on a new SQLite data folder serves `/health`, the existing HTTP routes, WebSocket live feed, runner sockets, auth and ticket behavior, CORS, exit-fill candidates, registry, commands and config with snapshot schema 10 unchanged.
- [ ] `npm run verify:server` starts the Node server against a temporary SQLite file and passes the existing edge check suite for health, auth, sessions, tickets, registry routes, commands, config, exit-fill candidates, WebSocket live feed, runner sockets and command delivery.
- [ ] The fresh SQLite snapshot shows one declared Slot `slot-0` with intent running, maximum total Slots one, auto-spawn disabled and VPN tunnel cap 32, with provenance that matches config or env overrides.
- [ ] Timer tests show a due Slot deadline, command ack deadline or Lease expiry wakes the Pool before the ordinary reconcile interval and that the timer re-arms after each persist and alarm pass.
- [ ] The server binds `127.0.0.1:8787` by default, honors an env bind host and port override, serves the built Cockpit, and writes no application logs outside stdout and stderr.
- [ ] Domain docs update the state map for SQLite persistence, the single writer and the in-process timer ownership.
- [ ] `npm test`, `npm run lint` and `npm run check:issues` pass.
