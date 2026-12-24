# 08: Exit-fill batching and capped rotating candidate window

**What to build:** The Pool accepts a batched proxy-verdicts request that carries an array of candidate verdicts and applies the whole array in one Pool mutation, one state persist and one Snapshot broadcast, while the existing single-verdict request stays accepted with the same candidate outcomes. The Runner exit-fill step accumulates verdicts and sends them in bounded batches, and each pass probes a capped free-feed candidate window of about 500 candidates by default, configurable by env, rotating the window between passes so new exits are still discovered over time. Pool proxy-memory candidates still run first, the existing concurrency bound stays, and qualification criteria do not change.

**Blocked by:** 01

**Status:** ready-for-agent

## Acceptance criteria

- [ ] A batched proxy-verdicts request applies all verdicts with one Pool mutation, one state persist and one Snapshot broadcast, and the existing single-verdict request still works.
- [ ] Runner tests with a fake Pool client show verdicts accumulate into bounded batches and a pass stops at the configured candidate cap.
- [ ] Runner tests show rotation moves the free-feed candidate window between passes while qualification decisions stay unchanged.
- [ ] Pool proxy-memory candidates still run first and the existing candidate concurrency bound is unchanged.
- [ ] `npm test`, `npm run lint` and `npm run check:issues` pass.
