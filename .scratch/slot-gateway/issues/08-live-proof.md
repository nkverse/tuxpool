# 08: Live proof from the publish host

**What to build:** One real Slot from a GitHub runner, one real Exit, and one request from the publish host through the tunnel, which is where `v1` puts the consumer. The page must return the Exit's address, not the publish host's and not the runner's. Killing that Exit must move the next request to a fresh Lease with a different Exit address. The recorded evidence names the Slot, the published port, the Exit and the address the echo endpoint returned.

**Blocked by:** 06, 07

**Status:** resolved

- [x] One request from the publish host through a Lease returns the Exit's address.
- [x] The same request does not return the publish host's address or the runner's address.
- [x] After the Exit is killed, the next request uses a fresh Lease and returns a different Exit address.
- [x] The evidence names the Slot, the published port, the Exit and the returned address.
- [x] A run that cannot be performed is recorded as "could not run", and the ticket stays open.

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

Resolved 2026-12-23. Live Slot `slot-0` (run `51411616457`) published the stable endpoint
`100.107.164.17:1080`. The first proof from the operator host through a Lease returned the
Exit's own address, not the host's or the runner's:

```
live-proof lease=b192f473-41fc-4a66-be07-33be0ab37740 slot=slot-0 exit=46.110.216.245 gateway=100.107.164.17:1080 observed=46.110.216.245 echo=http://ipwho.is:80/
```

Then Exit `46.110.216.245` (a depth-1 leaf) was killed with
`npm run pool:command -- rotate slot-0 46.110.216.245` (command
`6242fcf8-ed22-47bb-9671-7a04e24d3fb2`, status `delivered`). A snapshot confirmed the old
Exit was no longer live (`live: false`), and the next proof took a fresh Lease and returned
a different Exit address:

```
live-proof lease=97b69ee0-8924-412e-ba45-0b8edcf9a3c1 slot=slot-0 exit=70.236.174.91 gateway=100.107.164.17:1080 observed=70.236.174.91 echo=http://ipwho.is:80/
```

A first attempt before the Slot had supply failed with Gateway `connect-refused`; a later
attempt on stale supply failed while the Slot was rebuilding. Both were retried on the
healthy Slot and are not evidence of a Gateway fault. `live:proof` now exits promptly after
flushing its result instead of waiting on the feed's close handshake.
