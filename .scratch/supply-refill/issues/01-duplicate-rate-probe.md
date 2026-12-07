# 01: Measure duplicate returns from fresh Roots

**What to build:** An operator can run `npm run probe:dupes` against the live relay and get, per buy, the returned IP, whether it duplicates an IP already seen, the relay outcome, and how much of the home Bucket is spent. The run ends with duplicate rate overall and per depletion band, a distinct/repeat/refusal table, and the total Changes spent. The verdict is recorded in `docs/measurements.md` as the evidence for the saturation threshold.

**Blocked by:** None (can start immediately)

**Status:** resolved

- [x] `npm test` proves the pure aggregation reducer from a scripted outcome sequence: distinct, repeat-by-IP, same-IP/same-port, refusal, and per-band rates.
- [x] `npm run probe:dupes` with missing credentials exits `2` with a clear message and spends no Change.
- [x] A run with `--buys N` prints one JSON line per buy and a summary; it stops on `limit`, `not-available`, silence, or the cap, and never spends more than `N` or the remaining Allowance.
- [x] Each buy opens a fresh session, the output identifies it as a fresh Root from the same home Bucket, and duplicate detection is by IP across all buys.
- [x] The summary reports duplicate rate overall and per depletion band, and counts same-IP/new-port separately from same-IP/same-port.
- [x] An optional liveness check proves a repeated IP through the existing exit probe and spends no Change; it is skipped, not failed, when the probe endpoint is unusable.
- [x] `docs/measurements.md` gains a numbered section with the command, the verbatim output, the Change cost, and a verdict on the hypothesis.
- [x] `npm run lint` and `npm run check:issues` pass.

## Comments

- Branch: `ticket/supply-refill-01`
- Commit: `890fda33` (reducer, probe, `package.json`, `docs/measurements.md` §13)
- `npm test` — 508/508 pass
- `npm run lint` — pass (typecheck, worker typecheck, web typecheck, test tsconfig, knip)
- `npm run check:issues` — pass, 5 supply-refill tickets
- Live run: `npm run probe:dupes -- --buys 20` — 19 buys, 10 distinct IPs, 9 repeats (8 same-IP/same-port, 1 same-IP/new-port), 0 refusals, duplicate rate 0.47 overall and 0.50 / 0.40 / 0.50 by band, **10 Changes** metered (`0 → 10/10`). Stopped on `limit`; the 20-buy cap was not reached.
- Verdict: the hypothesis is not supported — duplicate rate is flat across depletion, every repeat was the exit the previous buy had just delivered, and every metered Change returned a distinct IP. Unmetered repeats cost nothing, so the saturation strike must count metered Changes, not duplicate replies. Recorded as `docs/measurements.md` §13.
- Deviation: the first live summary counted one Change per `changed` reply (19). The Bucket counters in the same lines showed 10, so the reducer now meters by the before/after delta when every buy has both reads, falls back to counting replies otherwise, and reports which (`changesMetered`). §13's summary line was regenerated from the verbatim buy lines with no further buy.
- The `--liveness` arm did not run live: the run ended on `limit`, so no repeat exit was still held. It spends no Change by construction and skips, rather than fails, on an unusable endpoint or a non-repeating latest exit.
- `npm run probe:dupes` with no credentials — exit `2`, "no Change was spent".
