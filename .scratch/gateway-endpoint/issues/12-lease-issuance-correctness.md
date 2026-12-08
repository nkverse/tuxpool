# 12: Lease issuance correctness

**What to build:** The Pool persists a Lease before sending it, and if the send fails it releases the Lease and persists again. After signing, it re-reads the Lease table and the Slot's connectivity and drops the assignment when the Exit is no longer held or the Slot is no longer connected. It sends exactly one terminal event per Lease. A token that exceeds the SOCKS password limit is logged with the Slot and Lease id, counted in the snapshot as `leaseErrors`, and never issued. An eviction between the persist and the send cannot leave a consumer holding a credential the Pool has forgotten.

**Blocked by:** 08

**Status:** resolved

- [x] A storage seam records the persist before the send; a send failure produces a release and a second persist.
- [x] A race that removes the Exit or disconnects the Slot during signing produces no Lease and no stuck reservation.
- [x] A Lease that expires and then loses its Slot produces exactly one terminal event.
- [x] A Slot name at the token-size boundary fits; one character more increments `leaseErrors`, issues no Lease, and logs the Slot and a candidate id.
- [x] `leaseErrors` is monotonic in the snapshot and does not survive a Durable Object recreation.
- [x] A normal allocation still satisfies the existing allocator and Worker checks.
- [x] `npm run verify:worker` proves the ordering and the count over the local Worker.

## Notes

Spec: D8, user stories 44, 45, 46, 48. The persist order is about the Durable Object's storage, not a database. The count is a diagnostic, not durable state. Do not hold the reservation while the storage write awaits if that can block other allocations; verify the chosen shape. A send failure after persist is not a lost Lease: the consumer never saw it, so release it and persist the release. A failed persist must not send at all.

## Comments

- Branch: `ticket/gp-12`.
- Commit: `f0b5ea6a` (implementation and tests).
- Pool ordering: every signed assignment is re-checked against the stored Lease table, the Exit registry and the Slot's live runner sockets after the sign await. The ready Leases are added to the table, their Exit reservations are released, and one `persist()` runs before any lease message. A failed persist rolls the batch back and sends nothing. A failed send removes that Lease and persists the release. A Lease evicted between persist and send is skipped because its id is no longer in the table.
- Terminal events: `loseLease` is idempotent by Lease id, so expiry followed by a Slot loss emits one `lease-lost`.
- Snapshot shape: `PoolSnapshot.counts.leaseErrors` is the new `number` field. It increments when `signLeaseToken` refuses an oversized token, is monotonic for the Durable Object's life, and is deliberately not part of the stored document, so a recreation starts at zero.
- Test-only seam: `POOL_TEST_LEASE_PAUSE_MS` makes the object pause once after the persist and before the send, and `GET /v1/test/stored-leases` (authenticated, 404 unless the pause is set) returns the stored Lease ids. `verify-worker` sets the pause; production never does, so the extra route is not exposed.
- Merged `feat/gateway-endpoint` at `816029ca` before resolving; no conflicts.
- `npm test`: pass, 786 tests at `f0b5ea6a`, 0 fail; 791 tests, 0 fail after merging ticket 11 at `816029ca`.
- `npm run lint`: pass (typecheck, worker typecheck, web typecheck, test typecheck, knip).
- `npm run verify:worker`: pass, 93 checks, including "a Lease is persisted before it is sent" and "an oversized token is counted as leaseErrors and issues no Lease".
- `npm run check:issues`: pass (`gateway-endpoint: 17 tickets`, `slot-gateway: 8 tickets`).
- Not implemented here, by scope: ticket 13's gateway move, hold shrink, demand reduction and re-offer rules.
