# VPN Gate provider for egress and US exits

**Status:** ready-for-agent

## Problem Statement

Tuxpool's exits and Tuxler egress depend today on Tuxler's own allowances and on free P2P
proxy feeds whose addresses die quickly and whose quality varies. The operator wants a
better free source of residential addresses so that cycles get more Tuxler allowances
without burning the existing accounts, and so that additional US exits reach the Pool
without waiting on Tuxler.

VPN Gate provides residential volunteer VPN nodes worldwide, but it is not a proxy feed. It
publishes VPN configuration records, mostly OpenVPN configurations, with no SOCKS or HTTP
endpoints. At the live snapshot on 2026-12-23 19:59 UTC it listed 96 active relays and only
1 US relay, a Frontier residential address. A relay is reachable only by opening a VPN
tunnel to it and exposing a local proxy inside that tunnel. Using it safely therefore needs
a tunnel supervisor inside each Slot, a new Exit source, a cap on tunnels per Slot, and a
way to scale Slots horizontally without wasting the scarce US nodes.

The operator also wants the existing P2P feeds and Tuxler behavior kept: VPN Gate is the
first choice, never a hard dependency, and every source should still contribute exits when
it can.

## Solution

Add VPN Gate as the preferred free provider for two roles: Tuxler egress and US pool exits.

Each Slot owns a tunnel supervisor. Before logging in to Tuxler, the supervisor selects a
non-US VPN Gate node, opens an OpenVPN tunnel in an isolated network namespace, exposes a
local SOCKS5 proxy from that tunnel, and runs the existing login-only fresh-bucket probe
through it. If no non-US node works, it may fall back to a US node, then to the existing
sweep feeds. The chosen egress node is fixed for the whole cycle; tunnel loss or login
rejection ends the cycle instead of switching egress under held exits.

US VPN Gate nodes become a new exit source, `vpngate`, with identity `vpngate:<HostName>`.
Each runner fetches the VPN Gate list itself, ranks US nodes by quality, and opens one
OpenVPN tunnel and local SOCKS5 proxy per node up to the per-slot tunnel cap. Every node
must pass the existing echo and US consumer-ASN proof before it can be leased. VPN Gate
candidates are tried ahead of existing P2P candidates, while P2P proxy memory and sweep
feeds keep filling alongside them.

A runner reports its VPN Gate inventory summary so the Pool can auto-spawn ephemeral
`auto-<n>` Slots when eligible US nodes exceed operator-declared Slot capacity. Auto slots
are marked in the cockpit, controllable, drain gracefully when supply shrinks, and stay
within a configurable ceiling of 8 total concurrent slots. Operator stop or drain of an auto
slot suppresses auto-spawn until the operator toggles auto-spawn or changes the ceiling.

The cockpit shows `vpngate` exit tags and per-source counts, Slot Inspector tunnel health,
and Config controls for auto-spawn and the tunnel cap. Existing providers remain fallback
and co-supply, so a VPN Gate outage, missing privileges, or empty US inventory degrades to
today's behavior rather than blocking the Pool.

## User Stories

1. As a tuxpool operator, I want VPN Gate egress tried before existing sweep feeds, so that
   fresh residential addresses give Tuxler cycles more allowances.
2. As a tuxpool operator, I want existing sweep providers kept as fallback, so that a VPN
   Gate outage or missing tunnel privileges never stops a Slot from starting.
3. As a tuxpool operator, I want egress selection to reserve US VPN Gate nodes for exits, so
   that the scarce US supply is not consumed as a login proxy.
4. As a tuxpool operator, I want egress to fall back to a US VPN Gate node only when no
   non-US node passes, and then to existing sweep feeds, so that fallback is ordered and
   predictable.
5. As a tuxpool operator, I want a VPN Gate egress candidate to pass the same login-only
   fresh-bucket check as a sweep candidate, so that it cannot spend a Change before there is
   usable allowance.
