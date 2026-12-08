# 01: Gateway serves a Slot's Exits behind a lease token

**What to build:** Inside a Slot, one SOCKS5 listener serves every Exit that Slot holds. A client authenticates with the username `lease` and a signed token as the password. The token names the Lease, the Slot, the Exit key and the expiry, and it is verified offline with a shared secret. The listener picks the Exit from the token, dials that Exit, and passes the destination host name through unresolved so the Exit resolves it. A peer outside the listener's allowlist is refused. The current single Exit listener gains the auth step without changing its behaviour.

**Blocked by:** None (can start immediately)

**Status:** resolved

- [x] A client that sends username `lease` and a valid token reaches its target through the named Exit, and the target reports the Exit's address.
- [x] A wrong password, an expired token, a token for another Slot, and a token for an Exit the Slot no longer holds are each refused with a SOCKS5 reply the client can read.
- [x] A destination host name reaches the Exit unresolved, so the client's own address is not used in the lookup.
- [x] The listener refuses a peer outside its allowlist.
- [x] The token fits in the 255 byte SOCKS5 password limit.
- [x] The existing single Exit SOCKS behaviour still passes `npm test`.

## Comments

Branch `feat/slot-gateway`, commit `e2f1d694`.

- `packages/protocol/src/lease-token.ts` signs and verifies the token with HMAC-SHA256
  through WebCrypto. Nine cases in `lease-token.test.ts` cover the round trip, a wrong
  secret, a changed signature, a malformed payload, an unknown version, expiry, another
  Slot, an Exit the Slot does not hold, and the 255 byte limit.
- `src/tuxler/gateway.ts` enforces username `lease` and verifies the token before it
  returns that Exit's dialer. `src/tuxler/socks.ts` negotiates only method `0x02` when a
  gateway is composed and answers `0x01 0x01` before closing on a refusal.
- `src/tuxler/socks.test.ts` drives seven cases through `startGateway` against the fake
  relay: the named Exit, a wrong password, a wrong username, an expired token, another
  Slot, an Exit the Slot no longer holds, and an unresolved host name.
- `src/tuxler/exit.ts` is unchanged; the no-auth listener path passes its old tests.

Checks: `npm test` 642 pass, `npm run lint` clean, the two focused files 24 pass.
