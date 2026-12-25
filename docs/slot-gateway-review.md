# Slot Gateway: architecture review brief

> Historical review. The text below describes the Cloudflare Worker and Durable Object
> runtime and GitHub Actions Slots that were in use when this review was written. On
> 2026-12-25 that runtime was removed: the Pool runs on the self-hosted Node server with
> SQLite state and an in-process timer, Slots run in local Docker Runner containers by
> default, and the GitHub Actions launcher is an optional fallback. See `README.md`,
> `docs/state-map.md` and `/home/cipherlogs/Repos/AI/infra/README.md` for the current
> runtime and runbooks. The original review is kept as history.


**Status:** implemented. Schema 6 ships the stable endpoint. The live proofs are tickets 04, 07
and 17.
**Purpose:** the review that led to the current topology. Section 6 records the topology that
shipped, section 8 keeps the original questions, and section 9 lists the live proofs. ADR 0003
records the decision and the alternatives that were rejected.

## 1. What we are building

Two systems:

- **tuxpool** is a pool of residential egress IPs obtained from Tuxler and held by short-lived
  GitHub Actions runners. Tuxler sells access in buckets of "changes": each bucket is an egress
  IP, and a change is spent when a bucket is rotated or probed. A `tuxpool` runner holds a tree of
  Tuxler tunnels, shows them in a cockpit, and heals them in the background. The whole pool runs
  on Cloudflare (a Worker in front of one Durable Object) plus the runners.
- **cpaa** is a browser automation product. It needs many residential proxies at once, one per
  parallel unit of work, each pinned to one egress identity for the duration of a unit. It already
  has a provider abstraction with adapters for a free proxy list and Bright Data.

This change makes the pool usable by `cpaa`: the Pool hands out **Leases** and pushes them to the
consumer, and the consumer dials each Lease as a SOCKS5 proxy.

## 2. Terms

| Term | Meaning |
|---|---|
| **Slot** | One GitHub Actions runner with one egress IP, and therefore one Tuxler bucket. |
| **Runner** | The process inside a Slot that buys, holds and heals Exits. |
| **Bucket / Change** | The Tuxler account and egress IP pair; a change is one spent rotation or probe. |
| **Exit** | One held `ip:port` Tuxler relay tunnel, supplied by a Slot. |
| **Root / Child** | A depth-0 Exit bought from the Slot's own bucket; a Child is bought from a Root's bucket and dies with it. |
| **Gateway** | The SOCKS5 listener a Slot runs next to its Exits, serving only that Slot's Exits. It stays inside the Slot and verifies every Lease token. |
| **Gateway relay** | The Pool-owned host that receives each Slot's reverse SSH tunnel and serves the one stable consumer address. |
| **Router** | The part of the Gateway relay that reads the SOCKS5 greeting, picks the Slot from the token, and splices the connection to that Slot's Gateway. |
| **Tunnel** | The outbound SSH reverse forward from a Slot to the Gateway relay. |
| **Pool** | The Cloudflare Worker and Durable Object that track Slots, Exits, Leases and commands. It is a control plane and carries no proxy bytes. |
| **Consumer** | The app that declares Demand and dials the stable endpoint. `cpaa` is the first one. |
| **Demand** | `{ parallel, country }`: how many Leases a Consumer wants at once. |
| **Lease** | One Exit reserved for one Consumer until release, loss or expiry, plus the stable endpoint and a signed SOCKS5 token. Its id is the SOCKS5 username. |
| **Relay host** | Tuxler's `serverN` server that serves an Exit's port. It is not the Gateway relay. |

## 3. The constraint that shapes everything

A Tuxler Exit is usable only from the machine that opened its session. A different machine is
refused at the Tuxler relay host's port, and the Exit dies when the session ends. The port also
speaks Tuxler's own framing, not SOCKS5.

So the only code that can use an Exit is code running inside the Slot that holds it.

