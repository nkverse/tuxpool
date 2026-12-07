# 10: The pool sizes itself

**What to build:** The pool decides how many slots to run. It grows when consumers are waiting
or when acquisitions are coming back clean, shrinks by draining a slot whose leases are done,
and stops growing when Tuxler stops returning distinct addresses — then tries again after a
cooldown instead of giving up. Slots become something the pool owns rather than a list the
operator writes.

**Blocked by:** 05, 09

**Status:** ready-for-agent

- [ ] The config accepts a policy of minimum slots, maximum slots, and a target exit count,
      beside the existing slot list, and a saved policy round-trips through the snapshot.
- [ ] With a lease waiting, the pool dispatches an additional slot without operator action, and
      stops at the policy's maximum.
- [ ] With demand gone, a slot is ended only after the last lease on it is released, and the
      slot disappears from the pool's inventory afterwards.
- [ ] When acquisitions start returning duplicates or nothing, growth pauses and the pool
      reports why; after the cooldown it attempts to grow again.
- [ ] The number of live slots never exceeds the policy maximum, and never drops below the
      minimum while the pool is able to dispatch.

Checks: `npm test`; `npm run verify:worker`.
