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

This ticket stays `ready-for-human`: the two-slot acceptance, supervisor cycle and real rotate are operator-run. Prerequisites: all GitHub checks green on `main`, Astryx doctor pass on the delivered build, and the cockpit deployed. Deployment gate: `npm run deploy`, then verify the release with `npm run prod:check` (read-only, exits non-zero and never prints the token or cookie).

1. **Two real slots.** Open the cockpit, pick two running slots. Stop one with Stop + confirm; the command must reach `acked` and the row must read desired `stopped`.
2. **Manual supervisor run.** First rehearse without dispatching: `gh workflow run supervisor.yml -R pilotxstudioinc/tuxpool -f dry_run=true`, then `gh run watch <run-id> -R pilotxstudioinc/tuxpool`. The log must show the stopped slot `skipped (desired stopped)` and the slots it would fill, with no workflow started. Then run it for real: `gh workflow run supervisor.yml -R pilotxstudioinc/tuxpool` and watch the same way.
3. **Scheduled cycle.** The `*/10` schedule is throttled by GitHub on this repository; expect roughly 1.5–2.5 hours between runs, not ten minutes. Wait for a scheduled run in the run list (or inspect it afterwards) and confirm the stopped slot stays stopped. Do not block acceptance on the cron cadence.
4. **Real rotate.** In the Exits view, pick a leasable exit on a connected slot, Rotate, accept the one-change warning, and confirm `acked` names the replacement. The old address must disappear from the next snapshot and changes spent must increase by one.
5. **Production browser scenario.** `TUXPOOL_URL=https://tuxpool-edge.vonii.workers.dev TUXPOOL_POOL_TOKEN=<token> TUXPOOL_SCENARIO_SLOT=slot-0 npm run e2e:browser` — this issues a real stop/start, so run it deliberately and record the transcript here.
6. **Capacity.** Restart any slot intentionally left stopped if the pool should be full.

Rollback: `git revert <merge-sha>` and redeploy, or `npx wrangler rollback`. The Durable Object document changes are additive (`desired`, `config`), so an older worker tolerates them.

Record the deployed version, the CI run, the production scenario transcript and the supervisor/rotate results below this runbook.

### Deployment record — 2026-12-03

- `feat/cockpit-v1` merged to `main` as `cad44d4f`; main CI run https://github.com/pilotxstudioinc/tuxpool/actions/runs/47132520187 is green.
- Deployed `tuxpool-edge` version `9a2ef0e4-4802-42e8-99fa-ad8b30f0ec41` (rollback target: `93bbf479-03a5-4896-94d7-3ca1c67d29da`).
- Astryx doctor on the delivered build: pass 26, warn 0, fail 0.
- Non-destructive production smoke (10 checks, no commands issued): health JSON; `/` and `/slots` app shell; unknown `/v1/*` JSON 404; XFO/Referrer-Policy/nosniff/CSP with no wildcard; wrong token 401 with no cookie; correct token sets the `HttpOnly; Secure; SameSite=Strict; Path=/; Max-Age=604800` cookie; cookie session valid; cookie snapshot is protocol 1 with 10 configured slots, 7 runtime slots and repo `pilotxstudioinc/tuxpool`; logout clears the cookie and a cookie-less request is unauthenticated.
- Read-only browser check: logged in, the slot table rendered live (slot-0 desired `running`, `waiting for supervisor`, bucket/country/spend/run link/actions), totals and tabs present, 0 console errors and 0 page errors. Screenshot: `/tmp/opencode/cockpit-run/prod-cockpit.png`.
- Not the acceptance: the two-slot stop, manual + scheduled supervisor proof, real rotate and production browser scenario below remain operator-run. The fixed supervisor is on `main`, so the next scheduled cycle exercises it; observe its result before starting the acceptance.

### Hardening redeploy — 2026-12-03

- Merged `chore/retro-hardening` as `f9e30055`; main CI (`check`, `worker-e2e`, `browser`) is green.
- Redeployed `tuxpool-edge` as `f6be514d-2b5e-4229-9987-7dce6677120c` via `npm run deploy`. Rollback target for the cockpit release remains `9a2ef0e4-4802-42e8-99fa-ad8b30f0ec41`.
- `npm run prod:check` passed 11 checks after the redeploy (health, shell/deep link, JSON 404, headers/CSP, cookie flags/session, snapshot config/repo, logout-clear).
