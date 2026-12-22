# 08: Removing a Slot hard-deletes its Pool state and Snapshot row

**What to build:** Removing a Slot from Config through `PUT /v1/config` is an immediate hard delete everywhere. The Slot leaves the config, desired state, stored Slot and runtime view, Snapshot Slot list, exits, leases, spawn ledger entries and reservations, and slot actors. Leases on the removed Slot's exits end immediately with reason `slot-gone`. If a Runner socket is attached, the existing stop Command is delivered and recorded. The Supervisor fills only configured Slots, and no removed Slot can be resurrected. A configured Slot whose Intent is stopped remains present. The server Command log retains history mentioning the removed Slot. A late Runner that connects or reports for a Slot no longer in Config is refused or sent stop so it exits without reappearing.

**Blocked by:** None (can start immediately)

**Status:** resolved

- [x] Saving a Config without a Slot through `PUT /v1/config` removes it from `config.slots`, desired state, the Snapshot Slot list, exits, spawn ledger entries, and slot actors.
- [x] Leases held on the removed Slot's exits end with reason `slot-gone` and consumers receive `lease-lost`.
- [x] An attached Runner receives the existing stop Command when its Slot is removed, and the stop appears in Command history.
- [x] A late Runner socket or report for a Slot absent from Config is refused or sent stop and does not recreate the Slot in the Snapshot.
- [x] A configured Slot with Intent stopped remains in Config and the Snapshot after a config save and alarm reconcile.
- [x] Command log history mentioning the removed Slot remains available through the server Command log and Snapshot commands array.
- [x] `npm test`, `npm run verify:worker`, and `npm run lint` pass.


## Comments

- 2026-12-22: Implemented on branch `proxy-reliability/08-remove-slot-hard-delete` at `1644be22`, merged into `proxy-reliability-integration`. Removing a Slot through config now hard-deletes config, intent, runtime view, exits, leases with slot-gone, spawn reservation and slot actor, delivers and records a stop for an attached Runner, keeps Command history, and tombstones removed Slots so late sockets and reports are refused. Checks: `npm test` (1066 pass), `npm run verify:worker` (103 checks) and `npm run lint` passed.