6. As a tuxpool operator, I want the selected egress node fixed for the whole cycle, so
   that held Roots, Children, and Leases stay bound to one Bucket.
7. As a tuxpool operator, I want egress tunnel loss or Tuxler rejection to end the cycle, so
   that the Pool starts a fresh Slot instead of changing the Bucket under held exits.
8. As a tuxpool operator, I want an egress node excluded from leasing and exit-fill while
   its Slot runs, so that the login proxy never becomes a consumer exit at the same time.
9. As a tuxpool operator, I want US VPN Gate nodes exposed as exits with source `vpngate`,
   so that I can tell tunnel-backed exits apart from Tuxler and P2P exits.
10. As a tuxpool operator, I want each VPN Gate exit identified by its node hostname, not by
    a local tunnel port, so that identity and dedupe survive tunnel restarts and local port
    changes.
11. As a tuxpool operator, I want every VPN Gate exit proved through the echo and US
    consumer-ASN checks before leasing, so that a dead, mislocated, or hosting-ASN node never
    reaches a consumer.
12. As a tuxpool operator, I want VPN Gate exits ranked ahead of existing P2P exits in
    exit-fill, so that better residential supply is used first.
13. As a tuxpool operator, I want P2P proxy memory and sweep feeds to keep working alongside
    VPN Gate, so that all existing sources still provide exits and neither source blocks the
    other.
14. As a tuxpool operator, I want every eligible US VPN Gate node tunneled up to the
    per-slot cap, so that no available US node is left unused when capacity exists.
15. As a tuxpool operator, I want one OpenVPN tunnel per VPN Gate node with a local SOCKS5
    proxy in its own network namespace, so that tunnels are isolated and one failure cannot
    hijack the runner route.
16. As a tuxpool operator, I want at most 32 VPN tunnels open per Slot, including one
    reserved for VPN Gate egress, so that one runner keeps bounded process, cleanup, and
    bandwidth load.
17. As a tuxpool operator, I want the tunnel cap editable in Config with an environment
    override, so that I can tune it without a code change.
18. As a tuxpool operator, I want the VPN Gate list refreshed at cycle start, on exit
    death/refill, and about every five minutes during the hold, so that newly listed US nodes
    are picked up and vanished nodes are retired.
19. As a tuxpool operator, I want dead VPN Gate exits retired and replaced from the next
    eligible node, so that the Pool heals without waiting for a new cycle.
20. As a tuxpool operator, I want VPN Gate candidates fetched by each runner and not served
    from Pool proxy memory as dialable proxies, so that another runner never tries to dial a
    node-local SOCKS port that only exists on one runner.
21. As a tuxpool operator, I want Pool proxy memory to record VPN Gate lifetime, verdicts,
    and registration history, so that quality and lifetime remain measurable.
22. As a tuxpool operator, I want the snapshot schema bumped for the new source, auto slots,
    and tunnel health, so that a release proves the live object is on the new contract.
23. As a tuxpool operator, I want `vpngate` shown in exit tags and per-source summary counts,
    so that I can see how much supply comes from VPN Gate.
24. As a tuxpool operator, I want the Slot Inspector to show egress node, active US exit
    tunnels, last list refresh, and online US count, so that I can diagnose tunnel and
    provider state from the cockpit.
25. As a tuxpool operator, I want Config to expose auto-spawn enabled, total slot ceiling,
    and per-slot VPN tunnel cap, so that I can adjust capacity without editing code.
26. As a tuxpool operator, I want a running declared Slot to seed auto-spawn, so that no
    runner starts auto slots without a real inventory report.
27. As a tuxpool operator, I want auto-spawn driven by runner-reported eligible US node
    count, so that each runner still owns its provider fetch and the Pool scales from one
    observed inventory.
28. As a tuxpool operator, I want auto slots computed from eligible US nodes and the per-slot
    cap, so that scaling matches the supply model.
