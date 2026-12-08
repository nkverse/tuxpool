# 11: Gateway credential guards: sweep and socket cap

**What to build:** The Slot's Gateway remembers the verified Lease claims for every authenticated socket. A sweep closes a socket when its Lease has expired or when its Exit is no longer held, so a revoked or retired Lease stops serving promptly. The Gateway caps concurrent sockets per Lease at 128 by default, configurable from 1 to 1024, and refuses over the cap with a readable SOCKS failure and one log line naming the Lease. A failed token signature is logged once per Lease id, not once per attempt. Normal connections are unaffected.

**Blocked by:** 08

**Status:** resolved

- [x] An authenticated socket whose Lease expires is closed within one sweep.
- [x] A socket whose Exit is removed from the Gateway's held set is closed within one sweep.
- [x] The 129th concurrent socket for one Lease is refused with a readable reply and one log line naming the Lease; the first 128 keep working.
- [x] Lowering the cap below the current count closes the excess on the next sweep, or refuses new ones, deterministically.
- [x] A bad signature produces one log line per Lease id and no secret material.
- [x] A normal connection through a valid Lease is unaffected, and the Gateway still works with one Lease and with many.
- [x] The sweep and cap work without the Pool and are proven over a real SOCKS client against a fake dials map.

## Notes

Spec: D5, user stories 23, 36, 37, 54. The Gateway's dials map is consulted per request, so "Exit no longer held" is the same source of truth. The cap is per Lease id, not per Slot. The expiry is the token's expiry; the Pool's shorter hold is enforced by the Slot dropping the Exit, which the sweep observes. The sweep interval is a few seconds and is configurable. Do not close a socket on a transient authentication check; only expiry and Exit loss close it. Replay inside the Lease window is accepted by design; do not add a nonce or per-Lease server state.

## Comments

- Branch: `ticket/gp-11`.
- Commit: `2eee80e2` (implementation and tests).
- Merged `feat/gateway-endpoint` before resolving: already up to date at `5833ceb8`, no conflicts.
- Gateway: the authenticator now receives the socket, so `startGateway` keeps a `Map<lease id, Set<socket+claims>>`. The sweep (default 3000 ms) closes a socket whose `claims.expiresAt` has passed or whose `claims.exit` is absent from the current dials map, and closes excess sessions after a cap reduction. Expiry and Exit loss are the only reasons a live socket is closed; authentication is never re-run on a sweep.
- Cap: 128 default, validated 1 to 1024 at start. `TUXPOOL_GATEWAY_LEASE_SOCKET_CAP` sets it from `scripts/runner.mts`; over-cap authentication gets the RFC 1929 auth rejection (`01 01`) and one `refused lease=<id> reason=cap` line.
- Logging: a genuine HMAC failure is re-checked against the token's own unverified claims, then logged once per Lease id as `refused lease=<id> reason=signature`, never with the token or secret. The remembered refusals are bounded at 1024 ids.
- Normal traffic: the existing dial map, token, Exit and tunnel behaviour is unchanged; the Gateway still reads the dials function on every authentication and adds no Pool dependency.
- `npm test`: pass, 783 tests, 0 fail.
- `npm run lint`: pass (typecheck, web typecheck, test typecheck, knip).
- `npm run check:issues`: pass (`gateway-endpoint: 17 tickets`, `slot-gateway: 8 tickets`).
- Evidence: `src/tuxler/gateway.test.ts` adds five tests over a real SOCKS client and a fake dials map with no Pool: an expiring Lease closes within one sweep, a removed Exit closes within one sweep, the 129th socket is refused with `01 01` while the first 128 stay open and one cap line names the Lease, lowering the cap from 4 to 2 closes the newest two and refuses a new socket, and three forged signatures produce one signature line with the secret and token absent.
- Deviation: none.
