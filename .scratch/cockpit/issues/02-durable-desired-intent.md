# 02: Durable desired intent and honest command acks

**What to build:** The pool remembers what the operator wants for each slot (running or stopped), separately from what a runner reports. Intent survives a runner disconnect, prune and supervisor cycles. The snapshot shows desired state and actual phase side by side, including slots that exist only as intent. Commands return the honest result in the spec's command table.

**Blocked by:** None (can start immediately).

**Status:** ready-for-agent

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
