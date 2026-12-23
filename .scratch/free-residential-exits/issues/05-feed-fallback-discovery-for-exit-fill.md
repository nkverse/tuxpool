# 05: Feed fallback discovery for exit-fill

**What to build:** When Pool memory yields no usable candidates or the exit-fill pass still has time-box budget, the Runner fetches and ranks the same five open-source feeds in process using the existing sweep feed resolution, normalization, ranking, and 2:1 SOCKS5/HTTP interleave. Feed candidates face the same US consumer residential qualification and exclusion rules, keep the feed name as secondary attribution, never leak credentials, and share the pass budget. Memory candidates are always tried before feed candidates, and feed and operator feed overrides remain available.

**Blocked by:** 04 (Runner exit-fill from Pool memory to leasable P2P Exits on the Slot Gateway)

**Status:** resolved

- [x] With empty or exhausted Pool memory, the exit-fill pass fetches the five feeds, ranks and interleaves them with the existing sweep rules, qualifies passing US consumer residential candidates, and registers them as `p2p-residential` Exits with the feed name as secondary attribution.
- [x] With memory candidates available, memory candidates are probed before any feed candidate, and feeds are fetched only when memory yields nothing or budget remains.
- [x] Feed and operator feed overrides behave as in the sweep, and dead or malformed feeds do not fail a pass when another source yields a qualifying candidate.
- [x] Feed credentials never appear in logs, the Snapshot, the Cockpit, Leases, or error messages.
- [x] `npm test` including the Runner FakeRelay and sweep feed suites, `npm run lint`, and `npm run verify:worker` pass.

## Comments

- Branch: `free-residential-exits/05-feed-fallback-discovery-for-exit-fill`.
- Commit: `b6dd0067`.
- Checks passed: `npm run check:issues`, `npm run lint`, `npm test`, `npm run web:build`, `npm run verify:worker`, `npm run preflight`.