We measured this. A previous design ran one central Gateway on the operator's machine and dialled
Exits held by runners. In one window, eight live Exits refused the operator's machine, while the
runner's own check on the same Exits succeeded. That design was discarded, not patched.

The second constraint: a GitHub Actions runner has no inbound network. It cannot listen for a
consumer.

Together these force three hops: the Gateway must be in the runner, the runner must publish out,
and something must receive that publish.

## 4. The design

### 4.1 Topology

```mermaid
flowchart LR
  subgraph GH["GitHub Actions (Slot)"]
    R["Runner<br/>buys and heals Exits"]
    G["Gateway<br/>SOCKS5 on 127.0.0.1:PORT"]
    R --> G
  end
  T["Tuxler Relay host<br/>serverN"]
  R -- "session per Exit" --> T
  subgraph RL["Gateway relay (Pool-owned)"]
    RT["Router<br/>stable SOCKS5 endpoint"]
    AD["Admin 127.0.0.1:8787"]
  end
  R -- "outbound SSH reverse tunnel" --> RT
  C["Consumer (cpaa)<br/>declares Demand, dials Lease"]
  C -- "SOCKS5 lease id + token" --> RT
  RT -- "spliced raw bytes" --> G
  C -- "ticket, demand, lease, lease-lost" --> W
  W["Pool<br/>Worker + Durable Object"]
  R -- "report stable endpoint, holdUntil" --> W
```

The key property: the consumer never dials the runner and the runner never accepts an inbound
connection. The consumer dials one stable address on the Gateway relay. The Router picks the Slot
from the unverified token claim and splices the connection to that Slot's Gateway, which verifies
the token and holds the Exit's relay port. The Pool and its Durable Object carry no proxy bytes.

### 4.2 The Gateway

One process inside the runner, started after the first Exits are held. It listens on one loopback
port and serves every Exit the Slot holds.

- SOCKS5 username: the Lease id. It is not the constant `lease` any more.
- SOCKS5 password: a signed token. It is the bearer credential and it selects the Exit.
- The token is a compact payload with a base64url HMAC, verified offline with a shared secret.
  It names the Lease, the Slot, the Exit key (`ip:port`) and the expiry. It must fit in 255 bytes,
  the SOCKS5 password limit.
- The Gateway refuses a token when the HMAC is wrong, the username is not the token's Lease id, it
  is expired, the Slot is not this Slot, the Exit is one this Slot no longer holds, or the Lease
  is over its socket cap.
- DNS is resolved at the Exit: the consumer uses `socks5h` and the Gateway forwards the host name
  in the Tuxler tunnel header.
- The Gateway never returns the Exit's relay port to a consumer. That port is a bearer credential
  while the Exit is alive, so it stays inside the Slot.

One Gateway per Slot serves many Exits, so the number of listening ports scales with Slots, not
with Exits. The Lease token decides which Exit a given SOCKS connection uses.

### 4.3 Publishing the Gateway

The runner opens one outbound SSH child per Slot. It carries the reverse forward for the Gateway
and one loopback local forward for the Gateway relay admin listener:

```text
ssh -N -R 127.0.0.1:<requested or 0>:127.0.0.1:<gateway-port> \
    -L 127.0.0.1:<admin-local>:127.0.0.1:<relay-admin-port> \
    -o BatchMode=yes -o ExitOnForwardFailure=yes -o GatewayPorts=no \
    -i <key> <user>@<gateway-relay> -p <ssh-port>
```

- The reverse forward binds loopback on the Gateway relay. A requested port comes from the
  Gateway relay's route range, default `39000-39999`; `0` lets sshd choose.
- `GatewayPorts=no` forces that bind to loopback even if the server would allow more.
- The runner parses `Allocated port N for remote forward ...` from ssh's stderr, then registers
  `{ slot, port: N }` with `POST /v1/route` over the admin forward, using `RELAY_TOKEN`.
