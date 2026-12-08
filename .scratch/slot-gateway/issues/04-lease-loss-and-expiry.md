# 04: A Lease ends with a reason

**What to build:** A Lease ends when its Exit is unregistered, evicted as a duplicate, pruned, or reported dead, when its Slot disconnects, when the Slot is drained, and when its expiry arrives. Each end reaches the consumer as `lease-lost` with one reason: `dead`, `unregistered`, `expired`, or `slot-gone`. A Lease expires at the earlier of the Exit's rotation deadline and a configured ceiling of 30 minutes. The alarm enforces the expiry, and the Gateway refuses an expired token, so the rule holds even when a message is lost. A lost Lease is never re-pointed at another Exit.

**Blocked by:** 03

**Status:** resolved

- [x] A consumer receives `lease-lost` with `dead` when its Exit fails a probe and is retired.
- [x] A consumer receives `unregistered` when its Exit is unregistered, evicted as a duplicate, or pruned, unless a probe failed first, in which case the reason is `dead`.
- [x] A consumer receives `slot-gone` when its Slot disconnects or is drained.
- [x] A Lease reaches `expired` at the earlier of the rotation deadline and the 30 minute ceiling, and the Gateway refuses its token after that point.
- [x] A lost Lease is not revived under its old id, and its Exit is either offered again as a new Lease or retired.
- [x] A draining Slot stops taking new Leases and keeps the ones it holds.
- [x] `npm run verify:worker` proves each reason, and the alarm path has a unit test.

## Comments

Branch `ticket/04-lease-loss-and-expiry`, commits `3278a9b1` and `9019809b`, merged into
`feat/slot-gateway` by fast-forward.

- `src/edge/pool-object.ts` has one loss path. Unregister, duplicate eviction and prune
  lose the Exit's Lease as `unregistered` unless the record already has a
  `probeFailure`, which is `dead`. A runner disconnect, a report that drops the Gateway,
  and a completed drain lose every Lease on the Slot as `slot-gone`. Draining itself
  keeps the held Leases and blocks new ones.
- `src/edge/leases.ts` sets each Lease's deadline to the earlier of the Slot's
  `holdUntil` and the injected ceiling, and offers nothing from a draining Slot or one
  whose hold is over. `src/runner.ts` reports the hold's own deadline.
- The alarm expires Leases, sends `expired`, and offers the freed Exit again under a new
  id. The Gateway already refused an expired token, so the rule holds when a message is
  lost.
- Seen in review and fixed: a runner disconnect freed the consumer's Lease but did not
  run the allocator. `webSocketClose` now calls `fulfillDemands`, and the test "a Slot
  disconnect hands the consumer a Lease from another Slot" covers it.

Checks: `npm test` 688 pass, `npm run lint` clean, `npm run verify:worker` 90 checks
passing, including one per loss reason. Prune-driven loss is proven by unit test only,
because the `/v1/prune` route clamps its TTL to ten seconds; the `unregistered` reason
itself is proven over the Worker by the unregister route and duplicate eviction.
