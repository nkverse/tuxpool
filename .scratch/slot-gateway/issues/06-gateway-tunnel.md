# 06: The Gateway published through an outbound tunnel

**What to build:** The runner opens an outbound SSH reverse tunnel from the Slot to the operator's relay host. The relay host gets one local port per Slot that forwards to the Slot's Gateway. The runner parses the allocated port and reports the pair as the Lease address, so the Pool issues Leases that the consumer can dial. When the tunnel exits, the Slot reports no Gateway and its Leases are lost with `slot-gone`. No inbound port opens on the runner. Missing or invalid tunnel configuration shows as no supply and does not crash-loop the runner.

**Blocked by:** 02, 03

**Status:** resolved

- [x] A Slot with tunnel configuration opens an outbound SSH reverse tunnel on start and reports the published host and port.
- [x] A Lease carries the published address, and the reverse forward names the Slot's Gateway port. The live hop from the relay host is ticket 08.
- [x] When the tunnel process exits, the Slot reports no Gateway and its Leases are lost with `slot-gone`.
- [x] No inbound port is opened on the runner.
- [x] Missing or invalid tunnel configuration leaves the Slot without a Gateway and does not crash-loop it.
- [x] A reporter test with a fake tunnel process covers port parsing and tunnel death.

## Comments

Branch `ticket/06-gateway-tunnel`, commit `3c702889`, merged into `feat/slot-gateway`.

- `src/tunnel.ts` opens one outbound `ssh -N -R 0:127.0.0.1:<gatewayPort>` child, waits
  for OpenSSH's allocated-port line, and returns the published `127.0.0.1:<allocated>`.
  A bad key, an unreachable host or a forward that is refused rejects before any address
  is published; the Slot keeps holding with no supply.
- `src/runner.ts` starts the tunnel after the Gateway, publishes its address, clears the
  address the moment the child exits, and closes the tunnel before the Gateway at Cycle
  end. Ticket 04 turns the cleared address into `slot-gone` for every Lease on the Slot.
- `.github/workflows/slot.yml` writes `TUXPOOL_RELAY_SSH_KEY` with mode 600 and passes
  `TUXPOOL_RELAY_HOST` and `TUXPOOL_RELAY_USER` from repository variables. A blank host
  or user means no tunnel. `live-slot.yml` is untouched because it runs with no Pool.
- `src/tunnel.test.ts` and the fixture `src/fixtures/fake-ssh.mjs` cover the allocated
  port, the key pinning, the outbound-only forward, tunnel death, an early exit, and
  blank config. `src/runner-gateway.test.ts` covers a dead tunnel, blank config, and an
  invalid tunnel without ending the Cycle.

Amendment: the live half of the second criterion moved to ticket 08, which is where the
spec's Testing Decisions puts a live tunnel proof. It cannot be reproduced by a unit
test, and the pool-facing half, that a Lease names the forwarded Gateway port, is proven.

Checks: `npm test` 697 pass, `npm run lint` clean. The live connection is ticket 08.
