# 05: Router and stable endpoint

**What to build:** The Gateway relay serves one stable SOCKS5 address. Its Router reads the greeting and username/password authentication, decodes the token payload only to read the Slot and Lease claims, looks up the Slot's registered loopback port, replays the greeting and auth to that Slot's Gateway, discards the Gateway's duplicate method selection, forwards its auth verdict, and then splices raw bytes. Unknown, stale or malformed routes are refused with a SOCKS failure. The Router holds no lease signing secret, logs Slot and Lease identity but never the token or payload, enforces total and per-source connection caps, exposes live routes and byte counters on a loopback admin listener, and binds a private address by default with public binding as an explicit opt-in.

**Blocked by:** 01

**Status:** ready-for-agent

- [ ] A real SOCKS5 client that registers a route and dials the stable address completes the handshake and reaches a fake Gateway, and the auth bytes arrive at the fake Gateway unchanged.
- [ ] A malformed greeting, a method other than username/password, an undecodable token, an unknown Slot, a stale route and a refused dial each produce a readable SOCKS failure and a close.
- [ ] A route is registered through `POST /v1/route` with `RELAY_TOKEN`, is idempotent, expires after its deadline, and is evicted on a refused dial.
- [ ] A registration for a port outside the configured range is refused.
- [ ] A second registration for the same Slot replaces the route, and the replaced port is no longer dialable.
- [ ] Two Leases from one Slot route to the same loopback port; two Slots route independently.
- [ ] The Router starts and routes without `LEASE_SECRET` in its environment, and the test proves it holds no signing secret.
- [ ] The admin listener is loopback only and serves the live route list and the byte, connection and refusal counters; the SOCKS listener refuses a public bind unless the public mode is enabled.
- [ ] The total and per-source caps refuse the connection after the limit with a readable reply.
- [ ] A recorded log for one request contains the Slot and Lease id and the byte counts, and does not contain the token or a payload string.
- [ ] The Router runs as a systemd service with a mode-600 environment file, and a missing or invalid config fails the start with a clear log.
- [ ] The data-plane test uses no Pool and no Durable Object.

## Notes

Spec: D2, D3, D5, D6, D10. The handshake order is pinned in D2: the relay answers the greeting, replays greeting and auth, discards the Gateway's duplicate method selection, forwards the verdict, then splices. The Router is a long-lived process and must not fetch from the Pool. The route table is in memory and rebuilds from runner registrations after a restart. The admin endpoint is reached over the SSH local forward from 06, never public. Caps and the route port range are configurable. The route table is per relay and the stable endpoint is configuration, so a second relay needs no schema change; this change runs one.
