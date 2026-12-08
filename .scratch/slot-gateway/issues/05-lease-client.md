# 05: The lease client

**What to build:** A small client package that a consumer app calls. It connects to the feed with a consumer token, declares `parallel` and an optional country, and yields Leases as they arrive. The caller receives each Lease unchanged, so it can build a proxy row from host, port, username and password. The caller reports a Lease finished, and the client reports loss back to the Pool and stops yielding that Lease. When supply is empty the client waits up to a caller-set limit and then returns a timeout result instead of throwing. A socket close releases every Lease the client held.

**Blocked by:** 04

**Status:** resolved

- [x] A consumer app connects with a consumer token, declares demand, and receives Leases without polling.
- [x] Each Lease reaches the caller unchanged, with host, port, username and password.
- [x] Reporting a Lease finished returns the Exit to the Pool, and the client stops yielding it.
- [x] A lost Lease reaches the caller as a loss event, and the client stops yielding it.
- [x] An empty Pool returns a timeout result to the caller after the caller's limit, and does not throw.
- [x] Closing the socket releases every Lease the client held.
- [x] A unit test covers the demand bookkeeping, and one run against the local feed proves the wire path.

## Comments

Branch `ticket/05-lease-client`, commit `e4b7d9cc`, merged into `feat/slot-gateway` by
fast-forward.

- `packages/lease-client/src/index.ts` trades the consumer token for a ticket, opens the
  feed, declares demand once, and yields Leases unchanged. `next()` returns `lease`,
  `lost` or `timeout`; an empty Pool is a timeout, not an error. `release` returns the
  Exit and stops the Lease being yielded. `close` is quiet and the Pool releases what the
  socket held.
- One deviation from the brief: the Pool's feed route is `/v1/socket`, not `/v1/feed`.
  The client uses the route that exists; no Worker change was needed.
- `packages/lease-client/src/index.test.ts` has nine bookkeeping cases with an injected
  socket. `scripts/edge-check.mts` adds
  "the lease client yields, releases and loses a Lease over the real feed", which proves
  host, port, `lease` username and signed password arrive intact.

Checks: `npm test` 697 pass, `npm run lint` clean, `npm run verify:worker` 91 checks
passing.
