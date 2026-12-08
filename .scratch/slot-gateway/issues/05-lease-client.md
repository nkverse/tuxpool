# 05: The lease client

**What to build:** A small client package that a consumer app calls. It connects to the feed with a consumer token, declares `parallel` and an optional country, and yields Leases as they arrive. The caller receives each Lease unchanged, so it can build a proxy row from host, port, username and password. The caller reports a Lease finished, and the client reports loss back to the Pool and stops yielding that Lease. When supply is empty the client waits up to a caller-set limit and then returns a timeout result instead of throwing. A socket close releases every Lease the client held.

**Blocked by:** 04

**Status:** ready-for-agent

- [ ] A consumer app connects with a consumer token, declares demand, and receives Leases without polling.
- [ ] Each Lease reaches the caller unchanged, with host, port, username and password.
- [ ] Reporting a Lease finished returns the Exit to the Pool, and the client stops yielding it.
- [ ] A lost Lease reaches the caller as a loss event, and the client stops yielding it.
- [ ] An empty Pool returns a timeout result to the caller after the caller's limit, and does not throw.
- [ ] Closing the socket releases every Lease the client held.
- [ ] A unit test covers the demand bookkeeping, and one run against the local feed proves the wire path.