29. As a tuxpool operator, I want operator-declared slots to reserve capacity even when
    stopped, so that stopping a declared Slot is respected rather than replaced by an auto
    slot.
30. As a tuxpool operator, I want the auto-spawn ceiling to count declared and auto slots
    together and default to 8, so that the Free plan's 20 concurrent jobs leave headroom for
    CI, supervisor, and other workflows.
31. As a tuxpool operator, I want auto slots named `auto-0`, `auto-1`, and so on, marked as
    auto in the Slots table, and not persisted in operator config inventory, so that
    ephemeral capacity is distinct from declared capacity.
32. As a tuxpool operator, I want auto slots controllable like any Slot while alive, so that
    I can rotate, drain, or stop them when needed.
33. As a tuxpool operator, I want stopping or draining an auto slot to remove it and suppress
    immediate recreation, so that auto-spawn never fights my decision.
34. As a tuxpool operator, I want toggling auto-spawn off and on or changing the ceiling to
    clear suppression, so that I can resume scaling without a new command.
35. As a tuxpool operator, I want disabling auto-spawn or losing the seed Slot to drain
    existing auto slots gracefully, so that Pool capacity never outlives my intent.
36. As a tuxpool operator, I want surplus auto slots drained before removal, so that live
    Leases and holds finish and no consumer Lease is broken.
37. As a tuxpool operator, I want auto slot creation and removal reflected in the live
    snapshot, so that all cockpit clients see one authoritative capacity state.
38. As a consumer, I want a Lease on a VPN Gate exit to work through the Gateway like any
    other Exit, so that consumers need no VPN Gate-specific code.
39. As a consumer, I want a Lease on a VPN Gate exit to receive `lease-lost` when the tunnel
    or node dies, so that my code can retry safely.
40. As a developer, I want duplicate IP rejection to remain global across Tuxler, P2P, and
    VPN Gate, so that the Pool never hands out the same address from two sources.
41. As a developer, I want VPN Gate failure modes to fall back to existing egress and exit
    paths, so that a new provider cannot regress current availability.
42. As a developer, I want tunnel processes, namespaces, and temp configs cleaned up on exit
    and signals, so that a Slot leaves no leaked OpenVPN or proxy children.
43. As the operator, I want existing workflow secrets and environment handling preserved, so
    that adding the cap and inventory reporting does not expose tokens or credentials.
44. As the operator, I want a live `live-slot.yml` proof on a real ubuntu-latest runner, so
    that OpenVPN, namespace isolation, local SOCKS5, egress login, and cleanup are proven on
    the actual host type before release.
45. As the operator, I want existing Tuxler tree behavior, bucket accounting, pacing, and
    commands preserved, so that VPN Gate changes supply without changing the core protocol.

## Implementation Decisions

### Provider and live facts

- VPN Gate supplies a CSV list from its official API with a preamble line, a header line,
  and rows carrying hostname, IP, score, ping, speed, country code and name, session count,
  uptime, users, traffic, logging policy, operator, message, and a base64 OpenVPN
  configuration. The provider client validates rows, rejects malformed addresses or missing
  or undecodable configs, deduplicates by node hostname, and keeps the last good list when a
  fetch fails. It does not add an HTTP-transformed proxy endpoint or use SoftEther, L2TP, or
  SSTP.
- The live snapshot used for this design was 96 active relays and 1 US relay. The code never
  assumes a stable US count; it treats the list as churny and refreshes it per the cadence
  below.
- VPN Gate is accepted as a volunteer academic network for both roles with soft fallback:
  tunnel failure, fetch failure, missing OpenVPN or microsocks, missing sudo or tun device,
  or no passing candidate falls back to existing egress sweep and P2P exit-fill paths. The
  existing providers remain unchanged when VPN Gate is unavailable.

### Provider order and fallback

