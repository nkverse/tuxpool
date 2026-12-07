# Gateway and elastic pool

Status: ready-for-agent

## Problem Statement

The pool holds **exits**, but nothing can use them. The address in the registry is
`(relay host, port)` and it speaks Tuxler's own XOR-0x73 framing, not HTTP CONNECT or
SOCKS5; an exit's port has no credentials, so the port itself is the bearer token while the
session lives. There is no consumer-facing relay anywhere in the codebase — it was designed
in the README and never written. So the operator can watch exits come and go in the cockpit
and still cannot point a browser or an automation script at a single `ip:port` and use the
pool.

The pool is also not autonomous in the way it needs to be. Exits are never guaranteed and
never stable: Tuxler hands them out on demand and takes them back. The operator wants a pool
that is always as full as Tuxler will allow, that keeps acquiring fresh addresses instead of
stagnating, and that lets consumers take whatever is live right now without the consumer
knowing or caring which underlying exit it landed on. Today the only scheduler is a
`*/10 * * * *` cron that dispatches missing slots, self-re-dispatching chains stop at
`maxCycles`, and nothing scales, rotates, or re-homes in response to demand.

## Solution

Two pieces, one contract.

**The Gateway** is a single local process on the operator's machine that turns whatever exits
are live into **leases** and serves them over SOCKS5, with HTTP CONNECT as a compatibility
door on the same port. A consumer asks for a lease through an API, receives a port plus the
egress IP behind it, and uses that port like any other proxy. The Gateway is the only
authenticated door into the pool; it never hands out a dead exit and never gives the same
exit to two leases. A fixed local port remains available for manual browsing, where each new
connection picks a live exit.

**The elastic pool** keeps supply matched to demand without an operator. A reconcile loop
inside the pool's Durable Object replaces dead slots within seconds, scales the slot count up
while acquisitions are clean and down by draining slots whose leases are done, and ends each
cycle early when its bucket is dry or its exits have thinned. Cycles are short
(`hold 30`) so addresses are fresh rather than stale, staggered so rotations do not land
together, and the Gateway stops admitting new leases to a slot that is about to rotate.

The result: the operator points an automation at the API, gets as many exits as Tuxler is
currently willing to give, and the pool keeps that true while nobody is watching.

## User Stories

1. As an automation operator, I want to ask the Gateway for a lease and receive a proxy
   address, so that my browser can use the pool without knowing anything about Tuxler.
2. As an automation operator, I want a lease to pin exactly one egress IP, so that a task's
   identity does not change underneath it.
3. As an automation operator, I want to be told when my lease's exit is gone, so that my code
   can decide whether to restart the flow instead of failing mysteriously.
4. As an automation operator, I want to be told when my lease's exit is scheduled to be
   replaced, so that I can finish or checkpoint before it disappears.
5. As an automation operator, I want to ask for a lease while the pool is momentarily empty and
   have the request wait for supply, so that "zero exits right now" is a pause rather than an
   error.
6. As an automation operator, I want to fail fast instead of waiting, so that a queue that will
   not clear does not silently stall my work.
7. As an automation operator, I want to run many browsers in parallel, each on its own lease,
   so that throughput grows with the pool instead of being capped by one address.
8. As an automation operator, I want a usage endpoint that tells me how many exits are live and
   how many leases are in use, so that I can size my parallelism to what actually exists.
9. As an automation operator, I want to give a lease back when I am done, so that the exit
   returns to the pool instead of being held for nothing.
10. As an automation operator, I want the port I was given to speak SOCKS5 without credentials,
    so that Playwright and Chromium can use it with a one-line proxy option.
11. As an automation operator, I want that same port to speak HTTP CONNECT, so that tools which
    only understand HTTP proxies work too.
12. As an automation operator, I want DNS resolved at the exit rather than on my machine, so
    that my real address is not leaked in lookups.
13. As an automation operator, I want the Gateway to refuse to hand me an exit that has stopped
    answering, so that a lease is always usable when it is issued.
