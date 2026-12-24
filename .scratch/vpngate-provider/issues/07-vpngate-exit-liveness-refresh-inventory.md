# 07: VPN Gate exit liveness, refresh, refill, and inventory reporting

**What to build:** Held-exit liveness probing covers VPN Gate Exits. A dead tunnel retires and unregisters the Exit, records its death in lifetime memory, cools the candidate, ends its Lease with `lease-lost`, and triggers refill from the next eligible node without waiting for a new cycle. Each runner refreshes the VPN Gate list at cycle start, on exit death or refill, and about every five minutes during the hold, picking up newly listed US nodes and retiring vanished ones from its own provider fetch rather than Pool memory. Runners report a VPN Gate inventory summary in their report and heartbeat: online US node count from the latest successful fetch, last successful refresh time, active US exit tunnel count, and egress VPN Gate node or fallback status. The snapshot carries per-slot tunnel health with defaults for older stored views, and a report older than 5 minutes is marked stale for scale-up decisions. The Slot Inspector shows egress node or fallback identity, active US exit tunnel count, last refresh time and online US count.

**Blocked by:** 06 (VPN Gate US exits: qualify, register, dial, and lease)

**Status:** resolved

**Checks:** `npm test`, `npm run verify:worker`, `npm run e2e:browser`

- [x] A dead VPN Gate tunnel unregisters its Exit, records its lifetime death and cooldown, loses the Lease with `lease-lost`, and refills from the next eligible US node in the same Slot.
- [x] During a hold a refresh picks up a newly listed US node and retires a vanished one at roughly five minute cadence, and an exit death triggers a refresh and refill before the next periodic tick.
- [x] Snapshot slot views expose online US count, last successful refresh, active US exit tunnel count and egress node or fallback status; a legacy stored slot view loads with defaults, and a report older than 5 minutes reads as stale.
- [x] Slot Inspector shows `slot-detail-egress-node`, `slot-detail-exit-tunnels`, `slot-detail-last-refresh` and `slot-detail-online-us` from seeded snapshot data.
- [x] The named checks pass: `npm test`, `npm run verify:worker`, `npm run e2e:browser`.

## Comments

- Branch: `vpngate/07-vpngate-exit-liveness-refresh-inventory`
- Commit: `6317e259` (VPN Gate held-exit liveness and tunnel-down retirement, local cooldown and verdict reporting, refresh and refill cadence, inventory report/heartbeat fields, Pool tunnel health defaults and 5 minute staleness, Slot Inspector fields, tests and seeded fixtures)
- Checks: `npm test` passed (1302 tests), `npm run lint` passed, `npm run check:issues` passed, `npm run verify:worker` passed (125 checks), `npm run e2e:browser` passed (30.7s), `npm run web:build` passed, Astryx `doctor` and `doctor --built dist` passed.
