# 09: Cycles are staggered, and rotation is gentle

**What to build:** Slots do not all rotate at once, and a slot about to rotate stops taking new
leases before it does. The pool loses exits in small pieces instead of in one cliff, and a
consumer trying to start work during a handover is steered to a slot that will still be there.

**Blocked by:** 05, 07

**Status:** ready-for-agent

- [ ] Two slots created in the same reconcile report cycle deadlines that differ by roughly a
      fraction of the hold, not the same deadline.
- [ ] During a slot's final minutes before rotation, a new lease request never receives that
      slot's exits while another slot has a live one available.
- [ ] A lease already active on a slot that rotates stays usable until its exit dies and then
      reports lost; it is never re-pointed.
- [ ] The pool's live-exit count dips by one slot's worth at a time, not by every slot at once,
      as observed across one rotation.

Checks: `npm test`; `npm run verify:gateway`.
