# 09: Slot inventory table

**What to build:** A dense, labelled slot table that shows what each slot is doing, what the operator asked for, and what it is spending.

**Blocked by:** 02 (Durable desired intent), 05 (Pool config), 08 (Live snapshot feed).

**Status:** ready-for-agent

- [ ] Each row shows slot, phase, desired, bucket, country, changes spent, allowance (or `unmetered`), age, and a link to the matching GitHub run.
- [ ] A slot that exists only as intent shows stopped/offline, `connected: false`, and zero counts rather than stale numbers.
- [ ] A slot with desired `running` and no connected runner shows `waiting for supervisor`.
- [ ] The run link opens the correct GitHub run.
- [ ] The empty state says there are no slots and points to the config editor.
- [ ] The table is labelled, keyboard reachable, and scrolls horizontally on narrow screens.
- [ ] The Astryx doctor reports no warnings.
- [ ] All GitHub checks are green on the pushed branch.
