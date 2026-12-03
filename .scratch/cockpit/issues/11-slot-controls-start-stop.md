# 11: Slot controls: start and stop

**What to build:** The operator can start a stopped slot with a prefilled start popover, and stop a running slot after a confirmation that names it. Each command reports delivery, then the runner's ack.

**Blocked by:** 02 (Durable desired intent), 05 (Pool config), 09 (Slot inventory table).

**Status:** ready-for-agent

- [ ] Start is enabled only when desired is stopped and no runner is connected. Stop is enabled only when desired is running. Every disabled action states its reason.
- [ ] The start popover collects country, roots, branch, hold minutes and max cycles, prefilled from config defaults, and submits them as one command.
- [ ] Starting an already connected slot is refused and shows the server's reason.
- [ ] Stop asks for confirmation that names the slot before it sends anything.
- [ ] A command shows `delivered`, then `acked` with the runner's result. The screen never invents an ack.
- [ ] Commands still send while the feed is reconnecting, with a note that results may lag.
- [ ] `Waiting for supervisor` slots offer start-now.
- [ ] Command results are announced to assistive technology, and every control is keyboard operable.
- [ ] All GitHub checks are green on the pushed branch.
