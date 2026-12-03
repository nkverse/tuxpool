# 13: Command log

**What to build:** A log of recent commands so the operator can reconstruct what was done, by whom, and with what result.

**Blocked by:** 08 (Live snapshot feed), 11 (Slot controls: start and stop).

**Status:** ready-for-agent

- [ ] The log shows time, action, slot, issuer, status and result for each command, newest last.
- [ ] It updates live from the snapshot and respects the pool's bounded history.
- [ ] `queued`, `delivered`, `acked` and `failed` are visibly distinct without colour alone.
- [ ] The empty state explains that no commands have been issued.
- [ ] The table is labelled and keyboard reachable.
- [ ] All GitHub checks are green on the pushed branch.
