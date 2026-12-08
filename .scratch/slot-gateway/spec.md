# Gateway in the Slot and the Lease Feed

**Status:** ready-for-agent

## Problem Statement

The Pool holds Exits, but the operator's automation cannot use them. An Exit is bound to
the machine that opened its session: a different machine is refused at the relay port, and
the Exit dies when the session ends. The port also speaks Tuxler's own framing, not SOCKS5.
So the only code that can use an Exit is code running inside the Slot that holds it.

Today the cockpit is the only consumer of the Pool. The operator can watch Exits appear
and disappear, and still cannot point a browser or an automation script at the Pool.

Supply is also bursty. Tuxler gives Exits while the Bucket has Changes and then goes quiet.
A normal proxy pool makes the consumer wait or fail when the Pool is empty, and the
operator's automation would time out instead of continuing when supply returns.

The previous Gateway plan failed for this reason. It dialled runner-held Exits from the
operator's machine. Eight live Exits refused that machine in one test window, while the
runner's own check on the same Exits worked. The plan was rewritten rather than patched.

## Solution

The Gateway moves into the Slot, and the Pool pushes Leases to the consumer.

Each Slot runs a Gateway next to its sessions. The Gateway speaks SOCKS5 with
username and password, and it dials only the Exits that Slot holds. The Slot publishes the
Gateway on the operator's relay host through an outbound tunnel, so no machine opens an
inbound port to the internet.

The Pool object becomes the Lease registry and the push feed. The consumer says how much
work it can run in parallel. The Pool sends one Lease for each live Exit, up to that
demand. A Lease carries the Gateway address and a signed credential. One Exit, one Lease.
The consumer points its browser at the Lease the same way it points at any other proxy.

When an Exit dies, the Pool sends `lease-lost`. The consumer stops using it and retries the
work with the next Lease. When the Pool has nothing live, it sends nothing, and the consumer
waits instead of failing. When new supply arrives, the Pool pushes it at once.

The Slot keeps healing itself in the background. A probe sweep retires a dead Exit. A dead
child is replaced from its parent's Bucket. A dead Root takes its subtree, so the Root is
replaced from the Slot's home Bucket. When the home Bucket is dry, the Cycle ends and the
pool's alarm starts a new Slot with a fresh egress address.

The result: the operator points `cpaa` at the Pool, and `cpaa` runs as many parallel units
as there are live Exits, with no manual step and no exit handed to two units.

## User Stories

1. As an automation operator, I want to ask the Pool for a Lease and receive a proxy
   address, so that my browser can use the Pool without knowing anything about Tuxler.
2. As an automation operator, I want a Lease to pin exactly one egress IP, so that a unit
   of work keeps one identity from start to finish.
3. As an automation operator, I want the Pool to tell me when my Lease's Exit is gone, so
   that my code can retry instead of failing with a mystery.
4. As an automation operator, I want the Pool to tell me when my Lease is about to expire,
   so that I can finish or checkpoint before it disappears.
5. As an automation operator, I want to ask for a Lease while the Pool is empty and have the
   request wait for supply, so that "zero Exits right now" is a pause, not an error.
6. As an automation operator, I want the Pool to push a Lease the moment an Exit becomes
   live, so that no supply sits idle while my queue is waiting.
7. As an automation operator, I want to declare how many units I can run in parallel, so
   that the Pool issues exactly that many Leases and no more.
8. As an automation operator, I want to run many browsers in parallel, each on its own
   Lease, so that throughput grows with the Pool instead of being capped by one address.
9. As an automation operator, I want to give a Lease back as soon as a unit finishes, so
   that the Exit goes to the next unit instead of being held for nothing.
10. As an automation operator, I want a Lease I never used to return to the Pool when my
    connection drops, so that a crash does not waste an address.
11. As an automation operator, I want the same Exit never to be handed to two Leases at
    once, so that two units never share one identity.
12. As an automation operator, I want the Gateway to refuse a Lease whose Exit has stopped
    answering, so that I learn at connect time instead of mid-page.
13. As an automation operator, I want the Gateway to refuse a credential it did not issue,
    so that knowing the address is not enough to use the Pool.
14. As an automation operator, I want the Gateway to refuse a Lease that belongs to another
    Slot, so that a leaked credential cannot reach a different egress IP.
15. As an automation operator, I want DNS resolved at the Exit, so that my real address is
    not leaked in lookups.
