# 12: Slot controls: drain and rotate

**What to build:** The operator can drain a slot and rotate one bad exit. The cost, the refusal reasons and the result are visible.

**Blocked by:** 10 (Exit inventory table and filters), 11 (Slot controls: start and stop).

**Status:** ready-for-agent

- [ ] Drain is enabled only when a runner is connected and the slot is not already draining. Otherwise the reason is shown.
- [ ] Drain reports `delivered`, then `acked` with the runner's result.
- [ ] Rotate is offered per exit and warns that it spends one change.
- [ ] Rotate is enabled only when the slot is connected, the exit is leasable, and allowance is not zero. Otherwise the reason is shown.
- [ ] A rotate refused for zero allowance shows the runner's reason and spends nothing.
- [ ] After a successful rotate, the old address is gone from the next snapshot and the replacement is visible.
- [ ] Every control is keyboard operable, and its result is announced.
- [ ] All GitHub checks are green on the pushed branch.
