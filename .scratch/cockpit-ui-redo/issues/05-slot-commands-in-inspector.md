# 05: Move slot commands into the inspector

**What to build:** The slot inspector becomes the one place to act on a slot: start, stop,
drain and rotate, each with its own disabled reason, plus that slot's recent commands. The
row keeps one primary action and an overflow menu; the permanent action column and its
stacked reason text disappear.

**Blocked by:** 04.

**Status:** ready-for-agent

- [ ] The inspector offers start, stop, drain and rotate, and each disabled control states
      why it is disabled.
- [ ] Start opens its prefilled popover from the inspector; stop asks for confirmation that
      names the slot; rotate states its one-change cost.
- [ ] A command issued from the inspector shows `delivered` and then `acked` with the
      runner's own result, and the slot's desired state updates from the next snapshot.
- [ ] The inspector lists that slot's recent commands with time, action, status and result.
- [ ] Each row shows one primary action plus an overflow menu, revealed on hover and on
      keyboard focus; no row contains reason text.
- [ ] The browser scenario stops a slot and sees the ack inside the inspector, then starts it
      and sees the dispatched result.

