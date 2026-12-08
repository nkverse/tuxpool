# 08: Lease v2 wire and snapshot schema 6

**What to build:** A Lease's SOCKS5 username is its Lease id instead of the constant `lease`, and the Pool signs that id into the Lease it sends. The Gateway requires the presented username to equal the token's Lease claim in addition to the signature, Slot and Exit checks. The lost reasons gain `gateway-changed` and `demand-reduced`. The snapshot schema moves to 6, the snapshot keeps hiding the token, and two Leases from one Slot are unique under `(host, port, username)`. There is no dual-accept window.

**Blocked by:** 06

**Status:** ready-for-agent

- [ ] Every Lease's username equals its id, and a token presented with any other username is refused with a readable SOCKS reply.
- [ ] A token for another Slot, another Exit, an expired Lease or an unknown version is still refused.
- [ ] The snapshot is schema 6, carries the Lease username, and never carries the password.
- [ ] The Lease address is unaffected; it moved to the stable endpoint in 06.
- [ ] `npm run prod:check` asserts schema 6, and `npm run verify:worker` proves the Lease feed and snapshot over local workerd.
- [ ] The protocol, the Pool signer, the Gateway and the published client's types use the new username in the same change.
- [ ] A Lease whose token would exceed the SOCKS password limit is not issued and does not crash the allocation pass; the visible count arrives with 12.

## Notes

Spec: D4, D9, user stories 25, 57, 66. This is a wire break with one consumer; land 08, 09 and 10 in the same deploy wave and do not deploy tuxpool alone. The Router does not read the username, only the token's Slot claim, so it needs no change. The username is not inside the token; the Gateway cross-checks it against the token's `lease` claim. `LeaseView` keeps the username and omits the password.
