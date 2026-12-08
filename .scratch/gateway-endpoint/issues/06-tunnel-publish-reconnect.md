# 06: Tunnel publish target, reconnect, route registration

**What to build:** The Slot's one outbound SSH child carries two forwards: the reverse forward to the Gateway relay's loopback, and a loopback local forward to the relay's admin listener. After the reverse forward allocates or accepts a port, the runner registers that port and the Slot with the relay, then reports the stable consumer endpoint to the Pool. The new loopback port never appears in a report or a Lease. The tunnel reconnects with capped jittered backoff, re-registers after each open, refreshes the route on each heartbeat, and clears the reported gateway when the tunnel is down or the route deadline has passed. Local mode with no stable endpoint keeps today's behaviour.

**Blocked by:** 05

**Status:** resolved

- [x] The SSH arguments pin `-R 127.0.0.1:<requested or 0>:127.0.0.1:<gateway-port>`, `GatewayPorts=no`, `ExitOnForwardFailure=yes`, and a loopback `-L` to the relay admin port.
- [x] A successful open sends `POST /v1/route` before the Slot reports a gateway; a failed registration leaves the gateway null and retries.
- [x] The Pool report carries the stable endpoint and never the allocated relay port; the route registration carries the allocated port and the Slot.
- [x] After a reconnect that allocates a different port, the reported endpoint is unchanged and the route is replaced, so existing Leases are not ended for a port change.
- [x] The reconnect sequence is capped at 30 seconds with jitter, resets after a stable period, and stops when the Slot is told to stop.
- [x] A failed route refresh is retried, and once the last success is older than the route deadline the Slot reports no gateway.
- [x] A tunnel that exits is an event that clears the address, not a crash; a requested port outside the allowed range is logged and retried.
- [x] In local mode with no stable endpoint, the tunnel returns loopback and the allocated port, and the old tunnel tests pass.
- [x] The exit and stop paths close both forwards.

## Notes

Spec: D2, D3, D7. The local port for the admin forward is chosen free before spawn; a bind failure retries. The requested relay port comes from the configured range; a collision tries another. The route token is `RELAY_TOKEN`; the stable endpoint is `host:port` from config. The Pool's allocator already requires a non-null gateway, so "reports only after registration" is what enforces "connected, routed, holding". A reconnect under the same stable endpoint is not a gateway move; 13 owns the move rule. Keep `GatewayPorts=no`, the loopback reverse bind and the Gateway's own loopback peer check in every mode.

## Comments

- Branch: `ticket/gp-06`.
- Commit: `5109942d` (implementation and tests).
- Merged `feat/gateway-endpoint` before resolving: already up to date at `e87550d2`, no conflicts.
- Modules: `src/tunnel.ts` now pins the reverse argument as `127.0.0.1:<requested or 0>:127.0.0.1:<gateway-port>` for relay mode, adds the loopback `-L` to the admin port, and treats an explicit port as accepted once the child stays up past a settle window (ssh prints the allocated-port line only when it chose the port). `src/tunnel-publish.ts` owns the route registration, the heartbeat refresh, the deadline and the capped jittered reconnect loop. `src/runner.ts` reports `publisher.gateway()` and refreshes it in the heartbeat block.
- Runner environment introduced: `TUXPOOL_RELAY_STABLE_HOST` (blank means local mode), `TUXPOOL_RELAY_STABLE_PORT` (default 1080), `TUXPOOL_RELAY_TOKEN`, `TUXPOOL_RELAY_ADMIN_PORT` (default 8787), `TUXPOOL_RELAY_ROUTE_PORT` (optional first requested port), `TUXPOOL_RELAY_ROUTE_PORT_MIN` (default 39000), `TUXPOOL_RELAY_ROUTE_PORT_MAX` (default 39999), `TUXPOOL_RELAY_ROUTE_DEADLINE_SECONDS` (default 90), `TUXPOOL_TUNNEL_BIND_HOST`, `TUXPOOL_TUNNEL_PUBLISHED_HOST`.
- Relay values from ticket 05: stable bind defaults to `1080` on `RELAY_BIND_HOST`; admin `127.0.0.1:8787` over `POST /v1/route` with `Authorization: Bearer $RELAY_TOKEN`; route range `39000-39999`; route deadline `90` s.
- Evidence: `src/tunnel-publish.test.ts` proves registration before the endpoint is reported, a refused registration leaving the endpoint null and retrying the next port, a reconnect replacing the route under the same stable endpoint, the `1000, 2000, 4000, 8000, 16000, 30000, 30000` cap with jitter, the reset after a stable period, a failed refresh retried and the endpoint cleared past the deadline, stop closing the one child and not reopening, an out-of-range requested port logged and replaced, and local mode reporting the loopback port with no registration. `src/runner-gateway.test.ts` proves the Pool report carries `relay.example.test:1080` and never `39100`, while `POST /v1/route` carries `{slot:"slot-3",port:39100}` over `http://127.0.0.1:18787/v1/route` and is refreshed on the heartbeat.
- `npm test`: pass, 774 tests.
- `npm run lint`: pass (typecheck, web typecheck, test typecheck, knip).
- `npm run check:issues`: pass (`gateway-endpoint: 17 tickets`, `slot-gateway: 8 tickets`).
- Deviation: reconnect and heartbeat refresh apply only when a stable endpoint is configured; local mode keeps the single tunnel and the immediate exit-clears-address behaviour the existing tests pin.
