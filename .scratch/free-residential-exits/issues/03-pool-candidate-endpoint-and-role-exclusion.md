# 03: Pool candidate endpoint and two-way egress versus lease exclusion

**What to build:** The Pool serves an authenticated candidate endpoint for exit-fill that returns US consumer-ASN proxy records from memory, with credentials returned only to the authenticated Runner from server-side storage exactly like the sweep candidate endpoint. Candidates exclude cooling records, any running Slot's Tuxler egress, the requesting Runner's own egress, and proxies under an active Lease. Egress and lease roles are mutually exclusive in both directions: a free proxy serving as a running Slot's Tuxler egress is excluded from leasing and exit-fill registration, and a free proxy under an active Lease is excluded from sweep candidate selection and Runner egress selection. Exclusion clears when the egress Slot ends or rotates, or when the Lease ends or expires. Non-US free proxies remain usable for Tuxler login.

**Blocked by:** 01 (Source-labeled Exits, namespaced P2P identity, and read-only Cockpit labels)

**Status:** resolved

- [x] The authenticated candidate endpoint returns only US consumer-ASN records that are not cooling, not a running Slot's Tuxler egress, not the requesting Runner's own egress, and not under an active Lease; unauthenticated callers are refused.
- [x] Credentials appear only in the authenticated candidate response and never in the Snapshot, Cockpit, Leases, logs, or error messages.
- [x] A free proxy used as a running Slot's Tuxler egress is not offered for lease or exit-fill, and a proxy under an active consumer Lease is not selected for sweep use or Runner Tuxler egress; both exclusions clear after the Slot ends or rotates or the Lease ends or expires respectively.
- [x] A non-US free proxy is still selectable as Tuxler login egress.
- [x] The sweep login pass rule, pacing, and Bucket spending behavior are unchanged.
- [x] `npm test`, `npm run lint`, `npm run verify:worker`, and `npm run check:issues` pass.

## Comments

- Branch: `free-residential-exits/03-pool-candidate-endpoint-and-role-exclusion`.
- Commit: `01b5e764`.
- Checks passed: `npm run check:issues`, `npm run lint`, `npm test`, `npm run web:build`, `npm run verify:worker`, `npm run preflight`.
