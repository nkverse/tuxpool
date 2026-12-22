# 10: Auto-clean stale removed Slots on config save and alarm reconcile

**What to build:** Existing stale Slot state whose Slot names are absent from `config.slots`, including the production `slot-1` and `slot-3` records, is cleaned automatically on config save and during alarm reconcile. The cleanup uses the same hard delete path as Slot removal, clearing desired state, stored Slot and runtime views, exits, leases with `slot-gone`, spawn ledger entries, and slot actors. Configured Slots whose Intent is stopped remain in the Pool, and Command log history mentioning the removed Slots remains available server-side.

**Blocked by:** 08

**Status:** resolved

- [x] Saving Config through `PUT /v1/config` removes stale Slot state whose name is absent from `config.slots`, including seeded `slot-1` and `slot-3` records.
- [x] Alarm reconcile removes stale Slot state absent from `config.slots` without waiting for another config save.
- [x] Stale cleanup removes the Slot from the Snapshot Slot list, exits, leases, spawn ledger entries, and slot actors, and ends affected leases with `slot-gone`.
- [x] Configured Slots with Intent stopped remain present after config save and alarm reconcile.
- [x] Command log history mentioning a cleaned Slot remains in the server Command log and Snapshot commands array.
- [x] `npm test`, `npm run verify:worker`, and `npm run lint` pass.


## Comments

- 2026-12-22: Implemented on branch `proxy-reliability/10-auto-clean-stale-removed-slots` at `718dbeaf`, merged into `proxy-reliability-integration`. Config save and alarm reconcile now auto-clean stale Slot state absent from config.slots through the hard-delete path, preserving configured stopped Slots and Command history and ending affected leases as slot-gone. Checks: `npm test` (1071 pass), `npm run verify:worker` (104 checks) and `npm run lint` passed.
