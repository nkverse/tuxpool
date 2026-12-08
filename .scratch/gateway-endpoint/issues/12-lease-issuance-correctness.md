# 12: Lease issuance correctness

**What to build:** The Pool persists a Lease before sending it, and if the send fails it releases the Lease and persists again. After signing, it re-reads the Lease table and the Slot's connectivity and drops the assignment when the Exit is no longer held or the Slot is no longer connected. It sends exactly one terminal event per Lease. A token that exceeds the SOCKS password limit is logged with the Slot and Lease id, counted in the snapshot as `leaseErrors`, and never issued. An eviction between the persist and the send cannot leave a consumer holding a credential the Pool has forgotten.

**Blocked by:** 08

**Status:** ready-for-agent

- [ ] A storage seam records the persist before the send; a send failure produces a release and a second persist.
- [ ] A race that removes the Exit or disconnects the Slot during signing produces no Lease and no stuck reservation.
- [ ] A Lease that expires and then loses its Slot produces exactly one terminal event.
- [ ] A Slot name at the token-size boundary fits; one character more increments `leaseErrors`, issues no Lease, and logs the Slot and a candidate id.
- [ ] `leaseErrors` is monotonic in the snapshot and does not survive a Durable Object recreation.
- [ ] A normal allocation still satisfies the existing allocator and Worker checks.
- [ ] `npm run verify:worker` proves the ordering and the count over the local Worker.

## Notes

Spec: D8, user stories 44, 45, 46, 48. The persist order is about the Durable Object's storage, not a database. The count is a diagnostic, not durable state. Do not hold the reservation while the storage write awaits if that can block other allocations; verify the chosen shape. A send failure after persist is not a lost Lease: the consumer never saw it, so release it and persist the release. A failed persist must not send at all.
