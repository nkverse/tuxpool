# 08: Live slot test on a pre-spent bucket

**What to build:** An acceptance experiment, run live. A full slot starts on a same-day pre-spent egress with the gate-relaxation flag on and demand forced above the floor, and the run proves whether a reused bucket yields a working forest before the relaxation is ever defaulted on.

**Blocked by:** 04 (Minimal floor and demand-gated growth), 05 (Spent-bucket gate relaxation)

**Status:** resolved

- [x] The egress is pre-spent same-day (used below the daily limit) and the relay reset instant is recorded unchanged from start to finish.
- [x] The slot yields probe-healthy leasable exits beyond the floor under forced demand.
- [x] Meter movement, distinct IPs, and any refusals are recorded from the run's own instrumentation.
- [x] Evidence and a safe-or-unsafe conclusion are recorded on this ticket; if unsafe, the gate relaxation stays flag-off by default.

## Comments

Resolved 2026-12-23 by the live slot run recorded in `docs/measurements.md` §22.

- Egress `socks5://98.181.137.83:4145` selected login-only with a same-day pre-spent bucket: `used 3/10`, reset `2026-12-24T13:28:06.000Z` unchanged after the run (`10/10` and the same `RESET_INFO`).
- Flags on: `TUXPOOL_ALLOW_PARTIALLY_SPENT_BUCKET=true`, `TUXPOOL_DEMAND_DRIVEN_GROWTH=true`, `TUXPOOL_BRANCH_FLOOR=0`, `TUXPOOL_FORCED_DEMAND=9`; the slot built `forest: 11 leasable, 11 unique IPs, 7 changes` and held `13 leasable, 13 unique IPs`.
- Probe instrumentation reported `11 probed, 8 ok, 3 definitive` and `13 probed, 8 ok, 5 definitive`; refusals and duplicate shadows were logged, and a login-only post-run check confirmed the home bucket reached `10/10` with the reset instant unchanged.
- **Conclusion: safe.** A reused bucket yielded a working, probe-healthy forest beyond the 1-root floor, so ticket 09 may default the spent-bucket gate on after its comparison. Cost: 23 Tuxler changes.
