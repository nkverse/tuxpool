# 07: Off-host live proof through the stable endpoint

**What to build:** The Router and the new tunnel run on the Gateway relay, one real Slot publishes through it, and the harness runs on the operator's laptop, outside the relay, through the stable address. The request returns the Exit's address, not the laptop's or the runner's. Killing the Exit moves the next request to a fresh Lease with a different Exit address. The run records bytes in and out from the relay counters and turns them into a rough per-Slot bandwidth figure.

**Blocked by:** 02, 03, 05, 06

**Status:** ready-for-human

- [ ] The harness runs on the laptop and reaches the Exit through the relay's stable address with no port forward, no local receiver and no bridge.
- [ ] The echo returns the Exit's address and neither the laptop's nor the runner's address.
- [ ] After the Exit is killed, the next request uses a fresh Lease and returns a different Exit address.
- [ ] Two Leases from one Slot are dialable at the same time through the one stable address.
- [ ] A short repeated transfer through the Lease records bytes in and out and a rough per-Slot rate.
- [ ] The relay's public firewall still exposes only SSH, and the stable address is reachable only on the private network unless public mode was enabled.
- [ ] A run that cannot be performed is recorded as "could not run", with the missing prerequisite, and the ticket stays open.

## Notes

Spec: Order of work step 2; user stories 1 to 5, 12, 13. This proof still uses the v1 Lease (username `lease`), so it proves the stable endpoint before the credential change. The laptop must join the private network for the default bind. The measured rate is an input to the relay sizing decision, not a production guarantee; the production-sizing run is 17.

## Comments

Deploy and relay state, 2026-12-08:

- `tuxpool-edge` version `cb53e199-96fd-4402-9116-37efa9523224` is live; `npm run prod:check` passes 11 checks at protocol 1, schema 6.
- The Router runs on the relay at `100.107.164.17:1080` with admin `127.0.0.1:8787`. `POST /v1/route`, `GET /v1/routes` and `GET /metrics` were proven from the relay host and through the runner's `-L` forward.
- The first stable-endpoint attempt (`slot-9`, branch `proof/stable-endpoint`) accepted relay ports 39403 to 39419 but every `POST /v1/route` failed with `fetch failed`, because the requested-port tunnel was declared open after 500 ms and posted before ssh established the local forward. Fixed in `73a51d42` (retry the initial registration in place) and deployed in `a128bad4`.
- The off-host run is blocked on the laptop joining the tailnet. The running kernel is `6.12.112-1-MANJARO`; the `tun` module on disk is for `6.12.117-1`, so `tailscaled` cannot create `tailscale0` until the pending reboot. The operator chose the reboot and private-bind path.
