# 10: Snapshot schema 10, production check, and state map

**What to build:** The snapshot schema advances from 9 to 10 for the `vpngate` source, auto slot state, suppression, new Config defaults and tunnel health. Older stored snapshots and config documents still load with defaults for every new field, and protocol contract fixtures match the new contract. The production check asserts schema 10 after deploy. The state map and snapshot/config documentation are updated for the `vpngate` source, ephemeral auto slot runtime state, suppression, new Config defaults, tunnel health and auto-spawn decisions.

**Blocked by:** 01 (VPN Gate exit source and identity contract), 02 (Configurable auto-spawn, total slot ceiling, and tunnel cap), 07 (VPN Gate exit liveness, refresh, refill, and inventory reporting), 08 (Auto slot runtime and seed-gated auto-spawn), 09 (Auto-slot operator controls and auto-spawn suppression)

**Status:** ready-for-agent

**Checks:** `npm test`, `npm run verify:worker`, `npm run check:issues`, `npm run lint`

- [ ] Snapshot responses report schema 10 and carry the `vpngate` summaries, auto slot entries with auto markers, Config defaults and per-slot tunnel health fields.
- [ ] Stored older snapshot and config documents load with defaults for every new field, and protocol contract fixtures describe schema 10.
- [ ] The production check expects schema 10 after deploy.
- [ ] The state map and related docs describe the new source, ephemeral auto slot runtime state, suppression, Config defaults, tunnel health and auto-spawn decisions.
- [ ] The named checks pass: `npm test`, `npm run verify:worker`, `npm run check:issues`, `npm run lint`.
