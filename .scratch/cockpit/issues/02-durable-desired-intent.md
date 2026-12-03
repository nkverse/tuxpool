# 02: Durable desired intent and honest command acks

**What to build:** The pool remembers what the operator wants for each slot (running or stopped), separately from what a runner reports. Intent survives a runner disconnect, prune and supervisor cycles. The snapshot shows desired state and actual phase side by side, including slots that exist only as intent. Commands return the honest result in the spec's command table.

**Blocked by:** None (can start immediately).

Status: resolved

- [ ] Stopping a slot with no connected runner succeeds, records desired `stopped`, and acks with `stopped; no runner connected`. The snapshot shows the slot as stopped/offline, `connected: false`, with zero counts.
- [ ] Starting records desired `running`; stopping records `stopped`; drain and rotate leave desired unchanged.
- [ ] A runner connecting, reporting or disconnecting cannot overwrite desired.
- [ ] Prune at the existing 10-second TTL floor does not remove a desired entry, and the intent-only slot still appears in the snapshot.
- [ ] Starting a slot that already has a connected runner is refused with `slot is already connected`, and no workflow dispatch is made.
- [ ] Drain or rotate on a slot with no connected runner fails with `slot is not connected`.
- [ ] The snapshot exposes `desired: "running" | "stopped"` on each slot, the protocol version stays at 1, and existing readers still decode the snapshot.
- [ ] The command issuer is set by the server from the authenticated role, not from a request body field.
- [ ] The end-to-end harness covers every case above against local workerd.
- [ ] `npm test` and `npm run typecheck` pass, and all GitHub checks are green on the pushed branch.

## Comments

### Cockpit v1 closure — 2026-12-03

Resolved. Branch `ticket/02-durable-desired-intent` @ `4dc94cb2`; CI run https://github.com/pilotxstudioinc/tuxpool/actions/runs/47115938920 (green); integration merge `0e4187cf` on `feat/cockpit-v1`.

Durable `desired` map separate from runtime views; union snapshot with intent-only slots; `desired` on every slot at protocol 1; stop-with-no-runner acks `stopped; no runner connected`; start-while-connected refused without dispatch; drain/rotate no runner fail; prune keeps intent; issuer taken from the verified role, not the body; `GITHUB_API_BASE` dispatch seam. Harness grew to 32 checks against local workerd.

The code review (standards + spec) was run on the full integration branch; its findings were fixed in `1cd14c1b` (start falls back to config defaults, origin enforcement on all cookie mutations, prune persists/broadcasts slot removal, acks are runner-bound, phase changes on ack not delivery, connected is derived from live sockets, config slots appear in the UI, plus the low-risk dedupe and docs fixes). Full gate after the fixes: 293 tests, both typechecks, web build, Astryx doctor 0 warnings, and the browser scenario passing.
