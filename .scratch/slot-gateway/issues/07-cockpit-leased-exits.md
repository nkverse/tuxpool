# 07: The cockpit shows leased Exits

**What to build:** The Exits destination shows, for each Exit, whether it is leased and which consumer holds it, next to the existing live and country columns. A leased count matches the snapshot. When a Lease ends, the Exit returns to the unleased view on the next snapshot without a reload. Existing filters, sorting and totals keep working.

**Blocked by:** 03

**Status:** ready-for-agent

- [ ] The Exits destination shows a lease column for each row, and the row keeps its existing `data-testid` of `exit-row-<address>`.
- [ ] The lease column names the holding consumer, and the cockpit shows a leased count that matches the snapshot.
- [ ] An Exit whose Lease ends returns to the unleased view on the next snapshot, with no reload.
- [ ] Existing filters, sorting and totals keep working.
- [ ] `npm run e2e:browser` proves the leased view.
