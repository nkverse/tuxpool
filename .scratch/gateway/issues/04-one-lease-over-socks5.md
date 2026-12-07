# 04: One lease, usable over SOCKS5

**What to build:** Asking the Gateway for a lease returns a loopback port that speaks SOCKS5.
Pointing a client at that port sends its traffic out through that lease's exit, and the address
the destination sees is the exit's. This is the tracer bullet: one request, end to end, through
every layer — snapshot, selection, lease, listener, chain dial.

**Blocked by:** 01, 03

**Status:** ready-for-agent

- [ ] `POST /v1/lease` with one live exit returns an id, a SOCKS5 URL, an HTTP URL, the exit's
      egress IP, and that exit's replacement deadline.
- [ ] A request through the returned port reaches a destination that echoes the caller's
      address, and the echoed address is the one the lease named.
- [ ] A client connecting from a non-loopback address is refused, and the listener binds
      loopback only.
- [ ] A destination that refuses the connection produces a SOCKS error reply rather than a
      silent close.

Checks: `npm test`; `npm run verify:gateway`.