- After a successful registration the runner reports the stable endpoint
  `TUXPOOL_RELAY_STABLE_HOST:TUXPOOL_RELAY_STABLE_PORT` to the Pool. The allocated loopback port
  never appears in a report, a Lease, a snapshot or a cockpit payload.
- The Gateway relay looks up the Slot's current port from its route table. A reconnect that lands on a
  new port replaces the route under the same stable endpoint, so healthy Leases are not ended.
- If the tunnel dies or the last successful route refresh is older than the route deadline, the
  runner reports `gateway: null`, and the Pool stops issuing Leases for that Slot.
- The Pool issues Leases only for Slots that are connected, reported a stable endpoint, are not
  draining, and have hold time left.

The stable endpoint is routable or private, never the per-Slot loopback port. A different host or
port is a gateway move: the Pool ends that Slot's Leases with `gateway-changed` and allows new
ones. The Router answers the SOCKS5 greeting itself, reads the token's Slot claim only to choose a
route, then replays the greeting and auth bytes to the Gateway. The Gateway performs the real
verification.

### 4.4 Demand and Leases

The consumer connects to the Pool feed with a consumer ticket, separate from the operator token
and the runner token:

```text
POST /v1/ticket        Authorization: Bearer <CONSUMER_TOKEN>
                       { "role": "consumer" }
GET  /v1/socket?ticket=<ticket>
```

Messages on the feed:

```ts
// consumer to Pool
{ type: "demand", parallel: number, country?: string | null }
{ type: "release", id: string }

// Pool to consumer
{ type: "lease", lease: Lease }
{ type: "lease-lost", id: string, reason: "dead" | "expired" | "unregistered" | "slot-gone" | "gateway-changed" | "demand-reduced" }
```

A Lease as sent to the consumer:

```ts
interface Lease {
  id: string;
  slot: string;                 // which Slot holds the Exit
  exitIp: string;               // for the consumer's records, not the address it dials
  gateway: { host: string; port: number }; // the stable endpoint
  username: string;             // the Lease id, no longer the constant "lease"
  password: string;             // the signed token
  country: string | null;
  issuedAt: number;
  expiresAt: number;            // min(Slot holdUntil, now + 30 min)
}
```

Allocator rules:

- An Exit qualifies only when it is live, its Slot is connected and reported a stable endpoint,
  is not draining, has hold time left, is not already leased, and matches the requested country.
- One Exit, one Lease. A Lease is never re-pointed at another Exit.
- At most `parallel` active Leases per consumer, default ceiling 64, configurable 1 to 1000.
- Releasing a Lease offers another live Exit if one exists. If none qualifies, the Pool sends
  nothing; the consumer waits, it does not get an error.
- A Lease ends at `min(Slot holdUntil, now + 30 minutes)`, on release, or on loss. A shorter hold
  moves its effective expiry earlier and ends it with `expired` at that deadline.
- A gateway host or port change ends the Slot's Leases with `gateway-changed`. A lower demand ends
  the newest surplus with `demand-reduced` so the oldest identities survive.
- A socket close releases every Lease that consumer held.
- The Pool persists Leases before sending them, so a Durable Object hibernation does not lose them.

The feed reuses the existing Pool WebSocket and snapshot. Consumers get a snapshot on connect and
on every change. Consumer snapshots redact the Exit list and the Lease views, because both contain
relay ports; the cockpit and runner snapshots keep them. `counts.leasable` is computed by the same
predicate the allocator uses, so "is the Pool empty?" cannot drift from allocation.

### 4.5 Security model

- Three roles, three credentials: operator (cookie), runner (pool token), consumer (consumer
  ticket). A ticket carries exactly one role. A consumer cannot issue commands, change config, or
  register an Exit.
- The lease token is an HMAC over Lease, Slot, Exit and expiry, verified offline by the Gateway.
  The username must equal the token's Lease id. Knowing the stable endpoint is not enough to use
  the pool.
