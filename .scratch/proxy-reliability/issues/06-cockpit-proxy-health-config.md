# 06: Cockpit Config editor edits proxy health settings and shows the summary

**What to build:** The cockpit Config editor gains a Proxy health section with editable fields for the `PoolConfig` `proxies` block. The operator can view and change the settings, save them with validation feedback, and see the credential-free proxy health summary from the Snapshot. Invalid input is rejected before saving and a valid save updates the Pool config. The section carries the test IDs `config-proxy-health` and `config-proxy-health-summary`, and the existing Destinations and Config editor behavior remain intact.

**Blocked by:** 02

**Status:** resolved

- [x] The Config editor shows a Proxy health section identified by `config-proxy-health` with editable fields for every `proxies` setting and their current values.
- [x] Saving valid proxy health values persists them through the config save path and shows the existing saved feedback.
- [x] Invalid proxy health values show validation feedback and are not saved.
- [x] The summary identified by `config-proxy-health-summary` shows known-good, cooling, and total counts from the Snapshot without proxy credentials or full proxy URLs.
- [x] The Slots, Exits, and Config Destinations and the existing Config editor fields still work.
- [x] Web component tests, `npm test`, `npm run lint`, and the Astryx doctor on built web output pass.


## Comments

- 2026-12-22: Implemented on branch `proxy-reliability/06-cockpit-proxy-health-config` at `7c943356`, merged into `proxy-reliability-integration`. Added the Proxy health Config editor section with all proxies fields, validation, summary counts and records, and proxy settings in ConfigWrite. Checks: `npm test` (1061 pass), `npm run lint`, `npm run web:build` and `astryx doctor --built dist` passed.
