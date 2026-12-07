# 01: Prove an exit is dialable from outside the runner

**What to build:** With at least one live exit in the pool, dial it from the operator's own
machine through the pool's existing chain dial and fetch a page that echoes the caller's
address. The address that comes back must be the exit's, not the machine's. This is the
assumption the whole Gateway rests on and it has only ever been tested from inside the runner
VM; if it fails, the Gateway spec is rewritten rather than patched.

**Blocked by:** None (can start immediately)

**Status:** ready-for-agent

- [ ] A script takes one live exit from `GET /v1/snapshot`, dials its relay host and port from
      the operator's machine using the root-first lineage, and requests an address-echoing
      endpoint through the resulting tunnel.
- [ ] The echoed address equals the exit's registered egress IP and differs from the machine's
      own public address.
- [ ] With no live exit in the pool the script exits non-zero with a named reason instead of
      hanging or opening a tunnel to nothing.
- [ ] The ticket comment records the exit's IP, its relay host, and the elapsed time, as the
      evidence a later reader can check.

Checks: a new probe script, run manually once against the live pool; `npm test` for the
no-live-exit path.
