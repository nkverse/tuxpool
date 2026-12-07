# 01: Measure duplicate returns from fresh Roots

**What to build:** An operator can run `npm run probe:dupes` against the live relay and get, per buy, the returned IP, whether it duplicates an IP already seen, the relay outcome, and how much of the home Bucket is spent. The run ends with duplicate rate overall and per depletion band, a distinct/repeat/refusal table, and the total Changes spent. The verdict is recorded in `docs/measurements.md` as the evidence for the saturation threshold.

**Blocked by:** None (can start immediately)

**Status:** ready-for-agent

- [ ] `npm test` proves the pure aggregation reducer from a scripted outcome sequence: distinct, repeat-by-IP, same-IP/same-port, refusal, and per-band rates.
- [ ] `npm run probe:dupes` with missing credentials exits `2` with a clear message and spends no Change.
- [ ] A run with `--buys N` prints one JSON line per buy and a summary; it stops on `limit`, `not-available`, silence, or the cap, and never spends more than `N` or the remaining Allowance.
- [ ] Each buy opens a fresh session, the output identifies it as a fresh Root from the same home Bucket, and duplicate detection is by IP across all buys.
- [ ] The summary reports duplicate rate overall and per depletion band, and counts same-IP/new-port separately from same-IP/same-port.
- [ ] An optional liveness check proves a repeated IP through the existing exit probe and spends no Change; it is skipped, not failed, when the probe endpoint is unusable.
- [ ] `docs/measurements.md` gains a numbered section with the command, the verbatim output, the Change cost, and a verdict on the hypothesis.
- [ ] `npm run lint` and `npm run check:issues` pass.
