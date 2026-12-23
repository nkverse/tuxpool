# Free residential exits as a labeled second source in the Pool

**Status:** ready-for-agent

## Problem Statement

As the tuxpool operator, I already use free open-source proxy lists during the proxy sweep to work around Tuxler's hosting ban on GitHub-hosted Runner egress. Some of those free proxies are US residential or P2P residential IPs, and they appear to live longer than Tuxler Exit sessions. Today they are only ever used as the Runner's egress to Tuxler: once a Slot holds a Bucket and its Exits, those US residential proxies sit unused and cannot be leased by a Consumer even though they are already reachable, already validated as residential, and already remembered by the Pool's proxy health memory.

The operator explicitly asked for those P2P residential IPs to be added to the Pool so their US capacity can be used instead of wasted, and suggested that Pool proxies be labeled by their source because Tuxler Exits and P2P residential proxies behave differently. The previous proxy reliability spec put peer-to-peer integration out of scope; this spec records the operator's request and brings US P2P residential proxies into the Pool as leasable Exits. Today the Exit model has no source field, the Pool cannot tell a Tuxler Exit from a free residential proxy, the Runner has no step to validate or register free proxies as Exits, and the Cockpit and Snapshot cannot show where an Exit came from or compare lifetimes by source.

## Solution

Add a second Exit source, `p2p-residential`, alongside the existing `tuxler` source. Every Exit carries a `source` label, and the Pool, Snapshot, Cockpit, and Lease metadata show that label read-only. The Runner keeps using any free proxy, US or not, as its Tuxler login egress as today, but after its Tuxler build it also runs an exit-fill step: it asks the Pool's proxy health memory for US consumer-ASN candidates, falls back to the same five open-source feeds when needed, proves each candidate works as a US residential Exit through the proxy, and registers passing ones on its own Slot Gateway. P2P residential Exits are held by the Slot that validated them, count as leasable supply everywhere leasable Exits count, cost no Tuxler Changes, use the same probe-based liveness and lease-lost rules as Tuxler Exits, and are treated equally with Tuxler Exits during lease allocation with no source preference. A proxy cannot be both a Slot's Tuxler egress and a leased Exit at the same time in either direction, and the Pool records per-source live counts and observed lifetimes so the operator can verify whether P2P residential Exits really outlive Tuxler Exits.

## User Stories