- The Gateway listens on loopback only. The Gateway relay binds a private network address by default. A
  public bind is an explicit opt-in with a documented risk: the SOCKS5 bearer token crosses the
  internet in plaintext for the Lease's remaining lifetime.
- The Router holds only `RELAY_TOKEN`, which authorises route registration. It holds no
  `LEASE_SECRET`, so a Gateway relay compromise yields denial, not forged Leases.
- The Gateway re-checks expiry and Exit liveness for open sockets and closes them on a sweep.
- The consumer never learns the Exit's relay port.
- The Pool is a control plane. Traffic does not pass through Cloudflare or the Durable Object.

### 4.6 Lifecycle and failure

- The Slot heals in the background: a failed probe retires an Exit; a dead Child is replaced from
  its Root's bucket; a dead Root takes its subtree and is replaced from the Slot's home bucket; a
  dry bucket ends the Cycle and the Pool's alarm starts a new Slot; three empty metered buys in a
  row pause the bucket.
- Each step has a Lease consequence: a retired Exit loses its Lease (`dead` or `unregistered`), a
  replaced Root loses every Lease in its subtree, a Slot that disconnects sends `slot-gone`, and a
  Slot whose stable endpoint changes sends `gateway-changed`.
- A draining Slot keeps existing Leases and stops receiving new ones.
- A lower demand ends the newest surplus Leases with `demand-reduced`.
- Lost Leases are not replaced. The consumer retries the work with the next Lease it receives.

## 5. What was deployed at the time

- **Pool:** Cloudflare Worker `tuxpool-edge` plus one `PoolObject` Durable Object, live at
  `https://tuxpool-edge.vonii.workers.dev`. The code ships snapshot schema 6, and `prod:check`
  asserts the live snapshot schema, so a deploy that leaves the object on older code fails the
  release gate. `CONSUMER_TOKEN` is set and a consumer ticket mints.
- **Slot:** `.github/workflows/slot.yml` starts a runner, buys Roots and Children, starts the
  Gateway, opens the reverse and admin forwards to the Gateway relay, registers the route, reports
  the stable endpoint, and holds. It reads `TUXPOOL_RELAY_HOST`, `TUXPOOL_RELAY_USER`,
  `TUXPOOL_RELAY_PORT`, `TUXPOOL_RELAY_STABLE_HOST`, `TUXPOOL_RELAY_STABLE_PORT` and
  `TUXPOOL_RELAY_ADMIN_PORT` as variables, and `TUXPOOL_RELAY_SSH_KEY`,
  `TUXPOOL_RELAY_TOKEN` and `TUXPOOL_LEASE_SECRET` as secrets.
- **Consumer:** `@tuxpool/lease-client` in this repo, self-contained (mirrored wire types with a
  compile-time equality test against the canonical protocol). The `cpaa` adapter is merged on
  `cpaa` `main`, not deployed.
- **Gateway relay:** one host, built from `deploy/gateway-relay/cloud-init.yaml` and
  `deploy/gateway-relay/runbook.md`. The Router is `src/tuxler/router.ts`; it serves the stable
  SOCKS endpoint and a loopback admin listener. The host holds only `RELAY_TOKEN`.

## 6. The topology that shipped: one stable endpoint

The review opened with a chain of consequences that all traced back to one choice: the Lease said
`127.0.0.1:N` on the machine that received the tunnel, so the consumer had to run on that machine.
The fix was not to move the Gateway out of the Slot. It was to move the tunnel receiver to a host
the Pool owns and to make the Lease address stable.

### 6.1 The stable endpoint

The Pool deployment runs one Gateway relay. It publishes one SOCKS5 address, for example
`relay.internal:1080`, that every consumer dials from anywhere. The address is stable across Slot
reconnects, Cycles and runners. The default bind is the Gateway relay's private network address; a
public bind is a separate explicit mode.

