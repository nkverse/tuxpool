# 01: Gateway serves a Slot's Exits behind a lease token

**What to build:** Inside a Slot, one SOCKS5 listener serves every Exit that Slot holds. A client authenticates with the username `lease` and a signed token as the password. The token names the Lease, the Slot, the Exit key and the expiry, and it is verified offline with a shared secret. The listener picks the Exit from the token, dials that Exit, and passes the destination host name through unresolved so the Exit resolves it. A peer outside the listener's allowlist is refused. The current single Exit listener gains the auth step without changing its behaviour.

**Blocked by:** None (can start immediately)

**Status:** claimed

- [ ] A client that sends username `lease` and a valid token reaches its target through the named Exit, and the target reports the Exit's address.
- [ ] A wrong password, an expired token, a token for another Slot, and a token for an Exit the Slot no longer holds are each refused with a SOCKS5 reply the client can read.
- [ ] A destination host name reaches the Exit unresolved, so the client's own address is not used in the lookup.
- [ ] The listener refuses a peer outside its allowlist.
- [ ] The token fits in the 255 byte SOCKS5 password limit.
- [ ] The existing single Exit SOCKS behaviour still passes `npm test`.
