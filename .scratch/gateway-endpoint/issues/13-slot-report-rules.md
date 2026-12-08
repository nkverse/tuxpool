# 13: Slot report rules: move, shrink, demand

**What to build:** A change in a Slot's reported gateway host or port ends that Slot's Leases with `gateway-changed` and allows new ones; the same stable endpoint after a reconnect does not end healthy Leases. A shorter hold deadline shortens each Lease's effective expiry, and the Lease ends with `expired` at that deadline. A lower consumer demand ends the surplus Leases with `demand-reduced`, newest first, so the oldest identities survive. An Exit freed by release, expiry or a demand reduction may be offered again in the same pass; an Exit that is lost, unregistered, or on a Slot that is gone or moved is not offered again in that pass. `countLeasable` keeps matching the allocator.

**Blocked by:** 08

**Status:** ready-for-agent

- [ ] A report whose gateway host or port differs from the previous report ends the Slot's Leases with `gateway-changed`, and the next allocation uses the new endpoint.
- [ ] A report with the same endpoint after a reconnect keeps the Leases and does not send a terminal event.
- [ ] A report with a shorter hold moves each Lease's effective expiry earlier; at that deadline the Lease is ended with `expired` and the consumer is told.
- [ ] A hold beyond 30 minutes still yields an expiry no later than 30 minutes.
- [ ] A report with a null gateway ends the Slot's Leases with `slot-gone`, and no new Lease is issued until the tunnel is back.
- [ ] A second `demand` message with a lower parallel ends the newest surplus and leaves the oldest.
- [ ] A released, expired or demand-reduced Exit is offerable in the same pass; a lost, unregistered, slot-gone or gateway-changed Exit is not.
- [ ] `countLeasable` returns the same number the allocator would offer under unlimited demand.
- [ ] `npm test` covers the pure allocator and `npm run verify:worker` covers the report and feed path.

## Notes

Spec: D8, user stories 41 to 43, 49, 60. "Moved" means the reported endpoint changed; a new loopback port under the same stable endpoint is not a move. The hold shrink is enforced at the Pool's deadline; the Slot drops the Exit at the same deadline and the Gateway sweep closes the socket. The re-offer rule is about one pass, not forever. The lower-demand test can send a raw `demand` over the Worker seam; the client's method to send it arrives in 09.
