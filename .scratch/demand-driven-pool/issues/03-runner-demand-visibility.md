# 03: Demand visibility in the slot runner

**What to build:** Prefactor only. The slot runner's observable state carries current consumer demand and current leasable exit count through the existing pool reporting path, so later growth decisions can compare demand against supply inside the runner. No buying behaviour changes in this ticket: startup shape, refill triggers, and rotation behave exactly as today while the new state is plumbed and visible.

**Blocked by:** None (can start immediately)

**Status:** ready-for-agent

- [ ] Runner state exposes current demand and leasable counts, updated whenever pool reports arrive.
- [ ] Tests can inject a demand change and observe the runner's demand-exceeds-leasable condition change, with no purchase behaviour attached.
- [ ] Startup shape, refill, probe, and rotation behaviour are unchanged; existing runner suites pass.
- [ ] No floor, growth, or bucket-gate changes land in this ticket.
