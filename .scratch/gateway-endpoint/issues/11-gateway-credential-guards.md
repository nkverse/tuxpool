# 11: Gateway credential guards: sweep and socket cap

**What to build:** The Slot's Gateway remembers the verified Lease claims for every authenticated socket. A sweep closes a socket when its Lease has expired or when its Exit is no longer held, so a revoked or retired Lease stops serving promptly. The Gateway caps concurrent sockets per Lease at 128 by default, configurable from 1 to 1024, and refuses over the cap with a readable SOCKS failure and one log line naming the Lease. A failed token signature is logged once per Lease id, not once per attempt. Normal connections are unaffected.

**Blocked by:** 08

**Status:** ready-for-agent

- [ ] An authenticated socket whose Lease expires is closed within one sweep.
- [ ] A socket whose Exit is removed from the Gateway's held set is closed within one sweep.
- [ ] The 129th concurrent socket for one Lease is refused with a readable reply and one log line naming the Lease; the first 128 keep working.
- [ ] Lowering the cap below the current count closes the excess on the next sweep, or refuses new ones, deterministically.
- [ ] A bad signature produces one log line per Lease id and no secret material.
- [ ] A normal connection through a valid Lease is unaffected, and the Gateway still works with one Lease and with many.
- [ ] The sweep and cap work without the Pool and are proven over a real SOCKS client against a fake dials map.

## Notes

Spec: D5, user stories 23, 36, 37, 54. The Gateway's dials map is consulted per request, so "Exit no longer held" is the same source of truth. The cap is per Lease id, not per Slot. The expiry is the token's expiry; the Pool's shorter hold is enforced by the Slot dropping the Exit, which the sweep observes. The sweep interval is a few seconds and is configurable. Do not close a socket on a transient authentication check; only expiry and Exit loss close it. Replay inside the Lease window is accepted by design; do not add a nonce or per-Lease server state.
