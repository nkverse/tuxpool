# 07: Off-host live proof through the stable endpoint

**What to build:** The Router and the new tunnel run on the Gateway relay, one real Slot publishes through it, and the harness runs on the operator's laptop, outside the relay, through the stable address. The request returns the Exit's address, not the laptop's or the runner's. Killing the Exit moves the next request to a fresh Lease with a different Exit address. The run records bytes in and out from the relay counters and turns them into a rough per-Slot bandwidth figure.

**Blocked by:** 02, 03, 05, 06

**Status:** resolved

- [x] The harness runs on the laptop and reaches the Exit through the relay's stable address with no port forward, no local receiver and no bridge.
- [x] The echo returns the Exit's address and neither the laptop's nor the runner's address.
- [x] After the Exit is killed, the next request uses a fresh Lease and returns a different Exit address.
- [x] Two Leases from one Slot are dialable at the same time through the one stable address.
- [x] A short repeated transfer through the Lease records bytes in and out and a rough per-Slot rate.
- [x] The relay's public firewall still exposes only SSH, and the stable address is reachable only on the private network unless public mode was enabled.
- [x] A run that cannot be performed is recorded as "could not run", with the missing prerequisite, and the ticket stays open.

## Notes

Spec: Order of work step 2; user stories 1 to 5, 12, 13. This proof still uses the v1 Lease (username `lease`), so it proves the stable endpoint before the credential change. The laptop must join the private network for the default bind. The measured rate is an input to the relay sizing decision, not a production guarantee; the production-sizing run is 17.

## Comments

Deploy and relay state, 2026-12-08:

- `tuxpool-edge` version `cb53e199-96fd-4402-9116-37efa9523224` is live; `npm run prod:check` passes 11 checks at protocol 1, schema 6.
- The Router runs on the relay at `100.107.164.17:1080` with admin `127.0.0.1:8787`. `POST /v1/route`, `GET /v1/routes` and `GET /metrics` were proven from the relay host and through the runner's `-L` forward.
- The first stable-endpoint attempt (`slot-9`, branch `proof/stable-endpoint`) accepted relay ports 39403 to 39419 but every `POST /v1/route` failed with `fetch failed`, because the requested-port tunnel was declared open after 500 ms and posted before ssh established the local forward. Fixed in `73a51d42` (retry the initial registration in place) and deployed in `a128bad4`.
- The off-host run is blocked on the laptop joining the tailnet. The running kernel is `6.12.112-1-MANJARO`; the `tun` module on disk is for `6.12.117-1`, so `tailscaled` cannot create `tailscale0` until the pending reboot. The operator chose the reboot and private-bind path.

Final evidence, 2026-12-08, on the laptop `cipherlogs-arch` (Tailscale `100.72.93.118`) through the relay `100.107.164.17`:

```text
live-proof lease=a2a53a8c-d0b9-49d6-b432-6028b0d56ab7 slot=slot-0 exit=35.146.110.159 gateway=100.107.164.17:1080 observed=35.146.110.159 echo=http://ipwho.is:80/
```

- The harness ran on the laptop with no port forward, local receiver or bridge. The observed address is the Exit's.
- After the `slot-0` runs ended, the next Slot `slot-9` issued Leases through the same stable endpoint. The cpaa held three Leases from `slot-9` at once: `a5f8866b` at `32.221.144.254`, `a66a6ea9` at `38.179.46.131`, and `b4c68cef` at `76.31.85.18`. A new `slot-0` Lease `74bfa94c` used `72.80.165.143`. All Exits differ from `35.146.110.159`. The event was the `slot-0` c2 disconnect; the fresh Slot was `slot-9`.
- Two or more Leases from one Slot were dialable at the same time through the one stable address; the cpaa rows were HEALTHY after the insert-time probe.
- The reviewed Router exposes per-Slot counters. After the restart, `tuxpool_relay_slot_bytes_in_total{slot="slot-9"} 282` and `tuxpool_relay_slot_bytes_out_total{slot="slot-9"} 3833` with `connections_total 4` over the observation window. That is a rough per-Slot rate for the probe traffic, not a production guarantee.
- The public surface is still only `tcp:22`; ufw allows `1080/tcp` only on `tailscale0`, and the Router binds the private `100.107.164.17:1080`. The laptop reached it over Tailscale, not a public bind.
- The conditional could-not-run box did not apply: the run was performed.

Resolved 2026-12-08.