- Provider order is fixed in code: VPN Gate first, existing sweep feeds after. No config or
  cockpit control reorders providers in this feature; existing environment feed overrides
  for sweep feeds continue to work.
- For Tuxler egress, the candidate order is non-US VPN Gate nodes first, then US VPN Gate
  nodes only if no non-US node works, then existing sweep candidates. The non-US preference
  reserves scarce US nodes for the exit pool.
- For exit-fill, VPN Gate US candidates are offered before existing P2P candidates, then
  existing Pool proxy memory and sweep feeds continue to contribute without a fixed total
  exit cap. Existing P2P and Tuxler exits remain available and unchanged.
- Pool proxy memory keeps its role for public dialable proxies and verdicts. It records
  VPN Gate lifetime, verdicts, and registration history, and its source summaries include
  `vpngate`, but it never serves a VPN Gate node as a dialable proxy candidate to another
  runner.

### Egress selection and failure policy

- Egress selection moves into a runner-owned supervisor. The separate pre-run workflow step
  that exports `TUXLER_PROXY` is superseded or extended so the runner itself chooses VPN
  Gate or existing sweep egress before Tuxler login and retains cleanup ownership. Existing
  manual probe scripts may keep their current selection behavior.
- A VPN Gate egress candidate must pass the existing login-only Tuxler probe: login and
  account frames arrive, no `BANNED_IP_HOSTING` arrives through the settle window, `YOUR_IP`
  is not the runner's own direct egress, the bucket on that egress IP is fresh, and the
  proxy carries the required confirm connections. The probe spends no Change.
- Egress selection excludes running Slots' previous bucket egress IPs and active Lease
  identities from the Pool snapshot, including VPN Gate identities, so a spent or failed
  bucket is not reused and an actively leased exit is not used as login egress.
- The chosen egress node is fixed for the whole cycle. If the tunnel drops or Tuxler rejects
  the egress later in the cycle, the runner reports the cycle ending and the Pool dispatches
  a fresh Slot; there is no in-place egress switch or reconnect that changes the Bucket
  under held exits.
- The runner reports its egress identity as the credential-free VPN Gate node identity when
  VPN Gate is used, and as the existing proxy key when a sweep proxy is used. That identity
  participates in Pool egress exclusions and is never shared with an active Lease or
  exit-fill while the Slot runs.

### VPN tunnel runtime

- Each Slot owns one tunnel supervisor process inside the runner. It starts before Tuxler
  login for egress and is used concurrently for US exit tunnels. There is no cross-step
  daemon and no separate tunnel host.
- The runner installs OpenVPN and microsocks on demand on ubuntu-latest when missing. If
  installation, passwordless sudo, or the tun device is unavailable, VPN Gate is skipped and
  the existing egress and exit paths continue.
- Each VPN tunnel decodes its OpenVPN configuration into a per-tunnel temporary file, starts
  OpenVPN inside its own Linux network namespace, runs a local microsocks SOCKS5 proxy in
  that namespace, and publishes a loopback-only host-side SOCKS5 endpoint to the runner and
  Gateway. The host route and tunnel process are isolated from the runner's main network
  path.
- A tunnel is ready only when its local SOCKS5 endpoint accepts connections and the tunnel
  can carry a request through its node. Tunnel status, failures, and cleanup are reported to
  the Slot view.
- The tunnel supervisor enforces a per-slot cap of 32 simultaneous VPN tunnels, with one
  tunnel reserved for VPN Gate egress when used and at most 31 concurrent US VPN Gate exit
  tunnels. The effective cap comes from PoolConfig defaults, is environment-overridable for
  probes and local runs, and is reported with the Slot. A slot that uses a non-VPN egress
  still reserves the egress slot so auto-spawn capacity stays predictable.
- On exit, signal, timeout, or cycle end, the supervisor stops OpenVPN and microsocks
  children, removes temporary configs, and deletes each network namespace it created.

### Exit-fill, proof, and leasing

