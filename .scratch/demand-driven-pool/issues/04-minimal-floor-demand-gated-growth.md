# 04: Minimal floor and demand-gated growth

**What to build:** A tuxpool slot starts from a minimal floor (one root, branch floor configurable between 0 and 1) instead of building the full configured shape up front. It then buys one exit at a time only while demand exceeds leasable exits, rechecking after each purchase settles and on death and probe events. Child and root purchase order, per-bucket pacing, and bucket charging stay as today. A dead exit is replaced only if demand is unmet after its death. Early rotation no longer recycles a demand-met minimal slot merely for having few roots. Behind a flag, the previous proactive full-shape startup applies unchanged.

**Blocked by:** 03 (Demand visibility in the slot runner)

**Status:** ready-for-agent

- [ ] Flag on: slot startup builds only the minimal floor; flag off: startup builds the previous proactive shape.
- [ ] No exit is bought while demand is met; while demand exceeds leasable exits, purchases proceed one at a time until demand is met or allowance and supply stop them.
- [ ] A death in surplus triggers no replacement purchase; a death leaving demand unmet does.
- [ ] Root purchases charge only the home bucket and child purchases only the root bucket, with per-bucket pacing preserved.
- [ ] A demand-met minimal slot is not rotated solely for low root count; a dry home bucket with unmet demand still rotates.
- [ ] Fake-relay runner tests cover floor shape, no-growth when met, growth while unmet, and conditional replacement.