14. As an automation operator, I want the same exit never to be handed to two leases at once,
    so that two identities never share an address.
15. As an automation operator, I want a lease that dies to be reported as lost rather than
    silently re-pointed at a different IP, so that I never unknowingly change identity
    mid-task.
16. As an automation operator, I want the option to ask for the freshest address rather than
    the longest-lived one, so that I can choose churn when I want it.
17. As an automation operator, I want the default lease to be the exit with the most time left,
    so that my task is least likely to be interrupted.
18. As the operator, I want one fixed local port that always routes through a live exit, so that
    I can point my own browser at the pool without calling an API.
19. As the operator, I want that fixed port to survive exits dying, so that manual browsing
    does not break every few minutes.
20. As the operator, I want the pool to replace a slot that died within seconds, so that a
    runner crash is not a ten-minute outage.
21. As the operator, I want the pool to stop depending on a ten-minute cron, so that refill
    latency is bounded by the runner's startup, not by the scheduler.
22. As the operator, I want the pool to grow on its own when leases are waiting, so that demand
    pulls supply instead of me dispatching runners by hand.
23. As the operator, I want the pool to stop growing when Tuxler stops giving distinct
    addresses, so that I do not burn the account against a wall.
24. As the operator, I want the pool to try again after a cooldown rather than give up, so that
    a momentary dry spell is not treated as a permanent cap.
25. As the operator, I want the pool to shrink by draining a slot only after its leases are
    released, so that scaling down never cuts off work in progress.
26. As the operator, I want each cycle to end early when its bucket is dry or its exits have
    thinned, so that a slot with nothing left to offer does not squat on capacity.
27. As the operator, I want slot cycles staggered, so that the pool does not lose a large share
    of its exits at the same instant.
28. As the operator, I want a Gateway that stops admitting new leases to a slot that is about to
    rotate, so that handover costs existing consumers nothing.
29. As the operator, I want addresses to be fresh rather than long-lived, so that nothing in the
    pool is stale or known-burned by the time it is used.
30. As the operator, I want the default slot shape to spend the daily change allowance exactly
    once per root, so that a slot's exits come from one change each rather than several.
31. As the operator, I want a slot to hold far more exits than it has changes, so that each
    change bought at home is multiplied by the branch built through it.
32. As the operator, I want a documented API my other application can implement against, so
    that the consumer side is written once and reused.
33. As the operator, I want the same API to be usable from my laptop today and from another host
    later, so that changing where the Gateway runs is not a rewrite.
34. As the operator, I want a lease record to name the exit it used, so that I can correlate a
    request with what the pool spent.
35. As the operator, I want the Gateway to be the only thing that needs the pool token, so that
    consumers never hold a credential that can mutate the pool.
36. As the operator, I want the pool to keep running when the Gateway is asleep, so that closing
    the laptop does not empty the pool.
37. As the operator, I want the Gateway to reconnect and re-read live state after a sleep, so
    that it does not serve exits that died while it was away.
38. As the operator, I want a lease count and exit count that can be read without opening the
    cockpit, so that automation can self-tune.
39. As the operator, I want the cockpit to remain the operator's surface for commands and
    history, so that the Gateway does not become a second control plane.
40. As the operator, I want a failing relay, a missing runner, or a refused login to degrade the
    pool visibly instead of silently, so that I can tell "no supply" from "broken".

## Implementation Decisions

### Vocabulary

- **Gateway** (already in `GLOSSARY.md`): the one stable local `ip:port` a consumer dials; it
  turns live exits into leases and is the only authenticated door into the pool.
- **Lease** (existing term, refined): a usable exit handed to a consumer, pinned to that
  consumer for the life of the lease, identified by the port it was issued on.
- **Elastic pool** (new): a pool whose slot count is decided by demand and supply rather than
  written by the operator.

### Lease as the unit

A lease is `{ id, port, exit, reservedAt, expiresAt }`. `expiresAt` is the earlier of the
exit's rotation deadline and the pool's own exit deadline, so a consumer always learns when
the address is scheduled to change. A lease's state is
`waiting → active → lost | released | expired`, where `lost` means the underlying exit went
away and the lease is *not* re-pointed.