- At cycle start, on exit death/refill, and about every five minutes during the hold, each
  runner fetches and ranks the VPN Gate list. For US nodes it ranks by score descending,
  then ping ascending, then uptime descending, then hostname, and opens one tunnel per
  eligible US node until its cap is reached. No hard quality threshold is applied in this
  feature; quality is ranking only.
- A VPN Gate exit must pass the same qualification as a P2P exit: local proxy connect,
  echo through the tunnel shows a US IP, the IP is not the runner's own direct egress or an
  already held Tuxler IP, and the routing registry classifies the address as a US consumer
  ASN. Only then is it registered as an Exit and published as leasable.
- A registered VPN Gate exit has source `vpngate`, identity `vpngate:<HostName>`, protocol
  `socks5` for the local proxy dial, and the echoed node IP as its IP. The local tunnel port
  is a dial detail only and never part of identity or dedupe. Pool records accept the new
  source and do not require Tuxler relay, depth, or via fields for it.
- The Gateway's dial map includes VPN Gate exits through the runner's local SOCKS5 proxy,
  keyed by the `vpngate:<HostName>` identity. Leases, tokens, release, expiry, and
  `lease-lost` work through the same path as other exits, and the Lease source is `vpngate`.
- Existing held-exit liveness probing applies to VPN Gate exits. A dead tunnel retires and
  unregisters the Exit, records its death in lifetime memory, cools the candidate, loses
  any Lease with `lease-lost`, and triggers refill from the next eligible node.
- Duplicate IP rejection remains global across all sources: a VPN Gate node whose echoed IP
  is already held by Tuxler, P2P, or another VPN Gate record is rejected as a duplicate and
  is not registered.
- The runner reports a VPN Gate inventory summary to the Pool in its report/heartbeat:
  online US node count from the latest successful fetch, last successful refresh time,
  active US exit tunnel count, and egress node/status. A report older than 15 minutes is
  stale for scale-up decisions.

### Identity, schema, and snapshot

- The Exit source union gains `vpngate`, so sources are `tuxler`, `p2p-residential`, and
  `vpngate`. Exit lifetime samples, proxy memory views, Lease metadata, source summaries,
  and snapshot validation all accept the new source.
- Exit identity for VPN Gate is `vpngate:<HostName>`. The credential-free proxy key used for
  role exclusions and memory maps resolves to the same node identity so egress, lease, and
  exit-fill exclusions cannot collide across local tunnel ports.
- Stored documents from before this feature load with their existing defaults. New stored
  fields carry defaults for older snapshots and config documents.
- The snapshot schema is bumped from 9 to 10 to cover the new source, auto slots, Config
  defaults, and tunnel health. The production check asserts schema 10 after deploy.
- New snapshot data includes per-source summary counts for `vpngate`, auto slot entries with
  an auto marker, and per-slot tunnel health: egress VPN Gate node or fallback identity,
  active US exit tunnel count, last list refresh timestamp, and online US count.

### PoolConfig and dispatch inputs

- Pool defaults gain three operator-editable settings: auto-spawn enabled with default true,
  maximum total slots with default 8 and valid range 1 to 50, and per-slot VPN tunnel cap
  with default 32 and valid range 2 to 64. Existing stored configs without them load with
  these defaults.
- Environment variables override these settings for probes and local runs:
  `TUXPOOL_AUTO_SPAWN_ENABLED`, `TUXPOOL_AUTO_SPAWN_MAX_SLOTS`, and
  `TUXPOOL_VPN_TUNNEL_CAP`. Effective values and their source are visible to the runner and
  snapshot.
- The existing hard cap of 5 concurrent runners is replaced by the configured total slot
  ceiling so the default 8 total slots can actually run, while declared slot count remains
  bounded by the existing slot limit. Existing spawn-policy freshness and demand gates stay
  in force for ordinary Tuxler-driven dispatches. Auto-spawn capacity dispatches are
  governed by the auto-spawn rule and ceiling instead of Tuxler demand and fresh-yield
  gates, while the runner-minutes backstop still applies and paces dispatches when the daily
  ceiling is reached.
