# 03: The Pool hands out Leases to declared demand

**What to build:** The Worker gains a consumer token and a consumer role, separate from the operator and runner tokens. A consumer joins the existing Pool feed and declares `parallel` and an optional country. The Pool issues one Lease per live Exit, up to that number, and only for Slots that have reported a Gateway. Each Lease carries the Gateway host and port, the SOCKS5 username `lease`, the signed token, the Exit IP, the country, and the expiry. One Exit, one Lease. A release returns the Exit to the Pool. An empty Pool sends nothing. The snapshot gains the Lease list and a leased count, and the snapshot schema is bumped.

**Blocked by:** 01, 02

**Status:** resolved

- [x] A consumer ticket is accepted on the feed, and an operator token and a runner token are both refused when they try to declare demand.
- [x] A consumer that declares `parallel: 3` receives at most three Leases.
- [x] Two consumers never hold the same Exit at once.
- [x] Releasing a Lease leads the Pool to offer another live Exit when one exists, and to send nothing when none exists.
- [x] With no live Exit, the consumer receives no Lease and no error, and receives a Lease when an Exit becomes live.
- [x] Each Lease names a Gateway host and port, the username `lease`, a signed token, the Exit IP, the country, and an expiry.
- [x] A Lease is never issued for a Slot that has not reported a Gateway.
- [x] The snapshot carries the Lease list and a leased count, and its schema value is higher than before.
- [x] `npm run verify:worker` proves the above over the real Worker and Durable Object.

## Comments

Branch `ticket/03-pool-issues-leases`, commit `e05ad924`, merged into
`feat/slot-gateway` by fast-forward.

- `src/edge/leases.ts` is the pure allocator and the one place exclusivity is decided.
  `src/edge/leases.test.ts` covers the demand bound, two-consumer exclusivity, a leased
  Exit being skipped, an expired Lease freeing its Exit, Gateway and connection
  qualification, the country match, and clamping.
- `src/edge/index.ts` and `src/edge/auth.ts` add the consumer role and `CONSUMER_TOKEN`.
  A consumer bearer mints only a consumer ticket; the Pool token and the UI cookie may
  not mint one, and a consumer bearer may not mint runner or ui.
- `src/edge/pool-object.ts` keeps the Lease table, signs the token in one place, pushes
  each Lease to its owning socket, releases on `release` and on socket close, restores
  open demand after hibernation, and adds `leases` plus `counts.leased` to the snapshot
  at `SNAPSHOT_SCHEMA` 5. The snapshot carries `LeaseView`, which has no signed token.
- `scripts/edge-check.mts` adds 14 consumer checks, including the parallel bound, two
  consumers on distinct Exits, empty-pool silence, release offering another Exit, the
  Gateway requirement, and socket-close release.

Checks: `npm test` 671 pass, `npm run lint` clean, `npm run verify:worker` 83 checks
passing over local workerd.