1. As the tuxpool operator, I want the Pool to record my request to add US P2P residential IPs as leasable Exits, so that the decision and its rationale are written down in the project tracker.
2. As the tuxpool operator, I want free US residential proxies discovered by the sweep to become leasable Pool Exits instead of sitting idle as Runner egress only, so that their capacity is not wasted.
3. As the tuxpool operator, I want every Exit to carry a `source` label of `tuxler` or `p2p-residential`, so that I can tell where an Exit came from everywhere it is shown.
4. As the tuxpool operator, I want the free-feed name kept as secondary attribution for a `p2p-residential` Exit, so that I can see which list supplied it without adding a second label vocabulary.
5. As the tuxpool operator, I want the source label shown on Exits in the Exits Destination and the Slot Inspector, so that I can inspect the Pool without opening logs.
6. As the tuxpool operator, I want the source label carried read-only in the Snapshot and in Lease metadata, so that downstream views know the source without changing consumer selection behavior.
7. As the tuxpool operator, I want any free proxy, US or not, still usable for Tuxler login, so that fixing the hosting ban does not regress.
8. As the tuxpool operator, I want only US Exits promoted to the leaseable Pool, so that the Pool respects its US-only exit constraint.
9. As the tuxpool operator, I want the Runner to reuse the same open-source feeds and proxy health memory that the sweep already uses, so that no new proxy source system is introduced.
10. As the tuxpool operator, I want the exit-fill step to ask Pool proxy memory first and fall back to fetching the same feeds, so that known-good US residential candidates are reused before fresh feeds are scanned.
11. As the tuxpool operator, I want known-good, cooling, in-use, and already-leased proxies excluded from exit-fill candidates, so that dead or busy proxies are not probed or registered again.
12. As the tuxpool operator, I want credentialed free proxies accepted with credentials kept server-side only, so that they can be used without ever leaking credentials into logs, the Snapshot, the Cockpit, or Leases.
13. As the tuxpool operator, I want both SOCKS5 and HTTP CONNECT free proxies accepted as upstreams, so that HTTP-only feeds can contribute residential Exits.
14. As the tuxpool operator, I want a candidate proven by an active exit-IP echo through the proxy, so that its exit IP and US country are verified rather than trusted from feed metadata.
15. As the tuxpool operator, I want a candidate rejected unless its echoed exit IP differs from the Runner's own egress IP and from every Tuxler Exit IP the Slot holds, so that duplicate addresses are not presented as new Exits.
16. As the tuxpool operator, I want a candidate rejected unless the registry places its exit IP in the US and classifies its ASN as consumer residential, so that hosting and non-US free proxies are not leased.
17. As the tuxpool operator, I want the exit-fill step to start after the Tuxler build and not delay the Slot reporting Holding, so that slow free-proxy qualification never delays Tuxler lease supply.
18. As the tuxpool operator, I want free residential Exits to appear on the Slot Gateway as they pass qualification, so that leases can start using them immediately within the same Cycle.
19. As the tuxpool operator, I want free residential Exits to have no fixed per-Slot cap, bounded only by a 5-minute time-box per fill or refill pass at concurrency 8, so that all qualifying US capacity found in budget can be used.
20. As the tuxpool operator, I want the fill and refill budgeting expressed like sweep constants with environment overrides rather than PoolConfig fields, so that tuning stays in the same operational surface as the sweep.
21. As the tuxpool operator, I want free residential Exits judged dead by the same liveness prober cadence and two-consecutive-failure rule as Tuxler Exits, so that there is one death rule across sources.
22. As the tuxpool operator, I want a dead free residential Exit to end its Leases with lease-lost and be replaced by a refill pass while the Slot holds, so that supply recovers without spending Tuxler Changes.
23. As the tuxpool operator, I want each refill pass to have its own 5-minute box and concurrency 8 and to check memory before feeds, so that refill behavior matches initial fill behavior.
24. As the tuxpool operator, I want a free proxy currently serving as a running Slot's Tuxler egress excluded from leasing, so that consumer traffic cannot burn the login egress a Slot depends on.
25. As the tuxpool operator, I want a free proxy under an active consumer Lease excluded from being selected as Tuxler login egress, so that the exclusion works in both directions and ends when the Lease ends.
26. As the tuxpool operator, I want leases to treat Tuxler and P2P residential Exits equally with no source preference, so that long-lived free Exits are simply not wasted while Tuxler Exits remain first-class supply.
27. As the tuxpool operator, I want P2P residential Exits to hold namespaced exit identities so they cannot collide with Tuxler Exit `ip:port` identities in tokens, routes, or dial maps.
28. As the tuxpool operator, I want P2P residential Exits to count as leasable Exits in Snapshot and Cockpit supply totals, demand-gated growth checks, and the Runner's rotation shape gate, so that leasable counts mean one thing everywhere.
29. As the tuxpool operator, I want P2P residential Exits to cost no Tuxler Changes and leave Bucket Allowance and spent-bucket accounting untouched, so that free capacity does not distort Tuxler quota measures.
30. As the tuxpool operator, I want a Slot that ends to take its held P2P residential Exits with it and end their Leases, so that ownership matches the Slot-held Exit model.
31. As the tuxpool operator, I want the Snapshot and Cockpit to show per-source live Exit counts and the average observed lifetime per source with a sample count, so that I can compare sources at a glance.
32. As the tuxpool operator, I want the measured per-source lifetime comparison recorded in the project measurements document after live runs, so that my guess that P2P residential Exits live longer than Tuxler Exits is proven or corrected with data.
33. As the tuxpool consumer, I want to keep dialing the stable endpoint with the same Lease token flow and simply receive a valid source label, so that my client needs no source-selection feature.
34. As the tuxpool consumer, I want the additive source fields to tolerate older and newer schema versions cleanly, so that deploy order does not break leases.
35. As a developer, I want the sweep's login-only pass rule, pacing, and Bucket spending unchanged, so that this feature adds exits without touching how Tuxler supply is bought.
36. As a developer, I want the source label and lifetimes defined in the shared protocol contract, so that Pool edge, Runner, Cockpit, and Lease client stay in agreement.