16. As an automation operator, I want a Lease to name the country of its Exit, so that I can
    request US addresses and trust the label.
17. As an automation operator, I want to request a country when I declare demand, so that
    the Pool only sends Leases that match the work.
18. As an automation operator, I want the Pool to send nothing when no Exit matches my
    country, so that I do not receive an address I cannot use.
19. As an automation operator, I want to read how many Exits are live and how many are
    leased without opening the cockpit, so that my scheduler can size itself.
20. As an automation operator, I want my app to work from the relay host today and from
    another host on the private network later, so that moving it is not a rewrite.
21. As an automation operator, I want the Pool token and the consumer credential to be
    different secrets, so that a consumer cannot command Slots or change config.
22. As an automation operator, I want the traffic to go straight from my app to the Slot,
    so that it does not pass through a third party.
23. As an automation operator, I want the Slot to open no public port, so that the Pool
    cannot be used by strangers.
24. As an automation operator, I want the Slot to publish its Gateway through an outbound
    tunnel, so that a GitHub runner with no public address can still serve me.
25. As an automation operator, I want a Slot that dies to be replaced within seconds, so
    that a runner crash is a short gap, not an outage.
26. As an automation operator, I want a dead child Exit replaced from its parent's Bucket,
    so that one failure does not cost a whole Root.
27. As an automation operator, I want a dead Root and its subtree replaced from the Slot's
    home Bucket, so that a broken tree heals as a tree.
28. As an automation operator, I want a Slot whose Bucket is dry to end its Cycle and hand
    over to a fresh Slot, so that a spent address does not squat on the Pool.
29. As an automation operator, I want a Slot that buys nothing new three times in a row to
    pause, so that the account is not burned against a wall.
30. As an automation operator, I want every live Exit to be either leased or offered, so
    that no address is wasted.
31. As the operator, I want to see in the cockpit which Exits are leased and to whom, so
    that I can tell "no supply" from "supply in use".
32. As the operator, I want a drained Slot to stop taking new Leases, so that scale-down
    never cuts off work in progress.
33. As the operator, I want the cockpit to stay the place for commands and history, so that
    the consumer feed does not become a second control plane.
34. As the operator, I want the Slot to report the Gateway address it published, so that
    the Pool never sends a Lease with a dead address.
35. As the operator, I want a failing relay, a missing runner, or a refused login to show
    as "no supply", so that I can tell a broken Pool from an empty one.
36. As the operator, I want the existing commands and the existing cockpit to keep working,
    so that this change adds a consumer without taking away control.

## Implementation Decisions

### The Gateway is per Slot, not global

One Gateway process runs inside each Slot, in the same process that holds the Exits. It is
started after the first Exits are held and stopped when the Cycle ends. It never dials an
Exit from another Slot.

This is forced by the measured binding. An Exit is usable only from the machine that opened
its session, so the door and the session must be the same machine. A global door on the
operator's machine was tested and refused.

The Gateway binds loopback only. It is reached through an outbound SSH reverse tunnel to the
relay host, so the Slot opens no inbound port, and the relay host opens no public port. The
tunnel publishes one port per Slot and reports it. The Lease carries the absolute
`host:port` the consumer dials, so a later move off loopback does not change the contract.

The tunnel is a child process of the runner. The runner parses the allocated port from the
tunnel's output and reports it. The Pool issues Leases only for Slots that have reported a
Gateway. A Slot that loses its tunnel stops receiving Leases.

`v1` assumes the consumer runs on the relay host, which is why the published host is
`127.0.0.1`. The field is still carried in full so a remote consumer can be added without a
new contract.

### The Gateway speaks SOCKS5 with a signed credential

The Gateway listens on one port and serves every Exit the Slot holds. The SOCKS5 username is
a constant, `lease`. The password is a lease token. The credential selects the Exit, so one
port serves the whole Slot.

The token is a compact payload with a base64url HMAC, verified offline with a shared
secret. It names the Lease, the Slot, the Exit key, and the expiry. The token must fit in
255 bytes, the SOCKS5 password limit.

The Gateway refuses a token when the HMAC is wrong, when it has expired, when the Slot in
the token is not this Slot, or when the Exit key is not one this Slot still holds. Knowing
the address is therefore not enough to use the Pool.