- Pool dispatch inputs and the slot workflow pass the effective tunnel cap to the runner so
  every runner enforces the same cap. Existing start params, secrets, and defaults flow is
  preserved.

### Auto-spawn and auto slots

- Auto-spawn is enabled by default. It activates only after at least one operator-declared
  Slot with running intent has registered and reported a fresh VPN Gate inventory summary.
  No seed report means no auto-spawn.
- The Pool computes the desired total slot count as the ceiling of online US VPN Gate nodes
  divided by (tunnel cap minus one). Declared slots always count as reserved capacity even
  when stopped. Desired auto slot count is the desired total minus the declared slot count,
  clamped at zero and capped so total declared plus live auto slots never exceeds the
  configured maximum total slots.
- Auto slots are ephemeral runtime slots named `auto-0`, `auto-1`, and so on. They are not
  written into operator `config.slots`, appear in the Slots table with an auto marker, and
  are visible in snapshots across Durable Object restarts while alive. Auto slot names are
  accepted by commands, workflow dispatch, manifest/report handling, and cleanup paths that
  today assume only declared slot names, without relaxing validation of operator-declared
  slot names.
- When the desired auto count exceeds live auto slots, the Pool dispatches additional auto
  Slots through the same workflow and registration path as declared Slots. When it is lower,
  surplus auto Slots enter the graceful drain path and are removed after drain completes.
  Declared Slots are never auto-drained or auto-removed.
- Operator stop or drain of an auto Slot removes or drains that Slot and sets an auto-spawn
  suppression. While suppressed, the Pool does not create new auto Slots; other live auto
  Slots are not removed solely by the suppression. Suppression clears when auto-spawn is
  toggled off and back on or when the maximum total slots setting changes, after which
  reconciliation runs again.
- Disabling auto-spawn, losing all running declared seed Slots, or losing a fresh seed
  report sets desired auto slots to zero and drains live auto Slots gracefully. Graceful
  drain stops new tunnel/exit acquisition and new Leases, finishes existing Leases and the
  hold, then removes the auto Slot; no live Lease is broken.
- Auto-spawn and scale-down decisions are reported in the Slot view and cockpit with named
  reasons, consistent with existing spawn decisions.

### Cockpit and operator surfaces

- Exit source tags and per-source summaries include `vpngate`, with its own display label
  and color branch. Existing source display behavior for Tuxler and P2P is unchanged.
- Auto slots appear in the Slots table with a visible auto marker, keep existing controls
  for rotate, drain, and stop, and are distinguishable from declared slots in the inspector.
- The Slot Inspector shows egress VPN Gate node or fallback identity, active US exit tunnel
  count, last list refresh time, and online US count. New selectors follow the existing
  slot-detail and config-default test-id naming patterns.
- Config Destination exposes auto-spawn enabled, maximum total slots, and per-slot VPN
  tunnel cap as editable defaults with validation bounds and the existing save/error
  behavior.
- New cockpit controls and fields carry stable data-testid attributes in the existing
  `config-default-*`, `slot-detail-*`, `slot-row-*`, `exit-source-*`, and `totals-source-*`
  families so browser checks select the same element the acceptance criteria name.

### Documentation

- The domain glossary terms already introduced for this feature stay authoritative:
  Exit source includes `vpngate`; VPN Gate node, VPN Gate exit, VPN tunnel, Auto slot, and
  Auto-spawn; Pool, Exit, Egress proxy key, and Exit-fill carry the widened meanings.
- The state map is updated when this ships for the new source, ephemeral auto slot runtime
  state, suppression, new Config defaults, tunnel health, and auto-spawn decisions.

## Testing Decisions

