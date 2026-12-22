# 08: Live slot test on a pre-spent bucket

**What to build:** An acceptance experiment, run live. A full slot starts on a same-day pre-spent egress with the gate-relaxation flag on and demand forced above the floor, and the run proves whether a reused bucket yields a working forest before the relaxation is ever defaulted on.

**Blocked by:** 04 (Minimal floor and demand-gated growth), 05 (Spent-bucket gate relaxation)

**Status:** ready-for-human

- [ ] The egress is pre-spent same-day (used below the daily limit) and the relay reset instant is recorded unchanged from start to finish.
- [ ] The slot yields probe-healthy leasable exits beyond the floor under forced demand.
- [ ] Meter movement, distinct IPs, and any refusals are recorded from the run's own instrumentation.
- [ ] Evidence and a safe-or-unsafe conclusion are recorded on this ticket; if unsafe, the gate relaxation stays flag-off by default.

## Comments

Held for human live run: needs a pre-spent same-day egress with TUXPOOL_ALLOW_PARTIALLY_SPENT_BUCKET on, TUXPOOL_DEMAND_DRIVEN_GROWTH on and demand forced above the floor. Cannot be executed from a worktree; flags stay off by default until this experiment passes.
