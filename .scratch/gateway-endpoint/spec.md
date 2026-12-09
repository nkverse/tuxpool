# Gateway relay and Lease credentials v2

**Status:** implemented

## Contents

- [Problem Statement](#problem-statement)
- [Solution](#solution)
- [User Stories](#user-stories)
- [Implementation Decisions](#implementation-decisions)
- [Testing Decisions](#testing-decisions)
- [Out of Scope](#out-of-scope)
- [Further Notes](#further-notes)

## Problem Statement

The operator runs `cpaa` on a laptop and wants it to use the Pool's Exits as SOCKS5 proxies. Today
that is only possible when the laptop is also the machine that receives each Slot's reverse SSH
tunnel, because the Gateway publishes on that machine's loopback and the Lease says
`127.0.0.1:<port>`.

That one coupling turns a small integration into an infrastructure project. To keep `cpaa` on the
laptop the operator needs a router port forward, a pinned LAN address and a stable public IP. To
avoid the router the operator must move the receiver to a cloud host, and then `cpaa` has to move
there too, or something has to bridge the two. There is no topology that keeps all three of
consumer on the laptop, no router configuration, and no bridge. That is why the design feels more
complicated than the problem.

The coupling also made three promises untrue.

- A Lease's token outlives the Lease: losing a Lease does not revoke the token, and an open
  connection is never re-checked.
- The consumer lease client never reads `expiresAt`, so it will keep dialling a Lease the Pool
  considers dead.
- A Slot whose tunnel dies is never retried, so a short network failure burns a paid Slot for the
  rest of its hold.

Two smaller consequences sit on top. Every Lease from one Slot shares one address and the constant
SOCKS5 username `lease`, which forced the consumer to add the bearer password to a database unique
key just to store two Leases. And the Pool sometimes keeps Leases pointing at an address that has
moved, without telling the consumer.

## Solution

The Pool deployment gets one Gateway relay: a host the operator controls, with one stable address
that every consumer dials from anywhere. Slots keep one outbound SSH reverse forward each, but they
now point it at the relay's loopback instead of a consumer machine. The relay reads the SOCKS5
greeting just far enough to see which Slot the token names, then splices the connection to that
Slot's Gateway. The Gateway remains the only place that verifies the token, and it keeps the Exit's
relay port private.

Every Lease carries its own username and the address of that one stable endpoint. The consumer
therefore stores proxies keyed by a non-secret identity, dials from the laptop, and no longer needs
to be colocated with anything. Expiry and revocation are honoured on both sides, the tunnel
reconnects, and a Lease whose address stops being valid ends with a reason the consumer can act on.

In one sentence: keep the Gateway inside the Slot, move the tunnel's receiver to a relay the Pool
owns, and make the Lease a first-class credential per Exit.

## User Stories

1. As the operator, I want `cpaa` on my laptop to reach the Pool without a router rule, so that my
   home network is not part of the product.
2. As the operator, I want one stable address to configure in `cpaa`, so that I never chase per-Slot
   ports.
3. As the operator, I want the tunnel receiver to be a machine I control and patch, so that its
   uptime is my decision and not my consumer's.
4. As the operator, I want a private address on the relay by default, so that the Pool is not a
   public proxy listener.
5. As the operator, I want to see which Slots are currently routed at the relay, so that I can tell
   "no supply" from "routing is broken".
6. As the operator, I want one runbook to rebuild the relay, so that losing it is an afternoon and
   not an investigation.
7. As the operator, I want to rotate the relay SSH key and the relay route token independently, so
   that a leak has a bounded response.
8. As the operator, I want the relay to hold no signing secret, so that a relay compromise cannot
   mint Leases.
9. As the operator, I want the relay to refuse a Slot that is not registered, so that a stale port
   can never serve.
10. As the operator, I want the relay to survive a Slot reconnect with a new port, so that a blip
    needs no manual cleanup.
11. As the operator, I want the same tunnel code to work against a local receiver, so that I can
    test without provisioning anything.
12. As the operator, I want measured bytes in and out per Slot, so that I can size the relay and
    predict the bill.
13. As the operator, I want the live proof to run on the relay before `cpaa` is wired, so that the
    transport is proven independently of the consumer.
14. As the operator, I want the relay to be the only new machine, so that the Pool and the runners
    stay as they are.
15. As the operator, I want a clear failure story when the relay is down, so that the Pool fails
    closed per Slot rather than silently.

16. As `cpaa`, I want one address plus a per-Lease username and password, so that each Lease is a
    distinct proxy row keyed by a non-secret identity.
17. As `cpaa`, I want to dial from the laptop, so that the browser worker and the proxy do not have
    to share a host.
18. As `cpaa`, I want new Leases pushed over the existing feed, so that I do not poll.
19. As `cpaa`, I want Leases to arrive and be withdrawn promptly, so that a worker never holds a
    credential the Pool has forgotten.
20. As `cpaa`, I want to know a Lease is about to expire, so that I can finish or hand off a unit
    of work.
21. As `cpaa`, I want the client to stop dialling at expiry and release the Lease, so that I never
    build on a dead Exit.
22. As `cpaa`, I want a distinct reason when the gateway address moves, so that I do not retry the
    same dead address.
23. As `cpaa`, I want connections to a dead Lease to close promptly, so that a worker does not
    hang.
24. As `cpaa`, I want a per-Lease socket cap reported on the wire, so that a browser with many
    connections fails predictably instead of exhausting file descriptors.
25. As `cpaa`, I want the unique key to be `(host, port, username)` again, so that I do not index
    a bearer credential.
26. As `cpaa`, I want the vendored lease client to match the published one exactly, so that drift
    is a compile error.
27. As `cpaa`, I want unknown lease-lost reasons to be ignored safely, so that a Pool deploy cannot
    crash the adapter.
28. As `cpaa`, I want a probe that authenticates through SOCKS, so that healthy means the Exit
    works, not that the relay answers.
29. As `cpaa`, I want a session handle that exposes the proxy URL, a probe, and release, so that
    the adapter has no protocol logic of its own.
30. As `cpaa`, I want the adapter to tolerate a Lease disappearing mid-unit, so that work is
    retried rather than lost.

31. As a runner, I want the tunnel to reconnect with backoff, so that a short network failure does
    not end the Slot's usefulness.
32. As a runner, I want to report the new address after a reconnect, so that the Pool stops issuing
    Leases on the old one.
33. As a runner, I want to register my Slot and allocated relay port with the relay, so that
    routing does not depend on the control plane.
34. As a runner, I want that registration to expire with my heartbeat, so that a dead Slot stops
    being routable without a manual step.
35. As a runner, I want the tunnel to name a bind host, a published host and an optional requested
    port, so that one code path serves local tests and the real relay.
36. As a runner, I want the Gateway to close sockets for an Exit I no longer hold, so that a
    retired Exit cannot keep answering.
37. As a runner, I want a failed token signature to be logged once, so that a misconfigured Slot is
    visible in the run log.
38. As a runner, I want the tunnel's exit to be an event, not a crash, so that the Slot keeps
    holding while it reconnects.
39. As a runner, I want to keep the Exit's relay port out of every report, so that the Gateway
    stays the only holder of that bearer address.
40. As a runner, I want the allocated port line parsed from ssh's own output, so that no extra
    protocol is needed between sshd and the runner.

41. As the Pool, I want to issue a Lease only when its Slot is connected, routed and holding, so
    that a Lease never points at nothing.
42. As the Pool, I want to end a Slot's Leases when its gateway address changes, so that consumers
    are told instead of silently dialling a dead port.
43. As the Pool, I want a shorter hold deadline to shorten issued Leases, so that no Lease outlives
    its Slot's hold.
44. As the Pool, I want to persist a Lease before sending it, so that eviction cannot forget a
    credential a consumer holds.
45. As the Pool, I want to re-check the Exit and the Slot after signing, so that a Lease is not
    issued against a race.
46. As the Pool, I want a token that exceeds the SOCKS password limit to be logged and counted, so
    that a long Slot name is visible rather than silently skipped.
47. As the Pool, I want the lease signing key separate from the operator bearer, so that one leak
    does not mint Leases.
48. As the Pool, I want to send exactly one terminal event per Lease, so that the client can
    release deterministically.
49. As the Pool, I want to end surplus Leases when a consumer lowers its demand, so that the client
    does not have to invent a release policy.
50. As the Pool, I want snapshots to keep hiding relay ports, so that a routable endpoint does not
    leak the Exit.

51. As a security reviewer, I want the relay to hold no secret that can forge a Lease, so that
    compromising it yields denial, not impersonation.
52. As a security reviewer, I want the consumer-to-relay hop encrypted by default, so that the
    bearer token is not readable in transit.
53. As a security reviewer, I want a connection cap per Lease and per source, so that the endpoint
    cannot be used as an open proxy.
54. As a security reviewer, I want the Gateway to re-check expiry and Exit liveness for open
    sockets, so that a revoked Lease stops working.
55. As a security reviewer, I want the relay to log Slot and Lease identity but never payload, so
    that traffic is not retained.
56. As a security reviewer, I want the Lease TTL capped at 30 minutes, so that replay is bounded.
57. As a security reviewer, I want the token to be bound to one Lease and one Slot, so that a
    token for one Slot cannot be used on another.
58. As a security reviewer, I want a public bind to be an explicit opt-in with a documented risk,
    so that the default deployment is not a public listener.

59. As a maintainer, I want the whole data plane proven through one seam, the stable SOCKS address,
    so that relay, routing and Gateway are tested together.
60. As a maintainer, I want the allocator's move and shrink rules as pure tests, so that they do
    not need the Durable Object.
61. As a maintainer, I want the tunnel reconnect tested with an injected spawn, so that backoff is
    deterministic in CI.
62. As a maintainer, I want the exact ssh argument contract pinned by a test, so that bind host and
    `GatewayPorts` cannot regress.
63. As a maintainer, I want the router tested without the Pool, so that the data plane has no
    control-plane dependency in tests.
64. As a maintainer, I want the glossary updated, so that "relay host" keeps meaning Tuxler and the
    new machine has its own word.
65. As a maintainer, I want an ADR recording why the Pool stays out of the data path, so that the
    next reviewer does not reopen it.
66. As a maintainer, I want the schema version bumped once, so that a consumer cannot silently mix
    old and new credentials.
67. As a maintainer, I want the cpaa migration to delete only ephemeral rows, so that no durable
    data is lost.

## Implementation Decisions

### D1. Terms and boundaries

Two new terms, added to the glossary:

- **Gateway relay**: the pool-operated host that receives each Slot's reverse tunnel and serves the
  one stable consumer address.
- **Router**: the part of the Gateway relay that reads a SOCKS5 greeting, picks the Slot from the
  token, and splices the connection to that Slot's Gateway.

The existing term **Relay host** keeps its meaning: a Tuxler server that serves an Exit's port. The
two must never be shortened to "relay" in prose.

The Gateway stays inside the Slot, bound to loopback on the Gateway relay. The Pool stays a control
plane. The Durable Object never carries proxy bytes, because it cannot carry raw TCP without
Spectrum and because a hibernating WebSocket is a poor byte pump.

### D2. Stable endpoint and routing

Each Slot keeps one outbound SSH reverse forward, but the destination is the Gateway relay's
loopback:

```text
ssh -N -R 127.0.0.1:<relay-port>:127.0.0.1:<gateway-port> ... -o GatewayPorts=no
```

The relay listens on one configured address and port, for example `relay.internal:1080`. By
default that address is the relay's private network address, not a public one. A public bind is a
separate explicit mode and is not the default.

Routing works like this. The relay cannot know which Slot to dial until it has read the token, and a
SOCKS5 client will not send the token until a method is selected, so the relay answers the greeting
itself and then replays the whole exchange to the Gateway.

```text
1. client -> relay  : greeting, offering username/password
2. relay -> client  : select username/password
3. client -> relay  : username (the Lease id) and password (the token)
4. relay            : base64url-decode the token payload, read `slot` and `lease`,
                      look up the Slot's loopback port, dial it; refuse when absent or stale
5. relay -> gateway : replay the client's greeting and auth bytes unchanged
6. gateway -> relay : select username/password, then the auth verdict
7. relay -> client  : discard the duplicate method selection, forward the verdict
8. client <-> relay <-> gateway : raw bytes; the client's CONNECT is handled by
                      the Gateway and never parsed by the relay
```

The Gateway therefore performs the real verification: HMAC, `username === claims.lease`, Exit still
held, not expired, socket cap. The relay chooses a route on an unverified claim, which is safe
because the Gateway refuses a token whose Slot is not its own and whose Exit it does not hold. The
relay never learns an Exit's relay port and never logs the password.

The relay must refuse a connection when the greeting is malformed, the method is not
username/password, the token is undecodable, the named Slot has no live route, or the route is
older than its deadline. A refusal is a SOCKS5 failure reply, then close.

### D3. Route registration

The runner registers its Slot after the forward allocates a port, and refreshes while it holds:

```text
POST /v1/route   Authorization: Bearer <route token>
{ "slot": "slot-3", "port": 39100 }
```

- The relay keeps a route table of slot to loopback port with a deadline, default 90 seconds and
  refreshed on each runner heartbeat.
- Registration is idempotent. A reconnect replaces its own entry.
- The relay evicts a route on a refused dial and answers that connection with a SOCKS5 failure.
- The relay never consults the Pool to route. The data plane must not depend on the control plane.
- The route token is independent of every other secret. It authorises registration only.
- The relay refuses a port outside a configured range.

The admin endpoint listens on the relay's loopback and is not a public port. The runner reaches it
through a loopback local forward carried by the same SSH connection as the reverse forward, and the
sshd account may open that one forward only. The route token is still required, so enabling a direct
mode later does not create an unauthenticated endpoint. The runner reports a gateway to the Pool only
after a registration succeeds.

Two runners registering the same Slot is a denial case, not an impersonation case: the loser is not
reachable, and it still cannot serve that Slot's Leases because it does not hold the signing secret.

### D4. Lease contract

The Lease's username becomes the Lease id, and the address becomes the stable endpoint:

```ts
interface Lease {
  id: string;
  slot: string;
  exitIp: string;
  gateway: { host: string; port: number };
  username: string; // the lease id, no longer the constant "lease"
  password: string; // the signed token
  country: string | null;
  issuedAt: number;
  expiresAt: number;
}

type LeaseLostReason =
  | "dead"
  | "expired"
  | "unregistered"
  | "slot-gone"
  | "gateway-changed"
  | "demand-reduced";
```

- The Gateway requires `username === claims.lease` in addition to the signature, Slot and Exit
  checks. This is a wire break, not a compatibility window.
- The token payload is unchanged. The username is not part of the token; it is cross-checked
  against the Lease id the token already carries.
- The snapshot schema moves from 5 to 6 in the same change. One consumer exists, so there is no
  dual-accept period.
- `(host, port, username)` is unique again for any consumer, because two Leases from one Slot now
  differ by username.
- `LeaseView` keeps omitting the password and keeps the username.

The address in every Lease is the stable endpoint the runner reports, never the per-Slot relay port.
The runner registers that port with the Gateway relay and reports only the stable endpoint to the
Pool. In relay mode a reconnect that lands on a new loopback port leaves the Lease address unchanged,
so a short tunnel failure does not end healthy Leases; the route moves under the same address. The
relay port never appears in a report, a Lease, a snapshot, or a cockpit payload.

### D5. Credential lifetime and revocation

- The client stops opening new connections at `expiresAt` minus a skew, default 30 seconds. At that
  point it sends `release` for the Lease, marks it spent locally, and reports a local `expired` loss
  to the caller. Release is idempotent, so a Lease the Pool already ended is harmless. A consumer
  therefore sees a terminal event even when the Pool's message is lost.
- The Gateway keeps the verified claims for each authenticated socket and runs a sweep every few
  seconds. It closes a socket when its Lease has expired or when its Exit is no longer in the
  Gateway's held set. This closes both holes: a revoked Lease stops working, and a retired Exit
  cannot keep answering on an old socket.
- The Gateway enforces a concurrent socket cap per Lease, default 128, configurable 1 to 1024. A
  refusal is a SOCKS5 general failure and one log line naming the Lease id.
- The relay enforces a total connection cap and a per-source cap, both configurable.
- Token replay inside the Lease window remains possible by design. It is bounded by the 30 minute
  ceiling, the per-Lease socket cap and the lease-bound username. A nonce is rejected because it
  would need per-Lease server state and would break the many-sockets-per-Lease model.

### D6. Transport encryption

The default consumer-to-relay transport is the relay's private network address, so the bearer token
and the proxied bytes are encrypted before they leave the consumer host. The recommended private
network is a WireGuard mesh such as Tailscale, installed on the consumer host and the relay.

A public bind is supported for a consumer that cannot join the private network. It carries a
documented risk: a SOCKS5 bearer token crosses the internet in plaintext, so anyone on the path can
use the Lease for its remaining lifetime. The relay's firewall, the socket cap and the short TTL
bound that risk, and they do not remove it.

Runners do not join the private network. They keep connecting outbound to the relay's sshd over
public SSH, key-only.

### D7. Tunnel lifecycle and reconnect

The tunnel configuration gains a bind host, a published host and an optional requested port. The
defaults preserve today's behaviour for local tests.

- The runner retries with capped exponential backoff and jitter, from 1 second to 30 seconds, and
  resets after a stable period. It stops retrying when the Slot is told to stop.
- Each successful open registers the route first, then reports the gateway. A failed registration
  leaves the Slot reporting no gateway and retries with backoff.
- A failed refresh is retried; once the last successful refresh is older than the route deadline, the
  Slot reports no gateway so the Pool stops issuing Leases it cannot route.
- A tunnel that cannot open reports no gateway, exactly as today.
- The reverse forward keeps `GatewayPorts=no` and the loopback bind in every mode. The Gateway's own
  loopback-only peer check stays as defence in depth.
- If ssh names a port the Pool cannot use, the failure is logged and retried, not fatal.

### D8. Pool correctness

These fixes ship with the contract change because they all touch the same code path.

- Persist a Lease before sending it. If the send fails, release and persist again.
- After signing, re-read the Lease table and the Slot's connectivity. Drop the assignment when the
  Exit is no longer held or the Slot is no longer connected.
- Treat any change of gateway host or port as a move: end that Slot's Leases with
  `gateway-changed`, then allow new ones. This replaces the current behaviour, where only a null
  gateway ends Leases.
- On every report, recompute each Lease's expiry for that Slot as the earlier of its issued expiry
  and the new hold deadline. End the ones that are already past with `expired`. The token keeps the
  expiry it was signed with, so the Gateway cannot shorten its own deadline; the Slot drops the Exit
  at the hold deadline and the Gateway's held-set sweep closes any socket still using it. The
  consumer hears `expired` at the Pool's deadline and must not wait for the token.
- When a consumer lowers its demand, end the surplus Leases with `demand-reduced`. Choose the newest
  first so the oldest identities survive.
- Send exactly one terminal event per Lease. A Lease that has been ended is not ended again.
- Log and count a token that exceeds the SOCKS password limit, with the Slot and Lease id, and skip
  the assignment. Expose the count in the snapshot counts as `leaseErrors`, which is monotonic for
  the life of the Durable Object and not durable.
- Define the re-offer rule and write it into the spec: an Exit freed by release, expiry or a demand
  reduction may be offered again in the same pass. An Exit that is lost, unregistered, or on a Slot
  that is gone or moved is not offered again, because it is not leasable.
- The `holdUntil` shortfall is a bug, not a policy: a Lease never outlives its Slot's hold.

### D9. Secret separation

Four secrets replace one overworked token:

- `POOL_TOKEN`: runner and operator bearer, unchanged in role.
- `LEASE_SECRET`: signs and verifies Lease tokens. The Gateway and the Pool both hold it, and the
  runner reads it as `TUXPOOL_LEASE_SECRET`.
- `TICKET_SECRET`: signs consumer, runner and operator tickets.
- `RELAY_TOKEN`: authorises route registration at the Gateway relay.

The fallbacks that let any of these use `POOL_TOKEN` are removed in the same release, including the
runner's use of `TUXPOOL_POOL_TOKEN` as its lease secret. Deploy order is: set the new secrets,
deploy the Worker and the workflow together, then confirm that a Slot still registers and that a
consumer ticket still mints. Rotation is per secret.

### D10. Gateway relay deployment

- One small Linux host, 2 vCPU and 2 to 4 GB, sized for bytes rather than browsers.
- sshd for the runners: key-only, no root login, the reverse forward for the tunnel plus one
  loopback local forward for the admin endpoint, `GatewayPorts no`, `PermitListen` restricted to
  loopback, one account.
- The router as a systemd service, listening on the private address by default.
- Firewall: the SSH port reachable from the runners; the SOCKS port reachable only on the private
  interface; no other inbound port unless the public mode is explicitly enabled. The route admin and
  metrics listeners are loopback only.
- A cloud-init template and a runbook, so the host can be rebuilt from the repository.
- A `/metrics` style counter for bytes in, bytes out, connections, refusals and live routes, so the
  bandwidth question is answered by measurement rather than estimate. `/metrics` and a route list
  share the loopback admin listener, so the operator reads them over SSH and they are never public.
- The free tier is enough to run the proof and not enough to run traffic. The proof run and the
  kept relay are different decisions.

### D11. cpaa changes

- Revert the unique key to `(host, port, username)`. The migration first deletes rows from the
  tuxpool source, because those rows are ephemeral and will be recreated by the next pump, and they
  would otherwise collide on the narrower key.
- The adapter sets `username` to the Lease id.
- The adapter handles `gateway-changed` and `demand-reduced`, and ignores any reason it does not
  know.
- The adapter probes each Lease before inserting it. The probe opens the Lease as a SOCKS5 client,
  requests a configurable echo endpoint (default `http://ipwho.is/`), and passes only when the echoed
  address equals the Lease's `exitIp`. A failed handshake, a refused CONNECT, a timeout or a
  different address releases the Lease and skips it. The stale re-test sweep still excludes tuxpool
  rows, because they are ephemeral.
- The vendored lease client is updated in the same change and the compile-time equality test against
  the canonical protocol must pass.
- `cpaa` gets no change to its queue, its screens or its core, beyond the one adapter and one
  lifecycle hook that already exist.

### D12. Documentation and decision record

- New ADR: the Pool owns the consumer-facing endpoint, the Gateway stays in the Slot, and the
  Durable Object stays out of the data path.
- Glossary: add Gateway relay and Router, and state that Relay host still means Tuxler.
- Update the architecture review brief so section 6 describes the chosen topology and section 9
  lists what the live proof now covers.
- Update the live-runs guide with the relay variables and the route token.
- Update the README claim that the deployed object updates immediately, so it matches the schema-6
  deploy.

## Testing Decisions

A good test here asserts what a SOCKS5 client, a consumer feed subscriber, or the cockpit can
observe. It does not assert class names, private methods or internal call order. Where a bug was
found by reading code, the test must reproduce the user-visible symptom, not the line that caused
it.

### Seams

One data-plane seam, and it is new: the stable SOCKS address. The test starts the router and a fake
Gateway that speaks SOCKS5, registers a route, then dials the router as a real SOCKS5 client. That
single test proves routing, byte replay, refusal paths and the absence of a secret in the relay.

The control-plane seam is the existing Pool feed and `prod:check` style snapshot assertion. The
existing seam for the allocator, the lease token, the Gateway, the tunnel and the lease client are
all extended rather than replaced.

### Modules and tests

- **Allocator**: gateway move, hold shrink, demand reduction, re-offer rules, `countLeasable` still
  matching the allocator predicate.
- **Lease token**: username equals Lease id, wrong username refused, expiry boundary, token size at
  the SOCKS limit, a slot name long enough to overflow surfaced as an error.
- **Gateway**: a real SOCKS client over loopback against a fake dials map. Username mismatch,
  unknown Exit, expired Lease, socket cap, sweep closing an expired socket and a socket whose Exit
  was removed.
- **Router**: the single data-plane seam above. Unknown Slot, stale route, malformed greeting,
  method that is not username/password, token that does not decode, and a successful splice with
  the auth bytes replayed intact.
- **Tunnel**: injected spawn. Exact arguments including bind host, requested port and
  `GatewayPorts=no`; reconnect backoff sequence; re-registration after each open; address change
  reported to the Pool; no restart after stop.
- **Pool**: the local Worker seam. Gateway move ends Leases with `gateway-changed`; hold shrink ends
  them with `expired`; demand reduction ends the surplus with `demand-reduced`; persist happens
  before send; a post-sign race drops the assignment; overflow increments `leaseErrors`; one
  terminal event per Lease.
- **Lease client**: fake socket. Stops at the skew, sends release once, surfaces `gateway-changed`,
  ignores an unknown reason, and the probe fails when authentication fails.
- **cpaa adapter**: fake client and fake database. Username is the Lease id, two Leases from one
  Slot coexist under `(host, port, username)`, a failed probe does not insert, a lost Lease is
  deleted, and the migration removes tuxpool rows before narrowing the key.
- **Cockpit**: the Lease column still hides the token and shows the Lease id; `leaseErrors` appears
  when it is non-zero.

### Checks

- `npm test`
- `npm run lint`
- `npm run verify:worker`
- `npm run e2e:browser`
- `npm run check:issues`
- `npm run prod:check`, asserting schema 6
- A live run: one Slot, one Exit, one request through the stable address from the consumer host,
  returning the Exit's address; then kill the Exit and prove the next request uses a new Lease and
  returns a different Exit address.
- A second live run with `cpaa` on the laptop and the relay in the cloud, proving the hop that this
  spec exists to enable.

## Out of Scope

- Connector v2: per-Slot tunnel credentials, a multiplexed transport, TLS framing between runner and
  relay, and end-to-end encryption between consumer and Gateway.
- The Pool carrying bytes, Cloudflare Spectrum, or a Cloudflare Tunnel.
- Sharding across several Gateway relays. The route table and the config must allow it; this change
  runs one.
- Snapshot deltas and batched persistence. Both are scale work, tracked separately.
- A consumer identity with a reconnect grace period. The current label race drops a Lease rather
  than misdelivering it, so it is not a correctness bug in this change.
- Persisting the in-memory reservation and closing sets across eviction.
- `cpaa` deployment, GPU workers, queue changes and screens.
- Removing SSH. It remains the transport until a trigger from the connector work fires.
- Replacing Tuxler or changing how Exits are bought and healed.
- Tailscale as a requirement. It is the recommended private network, not the only one.

## Further Notes

### Security delta

| Property | Today | After |
|---|---|---|
| Who can reach the Gateway | A process on the receiver host | A process on the private network, or the public bind if enabled |
| Who verifies the token | The Gateway | The Gateway, unchanged |
| What the relay can forge | Nothing, it holds no secret | Nothing, it holds only the route token |
| Token in transit | Loopback, never on a wire | Encrypted on the private network by default |
| Revoked Lease | Keeps working on an open socket | Closes within a sweep |
| Expired Lease | Client keeps dialling | Client stops at the skew, Gateway closes at expiry |
| Sockets per Lease | Unbounded | Capped, default 128 |
| Operator bearer | Signs Leases | Separate `LEASE_SECRET` |

### Bandwidth, measured not guessed

Instrument bytes at the Gateway per Slot. Run one Slot for an hour of real `cpaa` work, then
multiply by the expected number of concurrent units. The relay moves each byte twice, in from the
runner and out to the consumer, so its egress is roughly one outbound pass. That number decides
whether the kept relay is a small VPS or something larger, and it is the reason the proof runs before
the relay is sized for production.

### Order of work

1. Prove the hop on a throwaway Gateway relay, with the consumer on that host. This is ticket 08
   rerun, and it does not commit to colocation because it only asserts the transport.
2. Build the router, the stable endpoint and route registration, then prove the hop again with the
   consumer off-host.
3. Change the Lease credential: username, reasons, schema 6. The address moved in step 2.
4. Ship the credential guards and the Pool correctness fixes.
5. Update `cpaa`: revert the key, probe, new reasons.
6. Split the secrets and update the runbook.

The first step is deliberately independent. Every conclusion in this spec is capped by the fact that
no real Slot to tunnel to consumer request has ever run.

### Risks

- The Gateway relay is a new single point of failure. It fails closed per Slot, so the Pool becomes
  unleasable while it is down. That is the same failure mode as today's receiver, with a machine
  that is easier to keep up.
- A public bind exposes bearer tokens in transit. It is opt-in and documented, and the private bind
  is the default.
- Route registration can be spoofed by a party holding the route token, which yields denial, not
  impersonation.
- A consumer that opens more than the socket cap will see SOCKS failures. The cap is configurable,
  and the default is chosen for a browser.
- The Lease wire break has no compatibility window. With one consumer, that is the right trade; the
  vendored client must land in the same wave.
