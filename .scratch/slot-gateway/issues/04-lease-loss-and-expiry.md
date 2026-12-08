# 04: A Lease ends with a reason

**What to build:** A Lease ends when its Exit is unregistered, evicted as a duplicate, pruned, or reported dead, when its Slot disconnects, when the Slot is drained, and when its expiry arrives. Each end reaches the consumer as `lease-lost` with one reason: `dead`, `unregistered`, `expired`, or `slot-gone`. A Lease expires at the earlier of the Exit's rotation deadline and a configured ceiling of 30 minutes. The alarm enforces the expiry, and the Gateway refuses an expired token, so the rule holds even when a message is lost. A lost Lease is never re-pointed at another Exit.

**Blocked by:** 03

**Status:** ready-for-agent

- [ ] A consumer receives `lease-lost` with `dead` when its Exit fails a probe and is retired.
- [ ] A consumer receives `unregistered` when its Exit is unregistered, evicted as a duplicate, or pruned, unless a probe failed first, in which case the reason is `dead`.
- [ ] A consumer receives `slot-gone` when its Slot disconnects or is drained.
- [ ] A Lease reaches `expired` at the earlier of the rotation deadline and the 30 minute ceiling, and the Gateway refuses its token after that point.
- [ ] A lost Lease is not revived under its old id, and its Exit is either offered again as a new Lease or retired.
- [ ] A draining Slot stops taking new Leases and keeps the ones it holds.
- [ ] `npm run verify:worker` proves each reason, and the alarm path has a unit test.