The Gateway never re-homes an active lease. Re-homing would change the consumer's egress
identity without telling it and is the one behaviour that must not exist.

### Lease selection

Candidates are exits that are `live`, not reserved by another lease, and whose remaining life
exceeds a minimum. The default choice is the candidate with the **most** time remaining, which
minimises mid-task loss; a `fresh` option chooses the newest acquired instead, for consumers
that want churn. Reservations are exclusive: one exit, one lease, until release or loss.

### Public surface

- `POST /v1/lease` with `{ waitSeconds?, country?, fresh? }` returns
  `{ id, socks5, http, ip, country, depth, expiresAt }`; `409` with `retry-after` when `wait`
  is zero and nothing is live; the request blocks up to `waitSeconds` when supply is
  momentarily empty.
- `GET /v1/lease/{id}` returns the lease and its state.
- `DELETE /v1/lease/{id}` releases it.
- `GET /v1/pool` returns live exits, active leases, slot count, and supply health (last clean
  acquisition, saturation strikes, whether scale-up is paused).

Every route is loopback-only. Consumers never receive the pool token; the Gateway holds it.

### Data plane

One listener per active lease, SOCKS5 first with HTTP CONNECT on the same port, no
credentials, bound to loopback. The tunnel is the existing chain dial: an exit is reached by
dialling its root-first lineage and speaking the relay framing, which the tree module already
does. The single SOCKS implementation in the repo is reused rather than reimplemented, and its
"refuse non-loopback peers" rule stays.

The fixed manual port selects a live exit per connection, never per lease, so a dead exit
costs the browser one reconnect rather than a lost identity.

### Reconcile loop

Reconciliation moves from the cron workflow into the pool object, on a short alarm. It is a
pure planning function plus a thin I/O shell — the same split the supervisor already uses —
so its decisions are testable without GitHub or a network. Inputs: the snapshot, the live run
inventory, and supply health. Outputs: dispatches, drains, and rotations.

- **Replace**: a slot that is desired running and has no live runner is dispatched immediately.
- **Scale up**: while leases are waiting or the last acquisition was clean, dispatch until the
  policy's maximum or until acquisitions stop returning distinct addresses.
- **Scale down**: drain a slot only when its leases are released; never mid-lease.
- **Rotate**: end a cycle early when the bucket is dry or the slot holds fewer than
  `rotateBelow` roots.
- **Soft drain**: a slot within its last few minutes of hold stops receiving new leases, so
  rotation only costs leases that were already ending.

Supply health is the existing saturation model (consecutive metered-empty purchases, cooldown
after strikes), extended to gate scale-up rather than only refill.

### Config becomes a policy

`config.slots` (a permanent inventory) is replaced by a policy: `minSlots`, `maxSlots`,
`targetExits`, plus the existing `defaults`. Slots become something the pool owns, like exits.
Slot names stay deterministic and ordered so run titles and the cockpit keep working.
`docs/state-map.md` §1.1 must be rewritten with this change, since "slot inventory is forever"
stops being true.

### Numbers

`roots 10` (the daily change allowance), `branch 10` (the multiplier: 110 exits per slot
theoretical, 5–16 measured), `holdMinutes 30`, `maxCycles 500` as a runaway guard only,
`rotateBelow 7`, depth 1 only. Slots are created with a staggered rotation offset so cycles do
not align. A configured `roots` above the daily allowance is refused with a reason rather than
silently clamped.

### Exit deadline

The slot view must expose when its cycle ends, so the Gateway can compute `expiresAt` without
guessing. This is a protocol addition on the runner's report, not a Gateway-side estimate.

## Testing Decisions

The seams are, in order of preference:

