# ADR 0003: the Pool owns the consumer-facing endpoint

- **Status:** Accepted
- **Date:** 2026-12-08
- **Supersedes:** the topology choice in `docs/slot-gateway-review.md` (option H, colocation with
  the receiver host) and the `v1` colocation assumption in `.scratch/slot-gateway/spec.md` under
  "The Gateway is per Slot, not global" (the spec was removed from the tree; it is available in
  git history). Both are kept as history; this ADR records the supersession.
- **Related:** `.scratch/gateway-endpoint/spec.md` D1, D2, D10 and D12 (the spec was removed
  from the tree; it is available in git history prior to the cleanup commit); ADR 0001 (the pool
  exists over Tuxler); ADR 0002 (one authoritative state machine).

## Context

A Tuxler Exit is usable only from the machine that opened its session, and a Slot Runner (a
local Docker container by default, originally a GitHub Actions runner) has no inbound network.
So the Gateway has to run inside the Slot, the Slot has to publish it outbound, and something
has to receive that publish.

The first implementation put the receiver on the operator's machine and wrote `127.0.0.1:<port>`
into every Lease. That kept the Exit's bearer port off the network, but it made the consumer's
deployment a property of the pool. If the consumer ran on a laptop, the tunnel had to land on the
laptop, which needed a router port forward, a pinned LAN address and a stable public IP. If the
receiver was a cloud host, the consumer had to move there too, and the consumer is a browser farm,
not a small daemon. If the consumer stayed on the laptop and the receiver was in the cloud,
something had to bridge them. No topology kept all three of consumer on the laptop, no router
configuration and no bridge.

The Pool already knew every Lease and every Gateway address, but it carried no traffic. The
Pool server stays a control plane and does not carry raw proxy bytes. Making the Pool the data
path would change cost, throughput and the property that consumer traffic never passes a third
party.

That left three questions:

1. Who owns the consumer-facing endpoint?
2. Where does the Gateway run?
3. Does the Pool server carry proxy bytes?

## Decision

### 1. The Pool owns one consumer-facing endpoint

The deployment runs one Gateway relay, a host the operator controls, with one stable SOCKS5
address that every consumer dials from anywhere. A Router on that host reads the SOCKS5 greeting
and username/password authentication, decodes the token payload only to read the `slot` and
`lease` claims, looks up the Slot's current loopback port, and splices the connection to that
Slot's Gateway. The Router answers the greeting itself, replays the client's greeting and auth
bytes unchanged, discards the Gateway's duplicate method selection, forwards the verdict, and
then copies raw bytes.

The endpoint is stable across Slot reconnects, Cycles and runners. The Gateway relay binds its
private network address by default. A public bind is an explicit opt-in with a documented risk:
the bearer token crosses the internet in plaintext for the Lease's remaining lifetime.

The Gateway relay holds only `RELAY_TOKEN`, which authorises route registration. It never reads
`LEASE_SECRET`, so a Gateway relay compromise yields denial, not forged Leases.

### 2. The Gateway stays inside the Slot

The Gateway remains the only verifier. It runs in the runner, bound to loopback, and checks the
HMAC, that the SOCKS5 username equals the token's Lease id, that the token names this Slot, that
the Exit is still held, that the Lease has not expired, and that the Lease is under its socket
cap. It also sweeps open sockets and closes one whose Lease expired or whose Exit is no longer
held.

The runner keeps one outbound SSH child per Slot. The child carries a reverse forward to the
Gateway relay's loopback and one loopback local forward to the Gateway relay's admin listener. The
runner registers `{ slot, port }` with `POST /v1/route`, and only after that succeeds does it
report the stable endpoint to the Pool. The per-Slot loopback port never appears in a report, a
Lease, a snapshot or a cockpit payload.

A reconnect that lands on a new loopback port replaces the route under the same stable endpoint,
so healthy Leases survive. A change to the reported host or port is a real move, and the Pool ends
that Slot's Leases with `gateway-changed`.

