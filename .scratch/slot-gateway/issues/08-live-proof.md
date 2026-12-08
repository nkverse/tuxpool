# 08: Live proof from the relay host

**What to build:** One real Slot from a GitHub runner, one real Exit, and one request from the operator's box through the tunnel. The page must return the Exit's address, not the relay host's and not the runner's. Killing that Exit must move the next request to a fresh Lease with a different Exit address. The recorded evidence names the Slot, the published port, the Exit and the address the echo endpoint returned.

**Blocked by:** 06, 07

**Status:** ready-for-human

- [ ] One request from the relay host through a Lease returns the Exit's address.
- [ ] The same request does not return the relay host's address or the runner's address.
- [ ] After the Exit is killed, the next request uses a fresh Lease and returns a different Exit address.
- [ ] The evidence names the Slot, the published port, the Exit and the returned address.
- [ ] A run that cannot be performed is recorded as "could not run", and the ticket stays open.