The Exit's relay port is a bearer credential while the Exit is alive, so the Gateway never
returns a relay port to a consumer. The consumer only ever sees the Gateway address and the
lease token.

DNS is resolved at the Exit. The consumer uses `socks5h`, and the Gateway forwards the host
name in the tunnel header instead of resolving it locally.

### A Lease is the unit

A Lease is reserved for one consumer from issue until release, loss, or expiry. The Pool
never re-points an active Lease at a different Exit.

```ts
export interface Lease {
  id: string;
  /** The Slot that holds the Exit and runs the Gateway. */
  slot: string;
  /** The registry key of the Exit, `ip:port`. */
  exit: string;
  /** The Exit's egress identity, for the consumer's records. */
  exitIp: string;
  /** The address the consumer dials; published by the Slot's tunnel. */
  gateway: { host: string; port: number };
  /** SOCKS5 username. Constant, so a proxy row is easy to build. */
  username: "lease";
  /** SOCKS5 password. The signed token. */
  password: string;
  /** The Exit's country, or null when the Slot did not say. */
  country: string | null;
  issuedAt: number;
  /** The earlier of the Exit's rotation deadline and the lease ceiling. */
  expiresAt: number;
}
```

A Lease expires at the earlier of the Slot's rotation deadline and a ceiling, `maxLeaseMs`,
which defaults to 30 minutes. The Pool sends `lease-lost` with reason `expired` at that
point, and the consumer must not keep using the token. The Gateway also refuses an expired
token, so the rule holds even if a message is lost.

A Lease is lost when its Exit is unregistered, evicted as a duplicate, pruned, or reported
dead, and when its Slot disconnects. A lost Lease is not replaced. The consumer retries the
work with the next Lease it receives.

### Demand is declared and pushed

The consumer joins the Pool feed with a consumer ticket and declares demand:

```ts
// Added to the existing ClientMessage union.
| { type: "demand"; parallel: number; country?: string | null }
| { type: "release"; id: string }

// Added to the existing ServerMessage union.
| { type: "lease"; lease: Lease }
| { type: "lease-lost"; id: string; reason: "dead" | "expired" | "unregistered" | "slot-gone" }
```

The Pool keeps at most `parallel` active Leases per consumer. When a Lease is released or
lost, the allocator offers another live Exit if one exists and matches the requested
country. When no Exit qualifies, the Pool sends nothing. The consumer waits; it does not
poll and it does not time out at the protocol level. A socket close releases every Lease
that consumer held.

The allocator is a pure function over the current Leases, the live Exits, and the consumer
demands. It is the only place that decides who gets what, so exclusivity is proven in one
test. Demand is bounded by the number of live Exits and by a configured maximum.

The feed reuses the existing Pool WebSocket and its snapshot. A consumer receives a snapshot
on connect and a fresh snapshot on every change, the same as the cockpit. Supply state is
read from `counts.leasable`, so there is no separate "pool is empty" message to drift.

### The consumer is a third role

The Worker gains a consumer token, separate from the operator token and the runner token.
A verified ticket carries role `consumer`. A consumer may declare demand, release a Lease,
and read snapshots. It may not issue a command, change config, or register an Exit.

The Pool object gains a `leases` table and the allocator runs after every register,
unregister, report, and prune. Lease expiry joins the existing alarm. The snapshot gains a
`leases` array and a leased count, and the snapshot schema is bumped so a release can prove
the live object is on the new contract.

### The heal ladder already exists and is wired to Leases

The probe sweep, the registry retirement, `decideRotation`, and the refill path already
implement the ladder. This change adds the Lease consequence at each step:

- An Exit that fails its probe is retired and unregistered, which loses its Lease.
- A dead child is replaced from its parent's Bucket; the new Exit is a new Lease.
- A dead Root takes its subtree; every Lease in the subtree is lost, and the Root is
  replaced from the Slot's home Bucket.
- A dry home Bucket ends the Cycle; the Pool sends `slot-gone` for every Lease on that Slot,
  and the alarm starts a new Slot.
- Three metered empty buys in a row pause the Bucket for five minutes. That counter lives in
  `src/supply.ts` and is not changed here.
- A draining Slot stops receiving new Leases and finishes the Leases it has.

### cpaa consumes through one adapter

The consumer side is one small package in this repo, a lease client that connects, declares
demand, yields Leases, and reports loss. `cpaa` adds one provider adapter that inserts each
Lease as a proxy row and removes the row on loss. No change to `cpaa`'s core, schema, or
queue is part of this spec.

