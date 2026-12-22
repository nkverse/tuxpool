# 03: Sweep runs inside a hard time-box and stops starting probes on pass

**What to build:** The sweep has a hard 6-minute overall time-box, a 150 candidate cap, concurrency 8, and three consecutive fresh connection confirmations, with the existing per-probe limits unchanged. Each budget is a script constant with a CLI override, including `--time-box-ms`, `--limit`, `--concurrency`, and `--confirm-connections`, and the existing flag names keep working. Once a candidate passes, the sweep stops starting new probes, lets in-flight probes settle, and returns the passing proxy promptly. The behavior is proven with an injected clock and injected probes.

**Blocked by:** None (can start immediately)

**Status:** ready-for-agent

- [ ] The sweep defaults to a 6-minute overall time-box, a 150 candidate cap, concurrency 8, and three consecutive fresh connection confirmations.
- [ ] CLI flags override each sweep budget, and the existing `--limit` and `--concurrency` flags still select the candidate cap and worker pool size.
- [ ] Once a proxy passes, no new probes start, in-flight probes settle before the sweep returns, and the passing proxy is returned.
- [ ] A sweep that reaches the time-box stops starting new probes, settles in-flight probes, and exits without a passing proxy rather than waiting for every candidate.
- [ ] The sweep never probes more candidates than the cap, even when feeds supply more.
- [ ] `npm test` and `npm run lint` pass, covering the time-box, cap, concurrency, confirmation count, and immediate-stop behavior through injected clock and probes.

