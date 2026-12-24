# 01: VPN Gate exit source and identity contract

**What to build:** The Pool, protocol, proxy memory and Cockpit treat `vpngate` as a first-class Exit source. A VPN Gate exit is identified by `vpngate:<HostName>`, independent of its local tunnel port, and legacy stored records still load. The Pool accepts valid VPN Gate records, rejects malformed identities, leases them through the existing contract with source `vpngate`, applies the global duplicate-IP rule across all sources, records VPN Gate lifetime, verdicts and registration history, includes `vpngate` in per-source summaries, and never offers a VPN Gate node to another runner as a dialable proxy candidate. The Cockpit shows the `vpngate` source tag and its per-source counts.

**Blocked by:** None (can start immediately)

**Status:** resolved

**Checks:** `npm test`, `npm run verify:worker`, `npm run e2e:browser`

- [x] Protocol accepts `vpngate` as an Exit source, `vpngate:<HostName>` round-trips as the Exit identity and as the credential-free proxy key, a changing local tunnel port never changes identity or dedupe, and legacy records without a source still load as before.
- [x] Pool registration accepts a valid VPN Gate record and rejects a malformed identity; a registered VPN Gate Exit is leasable and its Lease carries source `vpngate`; an echoed IP already held by Tuxler, P2P or another VPN Gate record is rejected as a duplicate.
- [x] Exit lifetime, proxy memory and snapshot per-source summaries include `vpngate`, and proxy candidate responses never include a VPN Gate record as a dialable proxy.
- [x] Cockpit Exits show the `vpngate` tag at `exit-source-<address>` and the Slots summary shows `totals-source-vpngate` with its live count.
- [x] The named checks pass: `npm test`, `npm run verify:worker`, `npm run e2e:browser`.

## Comments

- Branch: `vpngate/01-vpngate-exit-source-identity`
- Commit: `dffe8578ed596c98261a39cb6c06c6151907a61c` (merged `vpngate-integration` at `cd2c1abe` in merge commit `41a2fb09`)
- Checks: `npm test` pass (1240 tests), `npm run lint` pass, `npm run verify:worker` pass (124 checks), `npm run e2e:browser` pass, `npm run check:issues` pass, Astryx doctor source pass (24 pass, 0 fail), Astryx doctor built pass (26 pass, 0 fail).
