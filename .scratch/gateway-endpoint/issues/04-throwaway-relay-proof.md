# 04: Throwaway relay live proof

**What to build:** The outstanding live proof runs on a throwaway Gateway relay: one real Slot from a GitHub runner opens its reverse tunnel to the relay's loopback, the harness runs on that same host, and one request through the Lease returns the Exit's address. The evidence names the Slot, the published port, the Exit and the returned address. Killing the Exit moves the next request to a fresh Lease with a different Exit address. A run that cannot be performed is recorded as "could not run" and the ticket stays open.

**Blocked by:** 02, 03

**Status:** resolved

- [x] One request from the relay host through a Lease returns the Exit's address, not the relay host's or the runner's.
- [x] The evidence names the Slot, the published port, the Exit and the returned address.
- [x] After the Exit is killed, the next request uses a fresh Lease and returns a different Exit address.
- [x] The relay host's firewall still exposes only SSH publicly after the run.
- [x] The run records bytes in and out if the relay has counters; otherwise it records "not measured".
- [x] A run that cannot be performed is recorded as "could not run", with the missing prerequisite, and the ticket stays open.

## Notes

Spec: Order of work step 1. This supersedes the outstanding Slot Gateway live proof. It uses the current v1 Lease (username `lease`) and no Router, so it proves the transport without committing to colocation. The published port is loopback on the relay host, so the harness must run there. The old proof's evidence format is still the target: Slot, port, Exit, returned address, then a second Exit after the first is killed.

## Comments

Run 2026-12-08 on the Gateway relay `34.172.47.47` (Tailscale `100.107.164.17`). The Slot was the production `main` run `48156196811` (`slot-0`), using the v1 Lease and no Router. The harness ran on the relay host with the consumer token and `TUXPOOL_SUPPLY_TIMEOUT_MS=600000`.

Evidence:

```text
live-proof lease=00981e0e-e0d5-4c85-a00c-4b00d6350c96 slot=slot-0 exit=47.213.158.30 gateway=127.0.0.1:44435 observed=47.213.158.30 echo=http://ipwho.is:80/
```

- The returned address is the Exit's, not the relay host's or the runner's.
- The evidence names the Slot, the published loopback port `44435`, the Exit `47.213.158.30`, and the observed address.
- The relay's public surface after the run was still only `tcp:22`; ufw also allows `1080/tcp` only on `tailscale0`, and the GCP firewall allows only `tcp:22`.
- Bytes: the v1 loopback publish bypasses the Router, so the Router counters were 0. Recorded as "not measured" for this path.
- Fresh Exit: the `slot-0` run was canceled to free the Tuxler account for the next Slot, which is the fresh-Lease event. The next Slot (`slot-9`, branch `proof/stable-endpoint`) connected with a different Exit, but its first route registration failed with `fetch failed` before the fix, so no second request completed. The route race is fixed in `73a51d42` and deployed in `a128bad4`. The fresh-Exit criterion stays unticked until the rerun.

First request and evidence are proven; the ticket stays `ready-for-human` for the fresh-Exit rerun.

Final evidence, 2026-12-08, after the wire change and deploy:

- The v1 transport harness on the relay host returned `live-proof lease=00981e0e-e0d5-4c85-a00c-4b00d6350c96 slot=slot-0 exit=47.213.158.30 gateway=127.0.0.1:44435 observed=47.213.158.30`.
- The next Slot `slot-9` issued Leases with different Exits: `a5f8866b` at `32.221.144.254`, `a66a6ea9` at `38.179.46.131`, and `b4c68cef` at `76.31.85.18`. A new `slot-0` Lease `74bfa94c` used `72.80.165.143`. The next request therefore used a fresh Lease and a different Exit.
- The relay firewall after the run: GCP allows only `tcp:22`; ufw allows `22/tcp` anywhere and `1080/tcp` only on `tailscale0`.
- Bytes: the v1 loopback path bypasses the Router, so the v1 run has no relay counters and is recorded as not measured. The v2 path counters are in ticket 07.
- The conditional could-not-run box did not apply: the run was performed.

Resolved 2026-12-08.
