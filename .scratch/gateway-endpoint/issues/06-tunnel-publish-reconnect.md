# 06: Tunnel publish target, reconnect, route registration

**What to build:** The Slot's one outbound SSH child carries two forwards: the reverse forward to the Gateway relay's loopback, and a loopback local forward to the relay's admin listener. After the reverse forward allocates or accepts a port, the runner registers that port and the Slot with the relay, then reports the stable consumer endpoint to the Pool. The new loopback port never appears in a report or a Lease. The tunnel reconnects with capped jittered backoff, re-registers after each open, refreshes the route on each heartbeat, and clears the reported gateway when the tunnel is down or the route deadline has passed. Local mode with no stable endpoint keeps today's behaviour.

**Blocked by:** 05

**Status:** ready-for-agent

- [ ] The SSH arguments pin `-R 127.0.0.1:<requested or 0>:127.0.0.1:<gateway-port>`, `GatewayPorts=no`, `ExitOnForwardFailure=yes`, and a loopback `-L` to the relay admin port.
- [ ] A successful open sends `POST /v1/route` before the Slot reports a gateway; a failed registration leaves the gateway null and retries.
- [ ] The Pool report carries the stable endpoint and never the allocated relay port; the route registration carries the allocated port and the Slot.
- [ ] After a reconnect that allocates a different port, the reported endpoint is unchanged and the route is replaced, so existing Leases are not ended for a port change.
- [ ] The reconnect sequence is capped at 30 seconds with jitter, resets after a stable period, and stops when the Slot is told to stop.
- [ ] A failed route refresh is retried, and once the last success is older than the route deadline the Slot reports no gateway.
- [ ] A tunnel that exits is an event that clears the address, not a crash; a requested port outside the allowed range is logged and retried.
- [ ] In local mode with no stable endpoint, the tunnel returns loopback and the allocated port, and the old tunnel tests pass.
- [ ] The exit and stop paths close both forwards.

## Notes

Spec: D2, D3, D7. The local port for the admin forward is chosen free before spawn; a bind failure retries. The requested relay port comes from the configured range; a collision tries another. The route token is `RELAY_TOKEN`; the stable endpoint is `host:port` from config. The Pool's allocator already requires a non-null gateway, so "reports only after registration" is what enforces "connected, routed, holding". A reconnect under the same stable endpoint is not a gateway move; 13 owns the move rule. Keep `GatewayPorts=no`, the loopback reverse bind and the Gateway's own loopback peer check in every mode.
