# 10: Snapshot schema 10, production check, and state map

**What to build:** The snapshot schema advances from 9 to 10 for the `vpngate` source, auto slot state, suppression, new Config defaults and tunnel health. Older stored snapshots and config documents still load with defaults for every new field, and protocol contract fixtures match the new contract. The production check asserts schema 10 after deploy. The state map and snapshot/config documentation are updated for the `vpngate` source, ephemeral auto slot runtime state, suppression, new Config defaults, tunnel health and auto-spawn decisions.

**Blocked by:** 01 (VPN Gate exit source and identity contract), 02 (Configurable auto-spawn, total slot ceiling, and tunnel cap), 07 (VPN Gate exit liveness, refresh, refill, and inventory reporting), 08 (Auto slot runtime and seed-gated auto-spawn), 09 (Auto-slot operator controls and auto-spawn suppression)

**Status:** resolved

**Checks:** `npm test`, `npm run verify:worker`, `npm run check:issues`, `npm run lint`

- [x] Snapshot responses report schema 10 and carry the `vpngate` summaries, auto slot entries with auto markers, Config defaults and per-slot tunnel health fields.
- [x] Stored older snapshot and config documents load with defaults for every new field, and protocol contract fixtures describe schema 10.
- [x] The production check expects schema 10 after deploy.
- [x] The state map and related docs describe the new source, ephemeral auto slot runtime state, suppression, Config defaults, tunnel health and auto-spawn decisions.
- [x] The named checks pass: `npm test`, `npm run verify:worker`, `npm run check:issues`, `npm run lint`.

## Comments

- Branch: `vpngate/10-snapshot-schema-10-state-map`
- Commit: `e43a55a1` (bumps `SNAPSHOT_SCHEMA` to 10 and mirrors it in the lease client, adds the schema-10 contract snapshot fixture, updates schema expectations and production-check validation for config defaults, effective settings, auto markers and tunnel health, refreshes README/state-map/glossary/live-run docs)
- Checks: `npm test` passed (1324 tests), `npm run lint` passed, `npm run check:issues` passed, `npm run verify:worker` passed (128 checks).
- TDD: the schema-10 protocol and PoolObject assertions failed before the constant bump (observed `9` vs expected `10`) and passed after; the legacy stored-document test proves defaults for every schema-10 field.
- Merge: `vpngate-integration` tip `8dfd9163` was unchanged and already merged.
