# 17: End-to-end proof with cpaa on the laptop

**What to build:** The deployed Pool issues schema-6 Leases through the stable endpoint, and `cpaa` on the laptop uses them as SOCKS5 proxies without being colocated with the relay. Each Lease becomes a proxy row keyed by the Lease id, the insert-time probe passes, and the row is removed when the Lease ends. Killing an Exit produces a fresh Lease and a new row on a different Exit. A `gateway-changed` or `demand-reduced` loss removes the row, and an unknown reason does not crash the adapter. The evidence names the Slot, Lease, Exit and observed address and proves the token is absent from logs, unique keys and rendered screens.

**Blocked by:** 07, 10, 11, 12, 13, 14

**Status:** ready-for-human

- [ ] `cpaa` runs on the laptop and reaches an Exit through the relay's stable endpoint with no local receiver and no router rule.
- [ ] The proxy rows use the Lease id as the username and the stable endpoint as the host and port, and two Leases from one Slot coexist.
- [ ] The insert-time probe returns the Exit's address; a failed probe leaves no row and the Lease is released.
- [ ] Killing an Exit removes the old row and the next Lease creates a row on a different Exit.
- [ ] A `gateway-changed` and a `demand-reduced` loss each remove the row; an injected unknown reason does not throw.
- [ ] The token appears in no log, no unique key and no rendered screen; the password column is the only place it is stored.
- [ ] Before the live run, `npm test`, `npm run lint`, `npm run verify:worker`, `npm run e2e:browser`, `npm run check:issues` and `npm run prod:check` pass.
- [ ] The evidence names the Slot, Lease, Exit and observed address, and the check results are recorded.

## Notes

Spec: D11, D12, user stories 16 to 30, 59. This is the final acceptance of the spec and the only run that proves `cpaa` off-host. Deploy tuxpool and cpaa in the same wave because the wire break has no compatibility window. Run `npm run prod:check` against schema 6 before the cpaa run. If an Exit cannot be killed on demand, stop the Slot and let the next Slot's Exit prove the fresh-Lease path; record exactly which event was used.

## Comments

Deploy and consumer state, 2026-12-08:

- tuxpool `main` is `a128bad4`; `tuxpool-edge` `cb53e199-96fd-4402-9116-37efa9523224` is live; `npm run prod:check` passes 11 checks at schema 6.
- cpaa `main` is `dceb8d3b`, pushed to `cipherlogs/cpaa`. The vendored client is the ticket-09 version, the adapter stores the Lease id as the username, probes before insert, and handles the new reasons. The local dev database already has the `(host, port, username)` key and no `tuxpool:` rows; the Prisma client was regenerated.
- Pre-run checks: `npm test` 831 pass, `npm run lint` pass, `npm run verify:worker` 100 checks, `npm run e2e:browser` pass, `npm run check:issues` pass, `npm run prod:check` 11 checks.
- The live run awaits the laptop joining the tailnet (reboot for the `tun` module) and a Slot started on `main` with a short hold. The token-absence and row-lifecycle boxes stay unticked until that run.
