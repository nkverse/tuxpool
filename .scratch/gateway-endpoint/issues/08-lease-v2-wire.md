# 08: Lease v2 wire and snapshot schema 6

**What to build:** A Lease's SOCKS5 username is its Lease id instead of the constant `lease`, and the Pool signs that id into the Lease it sends. The Gateway requires the presented username to equal the token's Lease claim in addition to the signature, Slot and Exit checks. The lost reasons gain `gateway-changed` and `demand-reduced`. The snapshot schema moves to 6, the snapshot keeps hiding the token, and two Leases from one Slot are unique under `(host, port, username)`. There is no dual-accept window.

**Blocked by:** 06

**Status:** resolved

- [x] Every Lease's username equals its id, and a token presented with any other username is refused with a readable SOCKS reply.
- [x] A token for another Slot, another Exit, an expired Lease or an unknown version is still refused.
- [x] The snapshot is schema 6, carries the Lease username, and never carries the password.
- [x] The Lease address is unaffected; it moved to the stable endpoint in 06.
- [x] `npm run prod:check` asserts schema 6, and `npm run verify:worker` proves the Lease feed and snapshot over local workerd.
- [x] The protocol, the Pool signer, the Gateway and the published client's types use the new username in the same change.
- [x] A Lease whose token would exceed the SOCKS password limit is not issued and does not crash the allocation pass; the visible count arrives with 12.

## Notes

Spec: D4, D9, user stories 25, 57, 66. This is a wire break with one consumer; land 08, 09 and 10 in the same deploy wave and do not deploy tuxpool alone. The Router does not read the username, only the token's Slot claim, so it needs no change. The username is not inside the token; the Gateway cross-checks it against the token's `lease` claim. `LeaseView` keeps the username and omits the password.

## Comments

- Branch: `ticket/gp-08`.
- Commit: `e59657a0` (implementation and tests).
- Merged `feat/gateway-endpoint` before resolving: already up to date at `8463605a`, no conflicts.
- Protocol: `Lease.username` is the Lease id (`string`), `LeaseLostReason` adds `gateway-changed` and `demand-reduced`, and `SNAPSHOT_SCHEMA` is `6`. `verifyLeaseToken` takes the presented `username` and refuses any value other than `claims.lease`; `signLeaseToken` still throws above the 255-byte SOCKS password field.
- Pool: `fulfillDemands` signs `lease: id` and sends `username: id`; a stored Lease whose username is not its id is dropped on load, so there is no dual-accept window. A signing failure is logged as `lease-token-refused slot=<slot> lease=<candidate id>: <detail>` and the pass continues; no `leaseErrors` count is added (ticket 12).
- Gateway: removed the constant username; it passes the presented username into `verifyLeaseToken`, so a valid token under another username gets the RFC 1929 auth rejection and opens no tunnel.
- Snapshot: `LeaseView` keeps `username`, omits `password`; consumer snapshots still carry neither exits nor leases. Edge check asserts schema 6, username equals id, no password in the snapshot, and both Leases from one Slot differ under `(host, port, username)`.
- `npm test`: pass, 778 tests, 0 fail.
- `npm run lint`: pass (typecheck, web typecheck, test typecheck, knip).
- `npm run verify:worker`: pass, 91 checks, including the Lease feed and schema-6 snapshot over local workerd.
- `npm run check:issues`: pass (`gateway-endpoint: 17 tickets`, `slot-gateway: 8 tickets`).
- `npm run prod:check`: not run. Its release-gate assertion is `snapshot.schema !== SNAPSHOT_SCHEMA` with `SNAPSHOT_SCHEMA = 6`; it is deferred to the deploy gate and is not reported as a pass.
- Deviation: `prod:check` cannot pass before the deploy, so only its assertion was updated to schema 6. The Lease address and ticket 09/11/12/13 behaviour were left untouched.
