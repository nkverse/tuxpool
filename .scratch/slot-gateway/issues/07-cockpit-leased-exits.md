# 07: The cockpit shows leased Exits

**What to build:** The Exits destination shows, for each Exit, whether it is leased and which consumer holds it, next to the existing live and country columns. A leased count matches the snapshot. When a Lease ends, the Exit returns to the unleased view on the next snapshot without a reload. Existing filters, sorting and totals keep working.

**Blocked by:** 03

**Status:** resolved

- [x] The Exits destination shows a lease column for each row, and the row keeps its existing `data-testid` of `exit-row-<address>`.
- [x] The lease column names the holding consumer in `data-testid="exit-lease-<address>"`, and `data-testid="totals-leased"` matches `counts.leased`.
- [x] An Exit whose Lease ends returns to the unleased view on the next snapshot, with no reload.
- [x] Existing filters, sorting and totals keep working.
- [x] `npm run e2e:browser` proves the leased view.

## Comments

Branch `ticket/07-cockpit-leased-exits`, commit `cff88bf1`, merged into
`feat/slot-gateway` by fast-forward.

- `web/src/exit-lease-model.ts` indexes a snapshot's Leases by `${ip}:${port}`, the same
  address the row uses. Three unit tests cover the lookup, an offered Exit, and the
  newest Lease winning.
- `web/src/ExitTable.tsx` adds the Lease column and the `exit-lease-<address>` cell,
  keeps `exit-row-<address>`, and adds the `totals-leased` count from
  `snapshot.counts.leased`. The inspector shows the same holder.
- `scripts/cockpit-scenario.mts` adds the consumer flow: mint a consumer ticket, declare
  `parallel: 1`, read `consumer-1` and `totals-leased` 1 in the browser, sort, release,
  then read `Unleased` and 0 from the next snapshot with no reload. The existing stamps
  for log in, both tables, the inspector, commands, config, and the narrow drawer still
  pass.

Checks: `npm test` 674 pass, `npm run lint` clean, `npm run web:build` clean,
`npm run e2e:browser` passes locally with the stamp "leased Exit names its consumer and
returns to offered". The Astryx doctor on `web/dist` passed with the project-pinned
CLI 0.7.17 (pass 5, warn 0, fail 0); 0.7.21 is not published, so the exact command from
the skill could not run.