The endpoint is configuration, not a per-Slot fact. A second Gateway relay needs another address
and its own route table, not a schema change. This change runs one Gateway relay.

### 6.2 Routing without moving verification

The Router cannot know which Slot to dial until it has read the token, and a SOCKS5 client will
not send the token until a method is selected. So the Router answers the greeting itself, then
replays the exchange to the Gateway:

1. The client offers username/password.
2. The Router selects username/password, then reads the username (Lease id) and password (token).
3. The Router base64url-decodes the token payload, reads the `slot` and `lease` claims, looks up
   the Slot's current loopback port, and dials it. An unknown or stale route is a SOCKS failure.
4. The Router replays the client's greeting and auth bytes unchanged. The Gateway selects
   username/password and returns the auth verdict. The Router discards the duplicate method
   selection and forwards the verdict.
5. From then on the Router splices raw bytes. The client's CONNECT is handled by the Gateway and
   never parsed by the Router.

The Router routes on an unverified claim. That is safe because the Gateway refuses a token whose
Slot is not its own, whose username is not the Lease id, whose Exit it does not hold, or whose
Lease has expired. The Gateway remains the only verifier. The Router never learns an Exit's relay
port and never logs the password.

### 6.3 The Gateway stays inside the Slot

The constraint from section 3 did not change: a Tuxler Exit is usable only from the machine that
opened its session, and a GitHub runner has no inbound network. So the Gateway stays in the runner,
bound to loopback, and the runner keeps one outbound SSH reverse forward per Slot. The forward now
lands on the Gateway relay's loopback instead of a consumer machine.

`-R 127.0.0.1:<requested or 0>:127.0.0.1:<gateway-port>` and `GatewayPorts=no` keep the published
port on the Gateway relay's loopback. The runner registers that port with the Gateway relay over a
loopback admin forward and reports only the stable endpoint to the Pool. The loopback port never
appears in a report, a Lease, a snapshot or a cockpit payload.

That separation is what makes a reconnect cheap. A reconnect that lands on a new loopback port
replaces its own route under the same stable endpoint, so healthy Leases are not ended. A host or
port change in the reported endpoint is a real move, and the Pool ends that Slot's Leases with
`gateway-changed`.

### 6.4 The Lease is a per-Exit credential

The Lease id is the SOCKS5 username. The password is the signed token. `(host, port, username)` is
unique again, so two Leases from one Slot coexist in a consumer keyed the way `cpaa` expects, and
the bearer token is not part of a unique key.

The address in every Lease is the stable endpoint. The consumer stores proxies by a non-secret
identity, dials from the laptop, and no longer needs to be colocated with anything. Expiry is
honoured on both sides: the client stops opening connections at `expiresAt` minus a skew, and the
Gateway closes sockets for an expired Lease or one whose Exit is gone. Losses carry a reason the
consumer can act on: `dead`, `expired`, `unregistered`, `slot-gone`, `gateway-changed` and
`demand-reduced`.

### 6.5 The Pool stays a control plane

The Pool still knows every Lease and every stable endpoint, but it carries no proxy bytes. The
Durable Object cannot carry raw TCP without Spectrum, and a hibernating WebSocket is a poor byte
pump. Putting it in the data path would change cost, throughput and the property that consumer
traffic never passes a third party. It stays the control plane: tickets, Demand, Leases,
`lease-lost`, snapshots and commands.

### 6.6 What the change costs

- One new machine is the only new infrastructure. It fails closed per Slot, so the Pool becomes
  unleasable while it is down.
- The Gateway relay sees consumer traffic in SOCKS framing because it terminates the SSH tunnel.
  It does not see a Lease signing secret, so a Gateway relay compromise is denial, not
  impersonation.
- A public bind puts the bearer token on the internet. It is opt-in, documented and not the
  default.
- The credential change is a wire break with no compatibility window. Schema 6 and the vendored
  consumer client must land together.

