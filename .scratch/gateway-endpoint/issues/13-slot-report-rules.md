# 13: Slot report rules: move, shrink, demand

**What to build:** A change in a Slot's reported gateway host or port ends that Slot's Leases with `gateway-changed` and allows new ones; the same stable endpoint after a reconnect does not end healthy Leases. A shorter hold deadline shortens each Lease's effective expiry, and the Lease ends with `expired` at that deadline. A lower consumer demand ends the surplus Leases with `demand-reduced`, newest first, so the oldest identities survive. An Exit freed by release, expiry or a demand reduction may be offered again in the same pass; an Exit that is lost, unregistered, or on a Slot that is gone or moved is not offered again in that pass. `countLeasable` keeps matching the allocator.

**Blocked by:** 08

**Status:** resolved

- [x] A report whose gateway host or port differs from the previous report ends the Slot's Leases with `gateway-changed`, and the next allocation uses the new endpoint.
- [x] A report with the same endpoint after a reconnect keeps the Leases and does not send a terminal event.
- [x] A report with a shorter hold moves each Lease's effective expiry earlier; at that deadline the Lease is ended with `expired` and the consumer is told.
- [x] A hold beyond 30 minutes still yields an expiry no later than 30 minutes.
- [x] A report with a null gateway ends the Slot's Leases with `slot-gone`, and no new Lease is issued until the tunnel is back.
- [x] A second `demand` message with a lower parallel ends the newest surplus and leaves the oldest.
- [x] A released, expired or demand-reduced Exit is offerable in the same pass; a lost, unregistered, slot-gone or gateway-changed Exit is not.
- [x] `countLeasable` returns the same number the allocator would offer under unlimited demand.
- [x] `npm test` covers the pure allocator and `npm run verify:worker` covers the report and feed path.

## Notes

Spec: D8, user stories 41 to 43, 49, 60. "Moved" means the reported endpoint changed; a new loopback port under the same stable endpoint is not a move. The hold shrink is enforced at the Pool's deadline; the Slot drops the Exit at the same deadline and the Gateway sweep closes the socket. The re-offer rule is about one pass, not forever. The lower-demand test can send a raw `demand` over the Worker seam; the client's method to send it arrives in 09.

## Comments

- Branch: `ticket/gp-13`.
- Commit: `723f81ff` (implementation and tests). Merged `feat/gateway-endpoint` at `cf59efc3`, no conflicts.
- Move rule: `applyReport` compares the previous and next dialable Gateway. A different host or port ends every Lease on the Slot with `gateway-changed`; a null Gateway ends them with `slot-gone`; the same endpoint changes nothing. A Slot that just moved or vanished is fenced out of that one allocation pass, so the next pass issues on the new endpoint.
- Hold shrink: every report writes each Lease's effective `expiresAt` to the earlier of its issued expiry and the Slot's `holdUntil`. A deadline already passed ends the Lease with `expired`. A longer hold never extends a Lease past the 30 minute ceiling.
- Demand reduction: `surplusLeaseIds` in `src/edge/leases.ts` returns the newest surplus Lease ids first, with table order breaking an issuance-time tie. The demand handler ends them with `demand-reduced`, then runs the normal allocation pass, so the freed Exit is offerable at once.
- Allocator parity: `countLeasable` and `allocateLeases` now share one `offerableExits` predicate.
- Tests: `src/edge/pool-object.test.ts` adds the move, stable reconnect, hold shrink, hold ceiling, null gateway and lower-demand cases. `src/edge/leases.test.ts` adds the allocator parity and surplus selection cases. `scripts/edge-check.mts` drives the same behaviour over the local Worker, including no-reoffer assertions for unregistered, dead, slot-gone and gateway-changed Exits.
- `npm test`: pass, 816 tests, 0 fail.
- `npm run lint`: pass (typecheck, worker typecheck, web typecheck, test typecheck, knip).
- `npm run verify:worker`: pass, 98 checks, including the five report-rule checks.
- `npm run check:issues`: pass (`gateway-endpoint: 17 tickets`, `slot-gateway: 8 tickets`).
- No deviation: the secret layout (14) and the cockpit (15) are untouched.

## Provenance note

The `hold/03-cycle-deadline` branch prototyped the same idea earlier as
`cycleEndsAt` (commits `a51c3bfc` and `5e43ebe8`, snapshot schema 5). That
branch was not merged. On this tree the concept is already carried by the
runner-reported `holdUntil` at `SNAPSHOT_SCHEMA` 6 in the protocol, pool,
runner and web table model, and `cycleEndsAt` appears nowhere outside this
note. The living records are
`.scratch/slot-gateway/issues/04-lease-loss-and-expiry.md` and the Hold
deadline row in `docs/state-map.md`, both of which name `holdUntil`; this
ticket likewise records hold shrink against it.

Verified on this tree and not carried over, as follow-up hardening
candidates only (not implemented here):

- Snapshot publish restricted to holding slots with a future deadline:
  absent; the slot view publishes the stored `holdUntil` unconditionally.
- A finite-value check on the reported deadline: absent; ingest accepts
  any number and coerces only non-numbers to null.
- Refusal of the whole report when the deadline field is malformed:
  absent; `isReport` does not check `holdUntil` at all.