## Testing Decisions

A good test drives the public surface: WebSocket messages for the feed, SOCKS bytes for the
Gateway. It does not reach into the allocator's internals to assert a decision it could
observe from a Lease message.

The feature extends two existing seams. No new seam is introduced for the control path or
the data path.

### Seam one: the Pool wire contract

`scripts/edge-check.mts` already drives the Worker and the Durable Object over HTTP and
WebSocket against local workerd, and CI runs it with `npm run verify:worker`. Extend it with
a consumer scenario:

- A consumer ticket is accepted, and an operator token cannot open a consumer feed.
- A consumer that declares `parallel: 3` receives at most three Leases.
- Two consumers never hold the same Exit at once.
- Releasing a Lease makes the allocator offer another live Exit when one exists.
- With no live Exit, the consumer receives no Lease and no error.
- When a Slot disconnects, its Leases are lost with reason `slot-gone`.
- The snapshot contains the Lease and a leased count.

Prior art: the existing 13 checks in the same script, and `src/edge/pool-object.test.ts` for
the allocator and the expiry path in the alarm.

### Seam two: the Gateway's SOCKS surface

`src/tuxler/socks.ts` already serves one Exit on a loopback port, and `src/tuxler/socks.test.ts`
proves the handshake. `src/tuxler/fake-relay.ts` is a real local relay, so the data path can
be driven end to end with no network.

Extend the SOCKS seam to serve many Exits behind a credential:

- A connect with a valid token reaches the target, and the target sees the Exit's identity.
- A wrong password, a wrong Slot, an expired token, and an Exit the Slot no longer holds are
  each refused with a readable SOCKS5 reply.
- A token for an Exit held by another Slot is refused.
- A host name is passed through unresolved, so the Exit resolves it.
- The listener refuses a peer outside its allowlist.

Prior art: `src/tuxler/socks.test.ts` and `src/tuxler/fake-relay.ts`.

### The tunnel is proven live, not in a unit test

The SSH reverse tunnel cannot be faked in CI, so it is proven once, by hand, on a real Slot
against a real relay host. The ticket records the Slot, the published port, the Exit, and
the address the echo endpoint returns. A failure is reported as "could not run", never as a
pass.

### Checks

- `npm test` for the Gateway, the token, the allocator, and the lease expiry.
- `npm run verify:worker` for the consumer feed and the snapshot.
- `npm run e2e:browser` for the cockpit view of leased Exits.
- The named live check for the tunnel and one real Exit from the relay host.

## Out of Scope

- The `cpaa` adapter itself. It is a separate repo and a separate change.
- HTTP CONNECT as a second door on the same port. `cpaa` speaks SOCKS5, so this waits.
- A stable global endpoint. The consumer talks to the Pool feed and dials each lease's
  Gateway directly.
- Remote consumers that are not on the relay host. `v1` assumes the consumer is local to it.
- A public Gateway, multiple Tuxler accounts, billing, and a hosted service.
- The 24 hour session lifetime measurement. The build holds until dead, which is correct for
  both a short and a long session.
- Depth 2. It is flaky, so the shape stays at depth 1 with a branch factor.
- Changing the supply counter, the rotation thresholds, or the slot shape defaults.

## Further Notes

`GLOSSARY.md` needs two corrections when this ships. **Gateway** is no longer one global
address. Each Slot runs its own, and the consumer reaches it through the Pool feed. **Lease**
gains the signed credential and the loss event, so the definition should name both.

The superseded `gateway` feature asked for a local process that dials runner Exits. That
premise was disproved. This spec replaces it rather than amending it.

The build order is the Gateway primitive and its token, then the runner starting and
reporting it, then the Pool's Lease table and consumer role, then the lease client, then the
tunnel, then the cockpit view, then the live proof. The first four can be built and tested
without a tunnel, which keeps the risky network step last.

Supply does not wait for demand. The Slot fills its configured shape whether or not a
consumer is attached, because an Exit costs one Change when it is bought and nothing while
it is held. The cost of an idle Pool is therefore the Changes spent to fill it, not time.
If the operator wants demand to gate buying, that is a separate policy change.

The Glossary's **Bucket**, **Change**, **Root**, **Child**, **Cycle**, and **Supervisor**
keep their current meanings.