The old friction is gone: the consumer is not colocated, no router rule is needed, and there is no
bridge process. The cost is one operator-owned host and a single Gateway relay in the path.

## 7. Options considered

| Option | Consumer location | Address | Public port | Code change | Ops cost | Notes |
|---|---|---|---|---|---|---|
| A. Laptop as receiver | Laptop | `127.0.0.1` | Gateway no; one forwarded sshd port | None | One router rule, laptop must be on | Lowest latency, no cloud bill, tied to home network |
| B. Cloud + fixed port per Slot + SSH `-L` from laptop | Laptop | `127.0.0.1` on laptop via forward | No | Small (fixed `-R` port) | One forward per Slot, must stay up | Keeps loopback security, adds a process |
| C. Cloud + Tailscale, bind the tailnet IP | Laptop or cloud | `100.x.y.z` | No | Small (bind host + published host) | Tailscale on both, tailnet auth | Private and NAT-proof, adds a VPN dependency |
| D. Cloud + public Gateway port fenced by firewall | Laptop or cloud | Cloud public IP | Yes, to an allowlist | Small (bind + published host) | Firewall rule follows a changing IP | Weakens "no public port", token still required |
| E. Runner joins the tailnet | Laptop | `100.x.y.z` | No public SSH either | Medium (workflow installs Tailscale) | Tailscale auth in CI | Fully private, more CI moving parts |
| F. Worker relays bytes | Anywhere | Pool address | No | Large | Cloudflare data path, limits, cost | Removes the receiver, but the Pool becomes a data plane |
| G. Central SOCKS gateway in the cloud | Anywhere | Stable cloud address | Depends on fence | Large | Cloud bandwidth, one more hop | Consumer never knows Slots; traffic through operator cloud |
| H. Declare colocation as the product | Same box | `127.0.0.1` | No | None | One operator box | Honest, but forces the browser farm there |

The shipped topology is a Pool-owned version of G: one stable SOCKS endpoint in the cloud, with
the Gateway still inside the Slot. It takes C's private address for the consumer side without
making the consumer the receiver. A and B are the same colocation idea with different NAT
workarounds. C and E add a private network but still put the consumer next to the receiver. D
relaxes the security property. F makes the Pool the data path. H forces the browser farm onto the
receiver. ADR 0003 records why each rejected option lost.

## 8. Questions for the reviewers

These are the questions the review opened. Section 6 and ADR 0003 answer the architecture,
consumer-contract and operations questions; the list is kept as the record of what was open before
the decision.

**Architecture**

1. Is "Gateway inside the Slot, published by an outbound SSH reverse tunnel" the right primitive,
   or should the runner maintain a multiplexed outbound connection to a Gateway relay (the
   Cloudflare Tunnel / connector model), with the Gateway relay handling addressing and auth?
2. Is loopback-only publishing plus a colocated consumer a sound `v1` boundary, or does it
   guarantee that every real consumer becomes an infrastructure project?
3. Should the Lease carry a stable, routable private address (mesh VPN) instead of loopback? What
   would that do to the threat model?
4. Is one listening port per Slot with a constant username and a token-selected Exit a good
   multiplexing design, or should each Lease get its own port or its own socket?
5. Does the Pool belong in the data path (option F/G), or should it stay a control plane?

**Consumer contract**

6. Is "Lease = one Exit" the right unit for a browser automation consumer, or should the consumer
   ask for a "connection" and let the pool decide the Exit? We chose the Exit because a unit of
   work must keep one identity.
7. The constant username plus per-Lease password collided with `cpaa`'s `(host, port, username)`
   uniqueness. Is that a sign the Lease should expose a distinct endpoint per Lease, or is
   widening the consumer key the right adaptation?
8. Is a 30 minute ceiling plus the Slot's hold deadline the right lifetime, or should the consumer
   negotiate it?
9. What should happen when a consumer lowers `parallel`? Today surplus Leases stay until released;
   no `lease-lost` reason fits, so the client owns it. Is that acceptable?

