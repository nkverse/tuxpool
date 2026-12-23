# 06: Liveness death and refill for P2P Exits

**What to build:** P2P residential Exits use the same liveness prober cadence and two-consecutive-failure death rule as Tuxler Exits. A P2P Exit declared dead ends its Leases with lease-lost and is replaced by a refill pass while the Slot holds. Each refill pass has its own 5-minute time box and concurrency 8, checks Pool memory before feeds, has no fixed cap, continues until candidate exhaustion, and spends no Tuxler Changes. Proxy health memory survives across Cycles so a next Slot can reuse a qualified proxy.

**Blocked by:** 05 (Feed fallback discovery for exit-fill)

**Status:** resolved

- [x] A P2P Exit failing one probe remains live; failing a second consecutive definitive probe marks it dead, ends its Leases with lease-lost, removes it from leasable supply, and starts a refill pass while the Slot still holds.
- [x] A refill pass probes Pool memory before feeds, has its own 5-minute time box and concurrency 8, has no fixed cap, and registers replacement `p2p-residential` Exits as they qualify.
- [x] Refill and death spend zero Tuxler Changes and leave Bucket Allowance and spent-bucket accounting unchanged.
- [x] Liveness cadence and the two-consecutive-failure rule match Tuxler Exits, and proxy health records remain available across Cycles.
- [x] `npm test` including the Runner FakeRelay and cleanup suites, `npm run lint`, and `npm run verify:worker` pass.

## Comments

- Branch: `free-residential-exits/06-p2p-exit-liveness-death-and-refill`.
- Commit: `748ff677`.
- Merge: `2aedcd8e` merged `free-residential-exits-integration` (ticket 07) before the final gates.
- Checks passed: `npm run check:issues`, `npm run lint`, `npm test`, `npm run web:build`, `npm run verify:worker`, `npm run preflight`.