## Implementation Decisions

### Source vocabulary and identity

- Every Exit gains a `source` field with exactly two values: `tuxler` and `p2p-residential`. A `p2p-residential` Exit also carries the free feed registry name as secondary attribution when known (stormsia, monosans, proxyscrape, proxy-monster, iplocate, or an operator override name). The source label is read-only for Consumers.
- A `p2p-residential` Exit identity is namespaced as `p2p:<protocol>:<host>:<port>` and the credential-free key excludes credentials. Tuxler Exit identities keep their existing `ip:port` form. The namespace prevents collisions in lease tokens, route tables, and dialer maps.
- The shared protocol contract adds the source and attribution fields to Snapshot exits, Lease metadata, and the proxy health summary, and bumps the snapshot schema version under the existing contract rules. Older stored configs and snapshots load with defaults; Consumers must tolerate the additive fields.

### Free residential discovery and qualification

- The Runner gains an exit-fill step that runs after the Tuxler build completes. It starts in the background without blocking the Slot from reporting Holding or from serving Tuxler Exits, and registers passing Exits on the Slot Gateway as they qualify.
- Candidate ordering is Pool proxy memory first through an authenticated Pool endpoint: US consumer-ASN proxy records that are not cooling, not currently a running Slot's Tuxler egress, not the requesting Runner's own egress, and not under an active Lease. Credentials are returned only to the authenticated Runner from server-side storage, exactly like the existing sweep candidate endpoint. If memory yields nothing or the time-box still has budget, the Runner falls back to fetching and ranking the same five open-source feeds in-process using the existing sweep feed, normalisation, ranking, and 2:1 protocol interleave code.
- A candidate qualifies as a US P2P residential Exit when it is SOCKS5 or HTTP CONNECT reachable, a CONNECT probe through it reaches the existing IP-echo endpoints, the echoed exit IP differs from the Runner's own egress IP and from every Tuxler Exit IP the Slot holds, the echoed country and the routing registry country both say US, and the ASN class is consumer residential. Country proof reuses the existing echo endpoints and registry lookup rather than adding a new geo service, and the qualification rules mirror the existing US consumer Exit validation.
- Fill and refill passes share one budget shape: no fixed Exit cap, a 5-minute time-box per pass, concurrency 8, and the existing sweep-style per-probe limits. These are script constants with environment overrides like the sweep, not `PoolConfig` fields. A pass stops when the time-box expires or candidates are exhausted.

### Slot ownership, Gateway dialing, and exclusion

- A `p2p-residential` Exit is held by the Slot whose Runner qualified it. The Slot Gateway dials the free proxy upstream using the existing per-Exit dialer mechanism, so Consumers still connect to the stable endpoint with the normal Lease token and the Gateway enforces token auth exactly as for Tuxler Exits.
- A `p2p-residential` Exit ends when its Slot stops, is removed, or rotates, and when its liveness probe fails twice. All its Leases end with lease-lost under the existing lease-lost path. Proxy health memory survives across Cycles so the next Slot can reuse the proxy.
- Egress and lease roles are mutually exclusive in both directions. A proxy currently serving as any running Slot's Tuxler egress is excluded from leasing and exit-fill registration. A proxy under an active consumer Lease is excluded from sweep selection and Runner egress selection. The exclusion clears when the egress Slot ends or rotates or when the Lease ends or expires.

### Liveness, refill, selection, and counts

- `p2p-residential` Exits use the same liveness prober interval and two-consecutive-failures death rule as Tuxler Exits. While a Slot holds, a refill pass with its own 5-minute box and concurrency 8 probes Pool memory first and then feeds, and registers new passes up to candidate exhaustion with no fixed cap.
- Lease allocation treats both sources equally through the existing country and Demand filters with no source preference. Lease metadata includes the source label read-only; Consumers cannot request or filter by source.
- `p2p-residential` Exits count as leasable Exits everywhere leasable Exits count: Snapshot and Cockpit supply totals, demand-gated growth checks, and the Runner's rotation and shape gate. They cost no Tuxler Changes and do not affect Bucket Allowance, spent-bucket checks, or Tuxler change accounting.