1. **Existing — the SOCKS5 listener with an injected dial.** The SOCKS server already takes a
   `dial(target) → Duplex` and is driven by a real SOCKS client; a lease's listener is that
   same seam with the dial wired to the exit's chain. Good tests assert what a client observes:
   bytes arrive, a refused destination returns a SOCKS reply, a non-loopback peer is dropped.
2. **Existing — the chain dial against the fake relay.** The loopback fake relay speaks the
   real framing, so a data-plane test can prove a lease's bytes reach a scripted destination
   without the internet or an account. Tests assert the destination saw the bytes, not how the
   tunnel was built.
3. **Existing — the request/response seam of the pool object.** HTTP is exercised by calling
   the handler with plain requests, so the lease table and its states are testable without
   binding a port.
4. **Existing — the pure policy seam.** The supervisor's planner is the prior art; the reconcile
   planner follows it exactly: snapshot plus live runs in, a plan out, no I/O.
5. **New — one end-to-end Gateway check.** A script that runs the Gateway against local workerd
   and the fake relay, leases, fetches through the lease, kills the exit, observes the lease go
   `lost`, re-leases and fetches again. This is the only new seam, and it is the acceptance
   check: `npm run verify:gateway`.

What makes a good test here: only observable behaviour. A lease is proven by a request that
comes out of the right address; a reconcile decision is proven by the dispatches and drains it
produces; a loss is proven by the state a consumer reads. No test asserts internal bookkeeping,
class names, or how many listeners exist.

Coverage of the decisions above:

- lease table (admission, exclusivity, expiry, release, waiting) — seam 3
- selection policy (oldest-first default, `fresh`, minimum remaining life) — seams 3 and 4
- data plane per protocol, refusal paths, loopback-only — seams 1 and 2
- reconcile (replace, scale up/down, rotate, soft drain, stagger) — seam 4
- config policy validation and the `roots` allowance refusal — seam 4
- full lease → use → loss → re-lease — seam 5
- existing checks that must keep passing: `npm run lint`, `npm test`, `npm run check:issues`,
  `npm run verify:worker`

## Out of Scope

- A Cloudflare data plane. Workers cannot be a browser's proxy without Spectrum; the control
  plane stays on Cloudflare, the data plane stays local, and the lease contract is written so
  the data plane could move later.
- More than one Tuxler account. The codebase has a single credential pair and this change keeps
  it that way.
- Country selection beyond "whatever is live". The per-country door is a later feature.
- WebRTC, QUIC, and UDP. No TCP proxy covers them; consumers that care disable WebRTC
  themselves.
- Authentication for consumers. Loopback binding is the boundary; a shared deployment needs a
  design of its own.
- Changes to the cockpit. The Gateway reports through its own API; the cockpit keeps owning
  commands and history.
- Depth two or deeper. Measured as unreliable for the product.
- Rewriting the rotation policy. Only its numbers move.

## Further Notes

**The spike must come first, and it blocks everything.** No part of this is worth building
until one live exit, held by a runner, is dialled from the operator's own machine and returns
an IP that is not the operator's. That was only ever tested from inside the runner VM. If it
fails, this spec is wrong and gets rewritten.

**Three unknowns rank the risk after that:** how many concurrent sessions one account tolerates
(10 proven, ~156 unmeasured, `IP_NOT_CHANGED_MULTI_LOGIN` is the tripwire); whether GitHub
keeps handing out fresh egress IPs at the launch rate implied by 30-minute cycles (a reused IP
is a zero-exit cycle); and whether holding proxy sessions on Actions stays inside their AUP,
which the public repository makes visible.

**The pool is empty as of this spec.** Zero exits, `slot-0` configured with
`roots 10 / branch 5 / hold 60`. The new numbers and the policy shape are part of the work, not
a precondition.

**The one behaviour to keep sharp in review:** a lease goes `lost` and stays lost. Any patch
that quietly swaps the IP behind an existing lease port is a regression, not a fix.

**Docs owed when this lands:** `docs/adr/0003-gateway-and-elastic-pool.md`, `GLOSSARY.md`
entries for Elastic pool and the refined Lease, and a consumer-facing API document for the
operator's other application.