Good tests assert externally observable behavior only: candidate ranking and fallback from
injected provider data, tunnel process lifecycle through the injected child-process seam,
Exit records and Leases over the Pool contract, snapshot/config responses over HTTP and
WebSocket, and visible cockpit controls by data-testid. Tests do not assert internal call
counts or private helper structure.

The feature extends three existing seams and adds fixtures only:

### Seam one: model and PoolObject fake-environment suites (`npm test`)

Extend existing protocol, config, spawn-policy, supervisor, exit-fill, sweep, tunnel,
PoolObject, and web model tests:

- Protocol tests prove the `vpngate` source is accepted, `vpngate:<HostName>` identity round
  trips, local tunnel ports are not identity, and stored legacy records still load.
- Config and spawn-policy tests prove defaults 8 and 32, validation bounds and exact
  refusals, env overrides, legacy migration, ceiling counting declared plus auto slots, and
  the auto-spawn formula including stopped declared slots.
- Supervisor and PoolObject tests prove auto slots are created only with a fresh seed
  report, appear as `auto-<n>` with an auto marker, are dispatched/removed through the Pool,
  drain gracefully when surplus, suppress on operator stop/drain, clear suppression on
  toggle or ceiling change, and never appear in operator config inventory.
- Tunnel-supervisor tests use the existing child-process spawn injection seam with a fake
  OpenVPN/microsocks child and fake SOCKS5 proxy fixture to prove readiness, per-slot cap
  enforcement, one tunnel per node, cleanup on exit/signal, and graceful skip when
  privileges or binaries are missing.
- Exit-fill and sweep tests use a fake VPN Gate CSV feed and injected echo and registry
  lookups to prove US ranking, non-US egress reservation and fallback order, login-only
  fresh-bucket pass and rejection, echo and consumer-ASN rejection, `vpngate` registration,
  liveness retirement, duplicate-IP rejection, periodic refresh/refill, and unchanged P2P
  behavior.
- Existing runner tests prove a `vpngate` exit is dialled through the Gateway, leased with
  source `vpngate`, loses its Lease when the tunnel dies, and that egress loss ends the
  cycle.
- Web model tests prove `vpngate` labels, colors, totals, auto slot marking, tunnel health
  formatting, and new Config bounds.

### Seam two: Pool wire surface (`npm run verify:worker`)

Extend the local workerd wire check to prove through HTTP and WebSocket:

- `PUT /v1/config` accepts and returns auto-spawn enabled, maximum total slots, and tunnel
  cap, rejects out-of-range values, and older configs load with defaults.
- `/v1/register` accepts a `vpngate` Exit record and rejects malformed identities.
- `/v1/snapshot` reports schema 10, `vpngate` source summaries, auto slot entries with auto
  markers, and Slot Inspector tunnel health fields.
- Auto slot dispatch/control behavior and operator stop/drain suppression are observable
  through snapshots and commands.

### Seam three: browser cockpit (`npm run e2e:browser`)

Extend the local cockpit scenario with seeded `vpngate` exit, auto slot, and tunnel health
fixtures, then assert by existing and new data-testid selectors:

- Exits show the `vpngate` source tag; Slots summary shows per-source `vpngate` counts.
- An auto slot row shows its auto marker and remains controllable.
- Slot Inspector shows egress node, active US exit tunnels, last refresh, and online US
  count.
- Config shows and saves auto-spawn enabled, maximum total slots, and VPN tunnel cap, with
  validation feedback on bad input.

### Live evidence (not automated CI)

A dispatched `live-slot.yml` run on ubuntu-latest proves a real OpenVPN tunnel and
microsocks local SOCKS5 endpoint to a VPN Gate node, Tuxler login egress through a non-US
node with a fresh bucket, echo and consumer-ASN proof for a US VPN Gate exit when a US node
is online, and complete cleanup after the run. If no US node is online at run time, the US
exit leg is recorded as could not run, never as a pass; the tunnel and egress legs must
still prove on the real runner.

