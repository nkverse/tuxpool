# 16: Production live acceptance

**What to build:** With a real deploy and real pool credentials, prove the cockpit and the supervisor behave as the spec requires in production. This is the operator-run acceptance from the spec.

**Blocked by:** 06 (Supervisor obeys config and intent), 12 (Slot controls: drain and rotate), 15 (Cockpit browser scenario).

Status: ready-for-human

- [ ] Deploy only when all GitHub checks are green.
- [ ] Two real slots run. Stop one through the cockpit and see the ack.
- [ ] Run the supervisor manually and confirm it skips the stopped slot. Let one scheduled cycle pass and confirm the slot stays stopped.
- [ ] Rotate a real exit and confirm the old address is gone and one change is spent.
- [ ] Run the browser scenario against production and record the result.
- [ ] The Astryx doctor passes on the delivered build.

## Comments

### Operator acceptance runbook (post-deploy)

This ticket stays `ready-for-human`: the two-slot acceptance, supervisor cycle and real rotate are operator-run. Prerequisites: all GitHub checks green on `main`, Astryx doctor pass on the delivered build, and the cockpit deployed.

1. **Two real slots.** Open the cockpit, pick two running slots. Stop one with Stop + confirm; the command must reach `acked` and the row must read desired `stopped`.
2. **Manual supervisor run.** `gh workflow run supervisor.yml -R pilotxstudioinc/tuxpool`, then `gh run watch <run-id> -R pilotxstudioinc/tuxpool`. The log must show the stopped slot `skipped (desired stopped)` and fill only the others from `config.slots`/defaults.
3. **Scheduled cycle.** Wait for the next `*/10` schedule (or inspect the run list) and confirm the stopped slot stays stopped.
4. **Real rotate.** In the Exits view, pick a leasable exit on a connected slot, Rotate, accept the one-change warning, and confirm `acked` names the replacement. The old address must disappear from the next snapshot and changes spent must increase by one.
5. **Production browser scenario.** `TUXPOOL_URL=https://tuxpool-edge.vonii.workers.dev TUXPOOL_POOL_TOKEN=<token> TUXPOOL_SCENARIO_SLOT=slot-0 npm run e2e:browser` — this issues a real stop/start, so run it deliberately and record the transcript here.
6. **Capacity.** Restart any slot intentionally left stopped if the pool should be full.

Rollback: `git revert <merge-sha>` and redeploy, or `npx wrangler rollback`. The Durable Object document changes are additive (`desired`, `config`), so an older worker tolerates them.

Record the deployed version, the CI run, the production scenario transcript and the supervisor/rotate results below this runbook.
