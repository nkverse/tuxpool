# 06: VPN Gate US exits: qualify, register, dial, and lease

**What to build:** Each runner fetches and ranks the VPN Gate list, opens one tunnel per eligible US node up to its exit share of the effective tunnel cap, and qualifies each node before leasing. A node must have a working local SOCKS endpoint, an echo showing a US IP, an IP that is neither the runner's own direct egress nor an already held Tuxler IP, and a routing-registry classification as a US consumer ASN. A passing node is registered as an Exit with source `vpngate`, identity `vpngate:<HostName>`, protocol `socks5` for its local proxy dial and the echoed node IP as its IP; only then is it leasable. VPN Gate US candidates are offered ahead of existing P2P candidates, while Pool proxy memory and sweep feeds continue contributing alongside without a fixed exit total cap and existing P2P behaviour stays unchanged. The Gateway dials a VPN Gate Exit through the runner's local SOCKS proxy keyed by its `vpngate:<HostName>` identity, and Leases carry source `vpngate`. Duplicate IP rejection stays global, and the Slot's egress node is never opened as or leased from an exit tunnel while that Slot runs.

**Blocked by:** 01 (VPN Gate exit source and identity contract), 02 (Configurable auto-spawn, total slot ceiling, and tunnel cap), 03 (VPN Gate provider list client and ranking), 04 (VPN tunnel supervisor runtime), 05 (VPN Gate egress selection and fixed-cycle egress)

**Status:** resolved

**Checks:** `npm test`, `npm run verify:worker`

- [x] Eligible US nodes are ranked by quality, each opens one tunnel up to the exit share of the cap, and the Slot's active egress node is never registered as an exit.
- [x] Each qualification failure (no local SOCKS, non-US echo, direct or held Tuxler IP, hostile or unclassifiable ASN) prevents registration with a named verdict; a passing node is registered with the `vpngate` source and hostname identity and becomes leasable.
- [x] A VPN Gate candidate whose echoed IP is already held by Tuxler, P2P or another VPN Gate Exit is rejected as a duplicate.
- [x] VPN Gate candidates are attempted before P2P candidates while Pool proxy memory and sweep feeds still contribute in the same fill path, and existing P2P fill tests remain unchanged.
- [x] A consumer Lease on a VPN Gate Exit works through the Gateway using the `vpngate:<HostName>` dial entry and shows source `vpngate`.
- [x] The named checks pass: `npm test`, `npm run verify:worker`.

## Comments

- Branch: `vpngate/06-vpngate-us-exits-qualify-register-dial-lease`
- Commit: `7de6021d` (VPN Gate US exit pass, qualification/verdicts, registration, Gateway dial map, duplicate/egress guards, runner wiring and tests)
- Checks: `npm test` passed (1294 tests), `npm run lint` passed, `npm run verify:worker` passed (124 checks), `npm run check:issues` passed.