### Checks

- `npm run check:issues`
- `npm run lint`
- `npm test`
- `npm run verify:worker`
- `npm run e2e:browser`
- Astryx doctor on built output for the cockpit change
- The named live-slot evidence run above

## Out of Scope

- SoftEther, L2TP/IPsec, MS-SSTP, or any VPN Gate protocol other than OpenVPN.
- Direct HTTP or SOCKS endpoints from VPN Gate, or any third-party service that turns VPN
  Gate nodes into hosted proxies.
- New paid, residential, or free providers beyond VPN Gate and the existing feeds.
- Operator-editable provider order or enable/disable controls; provider order stays fixed
  with VPN Gate first and existing feeds after.
- Automatic Pool CSV fetching or central provider polling; runners fetch the list and
  report summaries.
- Consumer-side changes, CPAA adapters, or consumer filtering by exit source.
- Changing Tuxler tree shape, Bucket accounting, pacing, Change limits, or depth behavior.
- Raising the auto-spawn default ceiling above 8 or removing the per-slot cap limit.
- Auto slot resume buttons or new commands; Config toggle or ceiling edits clear
  suppression.
- Windows or macOS runners, self-hosted runners, or local workstation tunnel setup beyond
  graceful fallback.
- A public proxy, billing, multiple Tuxler accounts, or a hosted VPN Gate control service.
- Quality score thresholds that permanently exclude low-score US nodes; ranking only is in
  scope.

## Further Notes

- Live snapshot at 2026-12-23 19:59 UTC: 96 active VPN Gate relays, 1 US relay
  (`47.150.222.73`, Frontier residential, Huntington Beach, CA). With 2 declared slots and
  cap 32, declared capacity is 62 US exits, so auto-spawn stays idle until VPN Gate lists
  more than 62 eligible US nodes. The auto-spawn ceiling of 8 covers a hypothetical 248 US
  exits and stays well under the Free plan's 20 concurrent jobs, leaving about 12 jobs for
  CI, supervisor, and other workflows.
- Runner hardware on this public repo's ubuntu-latest is 4 vCPU, 16 GB RAM, and 14 GB SSD.
  Each VPN tunnel adds roughly one OpenVPN process, one microsocks process, one tun device,
  and one namespace, on the order of 10 to 30 MB RSS and negligible idle CPU. Cap 32 is a
  blast-radius and shared-bandwidth choice, not a RAM limit; cap 16 or 24 would be safe too,
  and cap 32 was chosen to reduce the number of auto-spawned GitHub jobs while keeping
  reasonable per-runner isolation.
- VPN Gate is a volunteer academic network with logging, shared residential IPs, and churn.
  The operator accepted the risk for both egress and exits with soft fallback. Accepted
  unknowns are actual US supply over time, per-node throughput and lifetime, and whether
  some runners see UDP/TCP port variance from GitHub-hosted networking. OpenVPN and
  microsocks install time on the runner is expected to be tens of seconds, so egress fallback
  must stay prompt and must not block existing sweep selection for long.
- Auto-spawn dispatch bypasses Tuxler demand and fresh-yield gates because its purpose is
  US VPN Gate exit capacity, but it still respects the total slot ceiling, GitHub plan
  concurrency headroom, and the runner-minutes backstop. If the operator needs more
  auto-spawned capacity than the daily runner-minutes ceiling allows, the existing ceiling
  setting is raised in Config.
- Bootstrap is intentionally seed-based: start any declared Slot with running intent, let
  it report the first fresh inventory, then the Pool reconciles auto slots. If all declared
  seed Slots stop, live auto slots drain and no new auto slots start.
- The glossary was updated during grilling. On implementation, update the state map and
  any snapshot/config documentation for schema 10, `vpngate` source, auto slot state,
  suppression, and tunnel health.
