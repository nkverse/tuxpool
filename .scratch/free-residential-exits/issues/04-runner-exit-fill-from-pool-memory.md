# 04: Runner exit-fill from Pool memory to leasable P2P Exits on the Slot Gateway

**What to build:** After the Tuxler build completes, a background exit-fill pass asks Pool memory for US consumer-ASN candidates without delaying the Slot from reporting Holding or serving Tuxler Exits. A candidate qualifies as a US P2P residential Exit only when it is SOCKS5 or HTTP CONNECT reachable, a CONNECT probe through it reaches the existing IP-echo endpoints, its echoed exit IP differs from the Runner's own egress and from every Tuxler Exit IP the Slot holds, the echoed country and routing registry country both say US, and its ASN class is consumer residential. Passing Exits register on the Slot Gateway as they qualify, dial their free proxy upstream through the existing per-Exit dialer path, and are leasable immediately through the stable endpoint with the normal Lease token flow and read-only source metadata. Credentials stay server-side. Fill uses sweep-style script constants with environment overrides, no fixed per-Slot cap, a 5-minute time box, and concurrency 8. When its Slot stops, is removed, or rotates, its held P2P Exits end and their Leases end with lease-lost.

**Blocked by:** 01 (Source-labeled Exits, namespaced P2P identity, and read-only Cockpit labels), 02 (Per-source Exit lifetime evidence in proxy memory, Snapshot, and Cockpit), 03 (Pool candidate endpoint and two-way egress versus lease exclusion)

**Status:** resolved

- [x] An injected candidate that passes every qualification rule appears as a `p2p-residential` Exit on the Slot Gateway and in the Snapshot, is leasable in the same Cycle, and a Lease dials the upstream proxy through the stable endpoint with a valid token and source metadata.
- [x] A candidate failing reachability, echo country, registry country, ASN class, own-egress IP equality, or Tuxler Exit IP duplication is rejected and never registered.
- [x] Both SOCKS5 and HTTP CONNECT credentialed upstreams qualify and dial, while credentials never appear in logs, the Snapshot, the Cockpit, or Leases.
- [x] The exit-fill pass starts after the Tuxler build without delaying the Holding report or Tuxler lease serving, and Exits appear as they pass rather than only when the pass ends.
- [x] The pass stops at the 5-minute time box or candidate exhaustion, runs at concurrency 8, has no fixed per-Slot cap, and its budget constants are script-level with environment overrides rather than PoolConfig fields.
- [x] Slot stop, removal, or rotation ends held P2P Exits and ends their Leases with lease-lost; proxy health memory survives the Cycle.
- [x] `npm test` including the Runner FakeRelay and Gateway/SOCKS suites, `npm run lint`, and `npm run verify:worker` pass.

## Comments

- Branch: `free-residential-exits/04-runner-exit-fill-from-pool-memory`.
- Commit: `a3ea4190`.
- Checks passed: `npm run check:issues`, `npm run lint`, `npm test`, `npm run web:build`, `npm run verify:worker`, `npm run preflight`.
