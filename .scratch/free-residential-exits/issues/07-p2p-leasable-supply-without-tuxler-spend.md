# 07: P2P Exits count as leasable supply without touching Tuxler accounting

**What to build:** P2P residential Exits count as leasable Exits everywhere leasable Exits count: Snapshot and Cockpit supply totals, demand-gated growth checks, and the Runner's rotation and shape gate. Lease allocation treats Tuxler and P2P residential Exits equally through the existing country and Demand filters with no source preference, and Consumers cannot request or filter by source. P2P Exits cost no Tuxler Changes and do not affect Bucket Allowance, spent-bucket checks, or Tuxler change accounting.

**Blocked by:** 04 (Runner exit-fill from Pool memory to leasable P2P Exits on the Slot Gateway)

**Status:** ready-for-agent

- [ ] With mixed Tuxler and P2P residential Exits, Snapshot leasable count, Cockpit supply totals, demand-gated growth, and the Runner rotation and shape gate all count both sources as leasable supply.
- [ ] Lease allocation selects from both sources equally under the existing country and Demand filters with no source preference, and Consumers cannot request or filter by source.
- [ ] Registering, leasing, losing, or refilling P2P residential Exits leaves Tuxler Changes, Bucket Allowance, and spent-bucket checks unchanged.
- [ ] `npm test`, `npm run lint`, and `npm run verify:worker` pass, and `npm run e2e:browser` plus the Astryx doctor on built web output pass for any Cockpit change.
