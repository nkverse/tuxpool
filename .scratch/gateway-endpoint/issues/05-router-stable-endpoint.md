# 05: Router and stable endpoint

**What to build:** The Gateway relay serves one stable SOCKS5 address. Its Router reads the greeting and username/password authentication, decodes the token payload only to read the Slot and Lease claims, looks up the Slot's registered loopback port, replays the greeting and auth to that Slot's Gateway, discards the Gateway's duplicate method selection, forwards its auth verdict, and then splices raw bytes. Unknown, stale or malformed routes are refused with a SOCKS failure. The Router holds no lease signing secret, logs Slot and Lease identity but never the token or payload, enforces total and per-source connection caps, exposes live routes and byte counters on a loopback admin listener, and binds a private address by default with public binding as an explicit opt-in.

**Blocked by:** 01

**Status:** resolved

- [x] A real SOCKS5 client that registers a route and dials the stable address completes the handshake and reaches a fake Gateway, and the auth bytes arrive at the fake Gateway unchanged.
- [x] A malformed greeting, a method other than username/password, an undecodable token, an unknown Slot, a stale route and a refused dial each produce a readable SOCKS failure and a close.
- [x] A route is registered through `POST /v1/route` with `RELAY_TOKEN`, is idempotent, expires after its deadline, and is evicted on a refused dial.
- [x] A registration for a port outside the configured range is refused.
- [x] A second registration for the same Slot replaces the route, and the replaced port is no longer dialable.
- [x] Two Leases from one Slot route to the same loopback port; two Slots route independently.
- [x] The Router starts and routes without `LEASE_SECRET` in its environment, and the test proves it holds no signing secret.
- [x] The admin listener is loopback only and serves the live route list and the byte, connection and refusal counters; the SOCKS listener refuses a public bind unless the public mode is enabled.
- [x] The total and per-source caps refuse the connection after the limit with a readable reply.
- [x] A recorded log for one request contains the Slot and Lease id and the byte counts, and does not contain the token or a payload string.
- [x] The Router runs as a systemd service with a mode-600 environment file, and a missing or invalid config fails the start with a clear log.
- [x] The data-plane test uses no Pool and no Durable Object.

## Notes

Spec: D2, D3, D5, D6, D10. The handshake order is pinned in D2: the relay answers the greeting, replays greeting and auth, discards the Gateway's duplicate method selection, forwards the verdict, then splices. The Router is a long-lived process and must not fetch from the Pool. The route table is in memory and rebuilds from runner registrations after a restart. The admin endpoint is reached over the SSH local forward from 06, never public. Caps and the route port range are configurable. The route table is per relay and the stable endpoint is configuration, so a second relay needs no schema change; this change runs one.

## Comments

- Branch: `ticket/gp-05`
- Commits: `a6084266` (Router, admin, config, tests, unit) and `a1734687` (align env names and paths with the ticket 02 relay runbook).
- Merged `feat/gateway-endpoint` at `4c149ce3` before resolving; no conflicts.
- Modules: `src/tuxler/router.ts` holds the SOCKS relay, route table and loopback admin; `src/tuxler/router-config.ts` holds the fail-closed environment contract; `scripts/router.mts` is the service entry point.
- Deployment: `deploy/gateway-relay/tuxpool-router.service`, `relay.env.example` (mode 600, root:root) and `README.md`. Names and paths match the merged runbook: `/etc/tuxpool/relay.env`, `/srv/tuxpool/relay`, `User=relay`, admin `127.0.0.1:8787`.
- Data plane: `node --import tsx --test --test-timeout=60000 src/tuxler/router.test.ts` passes 9 tests. The success case registers through `POST /v1/route`, proves the fake Gateway receives the greeting and auth bytes unchanged, and proves the log carries Slot, Lease and byte counts but not the token or payload. Both files together: 16 tests pass.
- Refusals: malformed greeting, non-username/password method, malformed auth, undecodable token, unknown Slot, stale route, refused dial, total cap, per-source cap and public bind without opt-in are each covered.
- Secret boundary: the test sets `LEASE_SECRET`, asserts the Router config does not contain it, and routes a token signed with the Gateway's secret.
- Config for ticket 06: `RELAY_BIND_HOST` (set to the private Tailscale IPv4), `RELAY_SOCKS_PORT=1080`, `RELAY_ADMIN_HOST=127.0.0.1`, `RELAY_ADMIN_PORT=8787`, `RELAY_ROUTE_PORT_MIN=39000`, `RELAY_ROUTE_PORT_MAX=39999`, `RELAY_ROUTE_DEADLINE_SECONDS=90`, `RELAY_MAX_CONNECTIONS=1024`, `RELAY_MAX_CONNECTIONS_PER_SOURCE=64`, `RELAY_DIAL_TIMEOUT_MS=3000`, `RELAY_BIND_MODE=private`, `RELAY_PUBLIC_BIND=0`.
- `npm test`: pass, 760 tests.
- `npm run lint`: pass.
- `npm run check:issues`: pass (`gateway-endpoint: 17 tickets`, `slot-gateway: 8 tickets`).
