# 15: Cockpit browser scenario

**What to build:** One scripted browser scenario proves the cockpit works through the real HTTP and WebSocket surface, and gives the operator a command to repeat against production.

**Blocked by:** 04 (Serve the cockpit from the worker origin), 09 (Slot inventory table), 10 (Exit inventory table), 11 (Slot controls: start and stop).

**Status:** ready-for-agent

- [ ] One documented command runs the scenario against a local worker.
- [ ] The scenario logs in, sees the slot and exit tables render live data, stops a slot, sees `delivered` then `acked`, confirms the slot's desired state is stopped, starts a slot, and sees a dispatched result.
- [ ] The scenario fails on a page error, a console error, a missing ack, or a missing table row.
- [ ] The same scenario can be pointed at production with the real URL and token. The operator runs that leg after a deploy, and the evidence is recorded.
- [ ] The Astryx doctor reports no warnings.
- [ ] All GitHub checks are green on the pushed branch. No deploy happens while a check is red.
