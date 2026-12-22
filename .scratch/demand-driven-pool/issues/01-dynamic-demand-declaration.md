# 01: Dynamic demand declaration

**What to build:** CPAA declares tuxpool demand from work that can actually start. The pump computes demand as queued jobs capped by free worker slots attributable to the owner's running campaigns, summed across lead and visit queues, and updates it through the existing client demand interface at enqueue, at pickup allocation, and when campaigns start, stop, or their effective limits change. Demand is zero when no runnable work waits. Stagger-delayed jobs count as queued, because enqueue is the trigger. Behind a flag, the previous static startup demand applies unchanged.

**Blocked by:** None (can start immediately)

**Status:** ready-for-agent

- [ ] With runnable queued jobs including stagger-delayed jobs, declared demand equals queued jobs capped by attributable free slots; with no queued runnable work, declared demand is zero.
- [ ] Enqueueing a tuxpool-only job raises declared demand before pickup; campaign stop or effective limit change recomputes it.
- [ ] Tuxpool-only jobs remain dispatched unpinned with allocation at pickup, and the lease-stored wake behaviour is unchanged.
- [ ] Flag off restores the static startup demand value exactly as today.
- [ ] Pump seam tests assert the declared demand sequence across idle, queued, busy, and idle transitions.