### Lifetime evidence and Cockpit

- Proxy health memory records born and died timestamps per Exit source, and the Pool Snapshot carries per-source live Exit counts, average observed lifetime from born to died, and total observed lifetime sample count.
- The Cockpit Exits Destination and Slot Inspector show a `tuxler` or `p2p-residential` tag with feed name as secondary text. The Cockpit summary shows a compact per-source row with live count and average observed lifetime. No new Destination and no source filter are added.
- After live runs, the observed per-source lifetime comparison is recorded in the project measurements document to confirm or correct the operator's hypothesis that P2P residential Exits live longer than Tuxler Exits.

## Testing Decisions

- Good tests assert externally observable behavior through existing seams: a Lease issued and dialed through the gateway, a Snapshot field, an HTTP/cockpit-visible label, or a Runner report and registration. Internal call counts, module shapes, and private fields are not asserted.
- Extend the existing Runner FakeRelay suite with an injectable Pool candidate client, feeds, echo, and registry lookup to prove the exit-fill step runs after build without delaying Holding, qualifies only verified US consumer residential candidates, registers passes on the Slot Gateway, counts them as leasable, blocks double duty in both directions, and refills after death using the pass budget.
- Extend the existing gateway and SOCKS test seam with a fake upstream SOCKS5 and HTTP proxy to prove a `p2p-residential` Lease dials the upstream proxy through the stable endpoint, works with credentials, and ends lease-lost when the Slot ends or the probe declares the Exit dead.
- Extend the existing PoolObject fake-environment suite and the local workerd verification seam to prove Snapshot exits and Leases carry `source`, candidate endpoints return credentialed records only to authenticated callers, proxy memory excludes egress and leased proxies in both directions, namespaced IDs do not collide, and per-source counts and average lifetime update as Exits are born and die.
- Extend the existing web component tests and browser acceptance scenario to prove the Exits Destination and Slot Inspector show source tags and the Cockpit shows per-source live counts and average lifetime.
- Extend the protocol package tests for the additive source fields, namespaced identity parsing, schema bump compatibility, and older snapshot tolerance.
- Named checks: `npm run check:issues`, `npm run lint`, `npm test`, `npm run verify:worker`, `npm run e2e:browser`, and the Astryx doctor on built web output for any web change, plus `npm run prod:check` after deploy. The live per-source lifetime comparison is an operational measurement recorded in the measurements document, not an automated test.

## Out of Scope

- Paid residential or VPN proxy providers, paid Tuxler or premium plans, and Tor integration.
- Discovering or building a new P2P residential proxy network or feed beyond the existing five open-source feeds and operator feed overrides.
- Promoting non-US free proxies as leasable Exits; any free proxy may still be used for Tuxler login.
- Consumer-side source selection, filtering, or demand by source, and any cpaa behavior change beyond tolerating additive fields.
- Pool-owned free Exits that outlive the Slot that validated them; P2P residential Exits remain Slot-held and end with the Slot.
- Fixed per-Slot caps on free Exits or PoolConfig fields for exit-fill budget.
- A new Cockpit Destination or a source filter control.
- Changing the sweep's login pass rule, Tuxler Change pacing, Bucket Allowance semantics, tree depth, or rotation timing rules.

## Further Notes

- The operator's request is recorded here: add the freely obtained US residential and P2P residential IPs already seen during proxy sweep work to the Pool so they can be leased instead of wasted, label Pool Exits by source, and use the free residential proxies as one of the ways the Tuxler hosting ban was worked around.
- The operator's belief that P2P residential IPs live longer than Tuxler Exits is explicitly a hypothesis to measure, not an assumption baked into selection. Leases treat sources equally until data says otherwise.
- The earlier proxy reliability spec listed peer-to-peer integration as out of scope. This spec narrows that boundary to US P2P residential Exits from the existing feeds while leaving the sweep's Tuxler login flow unchanged.
