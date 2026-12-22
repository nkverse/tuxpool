# 09: Flag compare and staged rollout

**What to build:** Both sides are enabled behind their flags in stages across environments, and the redesign is judged on the agreed objective. Completed jobs per change spent and leases expired unused are compared between flag-off and flag-on periods over comparable campaign windows, with rollback by configuration alone if the improvement does not materialise. The spent-bucket gate defaults on only if the live slot test passed.

**Blocked by:** 01 (Dynamic demand declaration), 02 (Campaign-sum worker concurrency), 04 (Minimal floor and demand-gated growth), 06 (Pool-side counters), 07 (Job-side counters)

**Status:** ready-for-human

- [ ] Flags are enabled in stages on both sides, with the previous behaviour (static demand, fixed worker concurrency, proactive shape, untouched-only gate) restorable by configuration alone at every stage.
- [ ] Jobs per change spent and idle-expired lease counts are compared off versus on and recorded on this ticket.
- [ ] The redesign is kept only if jobs per change improves without campaign completion regression; otherwise flags stay off and the result is recorded.
- [ ] The spent-bucket gate defaults on only if ticket 08 concluded safe; otherwise it remains flagged off.
- [ ] Stagger, pinned and mixed-provider behaviour, and form discovery are confirmed unchanged in the enabled configuration.

## Comments

Held for human staged rollout: flags and config plumbing exist on both sides (TUXPOOL_DEMAND_DRIVEN_GROWTH, TUXPOOL_BRANCH_FLOOR, TUXPOOL_ALLOW_PARTIALLY_SPENT_BUCKET, TUXPOOL_DYNAMIC_DEMAND, DEMAND_DRIVEN_CONCURRENCY, per-queue caps). Live flag-off vs flag-on jobs-per-change comparison and enabling in deployment environments remain to run. The spent-bucket gate defaults on only if ticket 08 passes.
