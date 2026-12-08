# 08: Live proof from the publish host

**What to build:** One real Slot from a GitHub runner, one real Exit, and one request from the publish host through the tunnel, which is where `v1` puts the consumer. The page must return the Exit's address, not the publish host's and not the runner's. Killing that Exit must move the next request to a fresh Lease with a different Exit address. The recorded evidence names the Slot, the published port, the Exit and the address the echo endpoint returned.

**Blocked by:** 06, 07

**Status:** ready-for-human

- [ ] One request from the publish host through a Lease returns the Exit's address.
- [ ] The same request does not return the publish host's address or the runner's address.
- [ ] After the Exit is killed, the next request uses a fresh Lease and returns a different Exit address.
- [ ] The evidence names the Slot, the published port, the Exit and the returned address.
- [ ] A run that cannot be performed is recorded as "could not run", and the ticket stays open.

## Comments

Could not run on 2026-12-08. No publish host is configured for this repository or this
machine: there is no `TUXPOOL_RELAY_HOST` or `TUXPOOL_RELAY_USER` variable, no
`TUXPOOL_RELAY_SSH_KEY` secret, no SSH host for one in `~/.ssh/config`, and no relay entry
in `.env`. The live run therefore has nothing to open the reverse tunnel to.

To run it, the operator needs:

- a publish host reachable by an outbound SSH connection from a GitHub runner, with an
  account that permits reverse forwards;
- its SSH user and private key, set as the repository variables and secret above;
- this branch pushed, because `slot.yml` is dispatched from a ref.

Evidence still owed: the Slot, the published port, the Exit, the address the echo endpoint
returns, and a second request after that Exit is killed that returns a different Exit
address. Status stays `ready-for-human`; the ticket is not closed.
