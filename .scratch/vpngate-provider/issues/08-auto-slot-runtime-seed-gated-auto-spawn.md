# 08: Auto slot runtime and seed-gated auto-spawn

**What to build:** With auto-spawn enabled, the Pool creates ephemeral auto slots only after at least one operator-declared Slot with running intent has registered and reported a fresh VPN Gate inventory summary; no fresh seed report means no auto slots. Desired total slots is the ceiling of online US nodes divided by tunnel cap minus one. Declared slots always count as reserved capacity even when stopped, and desired auto slots is desired total minus declared count, clamped at zero and capped so declared plus live auto slots never exceed maximum total slots. Auto slots are named `auto-0`, `auto-1` and so on, are not written into operator config inventory, remain visible in snapshots across Durable Object restarts while alive, and appear in the Slots table with an auto marker distinguishable in the inspector. Auto slot names are accepted by workflow dispatch, manifest and report handling, and cleanup paths without relaxing validation of operator-declared slot names. The Pool dispatches extra auto slots through the same workflow and registration path, drains surplus auto slots gracefully before removal, and never auto-drains or removes declared slots. Disabling auto-spawn, losing all running declared seed slots, or losing a fresh seed report drains live auto slots gracefully: they stop new tunnel and exit acquisition and new Leases, finish existing Leases and the hold, then are removed without breaking a live Lease. Auto-spawn capacity dispatches bypass Tuxler demand and fresh-yield gates but respect the total ceiling and the runner-minutes backstop, pacing when that backstop is reached. Auto-spawn decisions carry named reasons in the Slot view and Cockpit.

**Blocked by:** 02 (Configurable auto-spawn, total slot ceiling, and tunnel cap), 07 (VPN Gate exit liveness, refresh, refill, and inventory reporting)

**Status:** ready-for-agent

**Checks:** `npm test`, `npm run verify:worker`, `npm run e2e:browser`

- [ ] Without a fresh inventory report from a running declared seed Slot, no auto slot is created; a running declared Slot report enables reconciliation, and a stale report, stopped seed Slot or disabled auto-spawn drives desired auto slots to zero.
- [ ] Desired auto count uses ceiling of online US nodes over tunnel cap minus one, reserves declared slots even when stopped, clamps at zero, and never lets declared plus live auto slots exceed maximum total slots.
- [ ] Auto slots are named `auto-<n>`, appear in snapshots across reload while alive with an auto marker at `slot-auto-marker-<slot>`, stay absent from `config.slots`, and are dispatched and removed through the Pool workflow path.
- [ ] Auto-spawn dispatches bypass Tuxler demand and fresh-yield refusals but observe the total ceiling and pace on the runner-minutes backstop, and the named reason is visible on the Slot.
- [ ] Surplus, disabled, stale-seed and lost-seed paths drain auto slots gracefully so live Leases finish before removal; declared slots are never auto-drained or removed.
- [ ] The named checks pass: `npm test`, `npm run verify:worker`, `npm run e2e:browser`.
