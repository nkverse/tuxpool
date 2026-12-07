# 06: A lease has a life, and it ends visibly

**What to build:** A lease is exclusive, releasable, and honest about death. Two consumers never
hold the same exit, giving a lease back makes its exit available again, and a lease whose exit
disappears reads as lost instead of silently moving to a different address.

**Blocked by:** 04

**Status:** ready-for-agent

- [ ] Two lease requests made while two exits are live return two different egress addresses.
- [ ] Requesting a third lease while only two exits are live waits or refuses instead of
      reusing an address that is already leased.
- [ ] `DELETE /v1/lease/{id}` makes that address available to the next request, and the deleted
      lease reads as released afterwards.
- [ ] When the underlying exit disappears, `GET /v1/lease/{id}` reports the lease as lost, and
      a request through its port fails rather than exiting from a different address.
- [ ] A lease that reaches its replacement deadline without being released reports expired.

Checks: `npm test`; `npm run verify:gateway`.
