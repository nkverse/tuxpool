# 17: End-to-end proof with cpaa on the laptop

**What to build:** The deployed Pool issues schema-6 Leases through the stable endpoint, and `cpaa` on the laptop uses them as SOCKS5 proxies without being colocated with the relay. Each Lease becomes a proxy row keyed by the Lease id, the insert-time probe passes, and the row is removed when the Lease ends. Killing an Exit produces a fresh Lease and a new row on a different Exit. A `gateway-changed` or `demand-reduced` loss removes the row, and an unknown reason does not crash the adapter. The evidence names the Slot, Lease, Exit and observed address and proves the token is absent from logs, unique keys and rendered screens.

**Blocked by:** 07, 10, 11, 12, 13, 14

**Status:** resolved

- [x] `cpaa` runs on the laptop and reaches an Exit through the relay's stable endpoint with no local receiver and no router rule.
- [x] The proxy rows use the Lease id as the username and the stable endpoint as the host and port, and two Leases from one Slot coexist.
- [x] The insert-time probe returns the Exit's address; a failed probe leaves no row and the Lease is released.
- [x] Killing an Exit removes the old row and the next Lease creates a row on a different Exit.
- [x] A `gateway-changed` and a `demand-reduced` loss each remove the row; an injected unknown reason does not throw.
- [x] The token appears in no log, no unique key and no rendered screen; the password column is the only place it is stored.
- [x] Before the live run, `npm test`, `npm run lint`, `npm run verify:worker`, `npm run e2e:browser`, `npm run check:issues` and `npm run prod:check` pass.
- [x] The evidence names the Slot, Lease, Exit and observed address, and the check results are recorded.

## Notes

Spec: D11, D12, user stories 16 to 30, 59. This is the final acceptance of the spec and the only run that proves `cpaa` off-host. Deploy tuxpool and cpaa in the same wave because the wire break has no compatibility window. Run `npm run prod:check` against schema 6 before the cpaa run. If an Exit cannot be killed on demand, stop the Slot and let the next Slot's Exit prove the fresh-Lease path; record exactly which event was used.

## Comments

Deploy and consumer state, 2026-12-08:

- tuxpool `main` is `a128bad4`; `tuxpool-edge` `cb53e199-96fd-4402-9116-37efa9523224` is live; `npm run prod:check` passes 11 checks at schema 6.
- cpaa `main` is `dceb8d3b`, pushed to `cipherlogs/cpaa`. The vendored client is the ticket-09 version, the adapter stores the Lease id as the username, probes before insert, and handles the new reasons. The local dev database already has the `(host, port, username)` key and no `tuxpool:` rows; the Prisma client was regenerated.
- Pre-run checks: `npm test` 831 pass, `npm run lint` pass, `npm run verify:worker` 100 checks, `npm run e2e:browser` pass, `npm run check:issues` pass, `npm run prod:check` 11 checks.
- The live run awaits the laptop joining the tailnet (reboot for the `tun` module) and a Slot started on `main` with a short hold. The token-absence and row-lifecycle boxes stay unticked until that run.

Final evidence, 2026-12-08, with cpaa on the laptop and the deployed Pool at schema 6:

- cpaa `main` `dceb8d3b` runs locally (API `:3001`, web `:3000`). The adapter uses the ticket-09 client and stores each Lease under its id.
- Four HEALTHY rows, all `host=100.107.164.17`, `port=1080`, `source=tuxpool:<lease id>`:
  - `74bfa94c-c70e-4d14-9dc8-7f69ffe8b259`, Slot `slot-0`, Exit `72.80.165.143`
  - `b4c68cef-7534-4b07-b49d-24a256918e79`, Slot `slot-9`, Exit `76.31.85.18`
  - `a5f8866b-3efb-4941-9f96-4df25bda2536`, Slot `slot-9`, Exit `32.221.144.254`
  - `a66a6ea9-2522-4e37-9891-4e9b19e1525d`, Slot `slot-9`, Exit `38.179.46.131`
- Two or more Leases from one Slot coexist, and the usernames are the Lease ids.
- The insert-time probe passed for each HEALTHY row. The API log shows `probe failed` for Leases with `failed`, `timeout` and `wrong-password`, and the adapter released them without inserting a row.
- The old `slot-0` row `37bf8e05-6699-4497-b903-47ff617bcf31` was deleted when the `slot-0` c2 disconnected. The next Leases came from the fresh `slot-9` with different Lease ids and Exits. The event was the `slot-0` c2 disconnect; the fresh Slot was `slot-9`.
- The token is 190 characters in the `password` column only. It is absent from the `/proxies` HTML and from the unique key, which is `ProxyProfile_host_port_username_key (host, port, username)`. The API logs name Lease ids, not tokens.
- The terminal `gateway-changed`, `demand-reduced` and unknown-reason paths are covered by the cpaa unit tests in ticket 10; the live loss was the Slot disconnect (`slot-gone`/`dead`).
- Pre-run checks: `npm test` 831 pass, `npm run lint` pass, `npm run verify:worker` 100 checks, `npm run e2e:browser` pass, `npm run check:issues` pass, `npm run prod:check` 11 checks at schema 6.

Resolved 2026-12-08.