**Operations**

10. Where should the Gateway relay live for a single-operator deployment, and who patches it?
11. How should the Gateway relay be addressed: fixed IP, DNS, mesh name? How is a changing home IP
    handled?
12. Is one SSH child per Slot the right fault domain, or should the tunnel be supervised by a
    separate agent?
13. How should the SSH key and the consumer token be rotated without touching every Slot?
14. Is it acceptable that the Gateway relay sees all consumer traffic in plaintext SOCKS framing
    (it terminates the SSH tunnel)? What would end-to-end encryption between consumer and Gateway
    look like?

**Scale and reliability**

15. With N Slots and M consumers, what breaks first: port allocation, the Pool's snapshot size, the
    alarm, or the SSH child count?
16. Is a Durable Object the right place for the Lease registry, given hibernation, alarms and
    WebSocket limits?
17. What is the failure story when the Gateway relay is down? Today every Slot reports `gateway:
    null` and the Pool stops leasing, which is safe but means the whole pool is unusable until it
    returns.

## 9. What is proven, what is not

Proven locally and in CI:

- Gateway SOCKS5 with per-Lease username auth, wrong username, wrong token, wrong Slot, expired
  token, unknown Exit, socket cap, the sweep for an expired Lease or a removed Exit, DNS
  pass-through and the loopback peer check.
- Router stable endpoint: `POST /v1/route` registration, idempotence, expiry, eviction on a
  refused dial, greeting and auth replay, malformed or non-username/password greetings,
  undecodable tokens, unknown Slots, stale routes, total and per-source caps, and the absence of
  `LEASE_SECRET`.
- Tunnel: the exact SSH arguments (`127.0.0.1` bind, `GatewayPorts=no`, `ExitOnForwardFailure`,
  admin `-L`, key pinning), allocation parse, route registration before the endpoint is reported,
  the capped jittered reconnect, a replaced route under an unchanged endpoint, the deadline
  clearing the endpoint, and stop closing both forwards.
- Pool: one Exit one Lease, parallel bound, country match, release, expiry, hold shrink, demand
  reduction newest first, the re-offer rule, a gateway move ending Leases with `gateway-changed`,
  the post-sign race, persist before send, one terminal event per Lease, `leaseErrors`, and
  consumer snapshot redaction.
- Lease client and `cpaa` adapter: a fake socket and a fake database prove the skew stop, release,
  `gateway-changed` and `demand-reduced`, an unknown reason ignored, the Lease id as username, two
  Leases from one Slot coexisting under `(host, port, username)`, the insert-time probe and the
  migration that removes ephemeral rows first.
- Cockpit: the Lease column shows the id and hides the token, and `leaseErrors` appears when it is
  non-zero.
- At the time, the repository checks (`npm test`, `npm run lint`, `npm run verify:worker`,
  `npm run e2e:browser`) passed on the integration branch; the runtime seam is now
  `npm run verify:server`.

Not proven, and tracked as live tickets:

- **Ticket 04, throwaway Gateway relay proof.** One real Slot, one real Exit, the reverse tunnel
  to the Gateway relay's loopback, and the harness on that Gateway relay: one request returns the
  Exit's address, and killing the Exit moves the next request to a fresh Lease with a different
  address. The harness must run on the Gateway relay host, because the published port is loopback
  there.
- **Ticket 07, off-host proof through the stable endpoint.** The harness runs on the operator's
  laptop, outside the Gateway relay, with no port forward, local receiver or bridge. It proves the
  stable address, two Leases from one Slot dialable at once, bytes in and out, a rough per-Slot
  rate, and a firewall that still exposes only SSH.
- **Ticket 17, end-to-end proof with `cpaa` on the laptop.** Schema-6 Leases through the stable
  endpoint, proxy rows keyed by the Lease id, a passing insert-time probe, `gateway-changed` and
  `demand-reduced` removing a row, an unknown reason not throwing, and the token absent from logs,
  unique keys and rendered screens.
