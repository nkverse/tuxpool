# 11: The cockpit edits a policy, not a slot list

**What to build:** The Config destination lets the operator set how small and how large the pool
may be and what it is aiming for, instead of adding and removing named slots by hand. The Slots
destination still shows every slot, now including the ones the pool created.

**Blocked by:** 10

**Status:** ready-for-agent

- [ ] The Config destination saves a policy and shows the saved values after a reload.
- [ ] The Config destination no longer offers per-slot add or remove controls.
- [ ] A slot created by the pool appears in the Slots destination without a page reload, with
      the same runtime state and commands as an operator-created slot.
- [ ] A refused policy save shows the reason the server gave, in the same place other refused
      saves appear.

Checks: `npm run e2e:browser`; `npm run lint`; the Astryx doctor on built output.
