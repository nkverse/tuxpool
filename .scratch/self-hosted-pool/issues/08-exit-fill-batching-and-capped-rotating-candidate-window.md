# 08: Exit-fill batching and capped rotating candidate window

**What to build:** The Pool accepts a batched proxy-verdicts request that carries an array of candidate verdicts and applies the whole array in one Pool mutation, one state persist and one Snapshot broadcast, while the existing single-verdict request stays accepted with the same candidate outcomes. The Runner exit-fill step accumulates verdicts and sends them in bounded batches, and each pass probes a capped free-feed candidate window of about 500 candidates by default, configurable by env, rotating the window between passes so new exits are still discovered over time. Pool proxy-memory candidates still run first, the existing concurrency bound stays, and qualification criteria do not change.

**Blocked by:** 01

**Status:** resolved

## Acceptance criteria

- [x] A batched proxy-verdicts request applies all verdicts with one Pool mutation, one state persist and one Snapshot broadcast, and the existing single-verdict request still works.
- [x] Runner tests with a fake Pool client show verdicts accumulate into bounded batches and a pass stops at the configured candidate cap.
- [x] Runner tests show rotation moves the free-feed candidate window between passes while qualification decisions stay unchanged.
- [x] Pool proxy-memory candidates still run first and the existing candidate concurrency bound is unchanged.
- [x] `npm test`, `npm run lint` and `npm run check:issues` pass.

## Comments

- 2026-12-25: Resolved on branch `self-hosted-pool/08-exit-fill-batching` at commit `c37b800ae70ecd6dc1f4a2bb48e5ef257144d8c8`.
- The Pool accepts `{verdicts:[...]}` and a top-level verdict array as one batch. `handleProxyVerdicts` applies the whole batch with one persist and one Snapshot broadcast; the single-verdict request is unchanged. New tests prove both batch forms and single requests each produce one persist and one broadcast.
- Runner exit-fill accumulates verdicts into bounded batches (`TUXPOOL_EXIT_FILL_VERDICT_BATCH_SIZE`, default 50) and flushes the remainder at pass end, time-box and abort. Feed fallback probes a capped rotating window over the ranked usable feed (`TUXPOOL_EXIT_FILL_FEED_CAP`, default 500); the rotation cursor lives on the Runner's exit-fill state and advances across passes. Pool proxy-memory candidates still run before feeds, concurrency stays at 8 by default, and qualification criteria are unchanged.
- `npm test`: pass (1365 tests, 0 fail).
- `npm run lint`: pass (typecheck, worker typecheck, web typecheck, test typecheck, knip, canonical check).
- `npm run check:issues`: pass.
- 2026-12-25: Code review follow-up on branch `self-hosted-pool/code-review-fixes` at commit `87ff640b5ccdc06bbda71bff0d0688e2c5d9a70e`. `initialExitFillFeedWindowOffset(slot, runId)` seeds the Runner's initial free-feed window deterministically from the Slot and persistent run identity, so new Runner processes start at different windows while pass-to-pass rotation, qualification, cap and concurrency stay unchanged; `scripts/runner.mts` falls back to `TUXPOOL_RUN_ID` when `GITHUB_RUN_ID` is absent. Tests in `src/exit-fill.test.ts` and `src/runner-gateway.test.ts` prove distinct run-id windows and continued rotation.