- The prune-driven Lease loss path is unit-tested only, because the prune route clamps its TTL.

All three live tickets are `ready-for-human`; none has been run as of this brief.

## 10. Appendix

### Wire contract (the parts a consumer sees)

```ts
// POST /v1/ticket  Authorization: Bearer <consumer token>
{ role: "consumer" } -> { ticket: string, expiresAt: number }

// WS /v1/socket?ticket=...
// client -> server
{ type: "demand", parallel: 8, country: "US" }
{ type: "release", id: "lease-..." }
// server -> client
{ type: "hello", ... }
{ type: "snapshot", snapshot: { counts, slots, exits: [], leases: [], ... } }
{ type: "lease", lease: { id, slot, exitIp, gateway, username, password, country, issuedAt, expiresAt } }
{ type: "lease-lost", id, reason: "dead" | "expired" | "unregistered" | "slot-gone" | "gateway-changed" | "demand-reduced" }
```

`username` is the Lease id. `gateway` is the stable endpoint, never a Slot's loopback port.

### Repository map

| Path | Role |
|---|---|
| `packages/protocol/src/index.ts` | Lease, LeaseView, roles, message unions, `SNAPSHOT_SCHEMA` |
| `src/pool/core.ts` | Lease table, Demand, allocator calls, loss paths, expiry, snapshots |
| `src/edge/leases.ts` | Pure allocator, `countLeasable`, parallel bounds |
| `src/tuxler/gateway.ts` | SOCKS5 Gateway with per-Lease token auth |
| `src/tuxler/socks.ts` | SOCKS5 server and multi-Exit dialing |
| `src/tuxler/router.ts` | Gateway relay Router: stable endpoint, route table, splicing, admin |
| `src/tuxler/router-config.ts` | The Router's fail-closed environment contract |
| `src/tunnel.ts` | Outbound SSH reverse and admin forwards, allocated-port parse |
| `src/tunnel-publish.ts` | Route registration, heartbeat refresh, reconnect and deadline |
| `src/runner.ts` | Gateway start, tunnel publish, `holdUntil`, reports, stop order |
| `packages/lease-client/src/` | Consumer client, self-contained |
| `web/src/ExitTable.tsx` | Cockpit lease column and count |
| `scripts/edge-check.mts` | Pool server lease seam |
| `deploy/gateway-relay/` | Cloud-init template, runbook, Router unit and environment example |
| `.scratch/gateway-endpoint/spec.md` | The spec that moved the receiver to the Gateway relay (removed from the tree; available in git history) |
| `.scratch/slot-gateway/spec.md` | The earlier spec, kept as history (removed from the tree; available in git history); ADR 0003 records the supersession |

On the `cpaa` side:

| Path | Role |
|---|---|
| `packages/proxy-providers/src/adapters/tuxpool.ts` | Adapter and background Lease pump |
| `packages/proxy-providers/src/leaseClient/` | Vendored copy of the lease client |
| `packages/proxy-providers/src/registry.ts` | Registration, ordered before the free provider |
| `apps/api/src/index.ts` | Pump start and stop |
| `apps/api/src/jobs/proxyRefresher.ts` | Excludes Lease rows from re-testing |
| `packages/db/prisma/schema.prisma` | `(host, port, username)` unique key; the token is not indexed |

### The thesis, and the answer

The original design kept the Exit's bearer address off the network and localized the data path, at
the cost of requiring the consumer to be colocated with the tunnel endpoint. That was a clean
security property, but it made the consumer's deployment topology a property of the pool.

The shipped answer keeps the security property and removes the colocation. The pool exposes one
stable, authenticated endpoint on a host it owns. The Gateway stays inside the Slot, so the Exit's
relay port never leaves the runner, and the Durable Object stays out of the data path. The
consumer dials the stable endpoint from anywhere and never runs next to the tunnel.