### 3. The Pool server stays out of the data path

The Pool remains a control plane. It mints tickets, tracks Demand, issues and persists Leases,
sends `lease-lost`, and publishes snapshots and commands. It carries no proxy bytes. The Lease
contract moves to schema 6: the username is the Lease id, the address is the stable endpoint, and
the loss reasons grow `gateway-changed` and `demand-reduced`.

## Alternatives considered

- **Consumer colocation (the previous design).** The consumer runs on the machine that receives
  the tunnel, and the Lease stays `127.0.0.1:<port>`. Rejected because it makes the consumer's
  deployment topology part of the pool. Keeping `cpaa` on a laptop then needs a router rule, a
  pinned LAN address and a stable public IP; moving the receiver to the cloud forces a browser
  farm there; splitting the two needs a bridge. It also keeps a dynamic published port that a
  remote consumer has to forward per Lease. The security property was good, but the product cost
  was not.
- **The Pool carries the bytes.** The Pool server relays framed bytes over WebSockets.
  Rejected because a WebSocket is a poor byte pump for long-lived proxy connections, and the
  change would alter cost, throughput and the "traffic never passes a third party" property,
  turning a control-plane failure into a data-plane failure. The original Cloudflare design
  also rejected this because a Durable Object cannot carry raw TCP without Spectrum and would
  put every proxied byte through Cloudflare.
- **Cloudflare Tunnel.** The runner publishes its Gateway through `cloudflared` instead of SSH.
  Rejected because the tunnel terminates at Cloudflare, so Cloudflare becomes the data path and
  sees the bearer token. It publishes a service behind a hostname; it does not provide the
  token-claim routing, the private bind, or an operator-owned machine that the Router needs. The
  consumer would also need either a public hostname or `cloudflared` itself, which is the
  bridge problem again. It replaces one operator host with a third-party edge without removing
  the verification or routing work.
- **Cloudflare Spectrum.** A Spectrum application proxies raw TCP to the Gateway relay. Rejected
  because it is a paid edge product that puts every byte through Cloudflare, needs a public hostname and
  a Cloudflare-side configuration, and still leaves the control plane with
  no routing logic. It buys raw TCP at the edge but not the token-based route table, the private
  default bind, or an operator-controlled host. The topology and cost change are larger than one
  small Gateway relay, for a problem the Gateway relay already solves.

## Consequences

**Good.** The consumer runs on the laptop with no router rule, no local receiver and no bridge.
Every consumer configures one stable address, and every Lease from one Slot is a distinct proxy
row keyed by a non-secret identity. The Gateway remains the only place that verifies a token, and
the Exit's relay port never leaves the Slot. A Gateway relay compromise cannot mint a Lease. A
tunnel reconnect under the same endpoint does not end healthy Leases.

**Costs.** The Gateway relay is a new single point of failure. It fails closed per Slot, so the
Pool becomes unleasable while the Gateway relay is down, which is the same failure mode as the old
receiver on a machine that is easier to keep up. The route table is in memory and rebuilds from
registrations after a restart. The credential change is a wire break with no compatibility
window, so schema 6 and the vendored consumer client land together. The Gateway relay sees consumer
traffic in SOCKS framing because it terminates the SSH tunnel; it does not see a signing secret.

**Risks accepted, explicitly.**

- A public bind exposes the bearer token in transit. It is opt-in, documented, and not the
  default. The firewall, the socket caps and the 30 minute TTL bound the exposure; they do not
  remove it.
- Route registration can be spoofed by a party holding the route token. That yields denial, not
  impersonation.
- A second Gateway relay is not built in this change. The route table and configuration allow one,
  but sharding is separate work.

**Open evidence.** The live proofs are tracked as tickets 04 (throwaway Gateway relay), 07
(off-host through the stable endpoint) and 17 (end to end with `cpaa` on the laptop). None has been run as
of this ADR. The local seams prove the Router, Gateway, tunnel, Pool and consumer client; they do
not prove a real Slot to consumer request.
