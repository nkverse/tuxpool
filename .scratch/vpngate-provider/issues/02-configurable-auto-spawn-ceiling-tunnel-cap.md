# 02: Configurable auto-spawn, total slot ceiling, and tunnel cap

**What to build:** Pool defaults and Cockpit Config expose three operator-editable settings with environment overrides for probes and local runs: auto-spawn enabled (default true), maximum total slots (default 8, valid range 1 to 50), and per-slot VPN tunnel cap (default 32, valid range 2 to 64). Existing stored configs without them load with these defaults. Effective values and whether each came from config, environment or default are visible to the runner and the snapshot. Dispatch and the slot workflow pass the effective tunnel cap to every runner. The previous five concurrent-runner hard cap is replaced by the configured total slot ceiling so the default 8 total slots can run, while declared slot inventory remains bounded by the existing slot limit and ordinary Tuxler-driven dispatches keep the existing demand and fresh-yield gates. Config Destination edits and validates all three with the existing save and error behaviour.

**Blocked by:** None (can start immediately)

**Status:** resolved

**Checks:** `npm test`, `npm run verify:worker`, `npm run e2e:browser`, Astryx doctor on built Cockpit output

- [x] A fresh config and a legacy stored config load auto-spawn enabled true, maximum total slots 8, and tunnel cap 32; out-of-range values are refused with the field's exact range message; `TUXPOOL_AUTO_SPAWN_ENABLED`, `TUXPOOL_AUTO_SPAWN_MAX_SLOTS` and `TUXPOOL_VPN_TUNNEL_CAP` override the config, and effective values plus their source appear in snapshot and runner inputs.
- [x] Dispatch passes the effective tunnel cap to the slot workflow, and the default pool can run 8 concurrent slots under the configured total ceiling while declared slot inventory still refuses above the existing slot limit.
- [x] Ordinary Tuxler-driven dispatches still observe the existing demand, fresh-yield and runner-minutes gates under the new ceiling.
- [x] Config Destination exposes `config-default-auto-spawn-enabled`, `config-default-max-total-slots` and `config-default-vpn-tunnel-cap`, saves valid edits, and shows validation feedback for invalid values.
- [x] The named checks pass: `npm test`, `npm run verify:worker`, `npm run e2e:browser`, and Astryx doctor on the built Cockpit output.

## Comments

Resolved on branch `vpngate/02-configurable-auto-spawn-ceiling-tunnel-cap` (commit 7fefde87; merged current `vpngate-integration` tip cd2c1abe before resolving).

Checks: `npm test` 1245/1245, `npm run lint`, `npm run check:issues`, `npm run verify:worker` 117 checks, `npm run e2e:browser` (local scenario including the three new Config rows), `npm run web:build`, Astryx doctor on built `web/dist` (26 pass) and source (24 pass).
