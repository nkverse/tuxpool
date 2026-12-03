# 14: Config editor

**What to build:** The operator can change the pool inventory and the start defaults from the cockpit, with validation, without spending a change.

**Blocked by:** 05 (Pool config), 09 (Slot inventory table), 11 (Slot controls: start and stop).

**Status:** ready-for-agent

- [ ] The editor shows the current slot list and defaults and saves a complete replacement.
- [ ] Adding a valid slot shows it as `waiting for supervisor`, spends no change, and offers start-now.
- [ ] Removing a slot asks for confirmation, drops it from config, stops a connected runner, and leaves it visibly stopped.
- [ ] An invalid name or out-of-range default shows the specific server message and saves nothing.
- [ ] Saved changes survive reload and a worker redeploy, and other open cockpits update live.
- [ ] Every field is labelled, keyboard operable, and validation messages are announced.
- [ ] The Astryx doctor reports no warnings.
- [ ] All GitHub checks are green on the pushed branch.
