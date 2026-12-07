# 01: Prove an exit is dialable from outside the runner

**What to build:** With at least one live exit in the pool, dial it from the operator's own
machine through the pool's existing chain dial and fetch a page that echoes the caller's
address. The address that comes back must be the exit's, not the machine's. This is the
assumption the whole Gateway rests on and it has only ever been tested from inside the runner
VM; if it fails, the Gateway spec is rewritten rather than patched.

**Blocked by:** None (can start immediately)

**Status:** ready-for-human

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

## Comments

**2026-12-07 — spike run, verdict FAIL (gate fails; the spec needs a rewrite).**

Branch `ticket/01-prove-exit-dialable`; commit recorded below. The instrument is in
place: `npm run probe:exit-dial` (`scripts/probe-exit-dial.mts`, selection and echo
judgement in `src/pool/exit-dial.ts`, test `src/pool/exit-dial.test.ts`). It reads
`GET /v1/snapshot`, dials one live exit root-first with `dialThrough`, fetches
`http://ipwho.is/` through the tunnel and passes only when the echoed address is
the exit's and not this machine's.

The dial itself failed. From this laptop, every live exit held by the live slot
(cycles [47930105785](https://github.com/nkverse/tuxpool/actions/runs/47930105785)
and [47931803649](https://github.com/nkverse/tuxpool/actions/runs/47931803649))
accepted TCP and was closed 263–283 ms later — roots directly and children through
their `via` chain, with the same fixed close even when no header was sent. The
runner's own probe sweep dialled those same exits ok in the same window, and an
exit this laptop opened itself, using the same dial and probe, echoed its own
address in 1125 ms. So the failure is the machine that opened the session, not the
protocol, the chain or staleness. Verbatim output and the snapshot fields are in
`docs/measurements.md` §16.

Acceptance criteria stay unticked: no exit IP was echoed through a runner-held
exit. Status is `ready-for-human` because the spec's own rule says a failed gate
rewrites the spec, and that is the operator's call.

Checks: `npm test` passes (617 tests, including the no-live-exit and malformed
snapshot paths); `npm run lint` passes; `npm run check:issues` passes.
