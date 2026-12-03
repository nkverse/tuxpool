# 06: Supervisor obeys config and intent

**What to build:** The scheduled supervisor fills exactly the configured slots with the configured defaults, skips slots whose desired state is stopped, and fails closed when it cannot read the pool.

**Blocked by:** 05 (Pool config with validation and inventory semantics).

**Status:** ready-for-agent

- [ ] Before any dispatch the supervisor reads the pool snapshot. If that read fails, the job fails and dispatches nothing.
- [ ] It fills exactly the slot names in config, with the configured country, roots, branch, hold minutes and max cycles. No hardcoded slot count remains.
- [ ] A slot with desired `stopped` is skipped on a manual run and on the next scheduled run.
- [ ] A slot absent from config is never dispatched.
- [ ] The pool URL and token come from workflow variables or secrets and never appear in logs.
- [ ] Evidence from a manual supervisor run against a test pool with two slots, one stopped, is recorded under `## Comments` in this ticket.
- [ ] All GitHub checks are green on the pushed branch.

## Comments

Local evidence (2026-12-03), against a fresh local worker on port 8819 with a fresh
persist dir and `POOL_TOKEN=dev-token`. No real runner or workflow run was started.

1. Two-slot config written through `PUT /v1/config`, then `slot-1` stopped through
   `POST /v1/command` (no runner connected, so it acked immediately):

   ```json
   {"slots":["slot-0","slot-1"],"defaults":{"country":"DE","roots":7,"branch":3,"holdMinutes":30,"maxCycles":25},"updatedAt":1796305354001}
   {"id":"579cf369-d04b-4ad5-bef4-be9e92cbe014","action":"stop","slot":"slot-1","arg":null,"params":null,"issuedAt":1796305354025,"issuedBy":"ui","status":"acked","result":"stopped; no runner connected"}
   ```

2. `DRY_RUN=1` against `http://127.0.0.1:8819`. `slot-0` would be dispatched with the
   configured defaults; `slot-1` is skipped because its desired state is stopped:

   ```
   configured slots: slot-0, slot-1
   slot-1: skipped (desired stopped)
   slot-0: dispatch as 0 (DE, roots 7)
   dry run: 1 would dispatch, 1 skipped; no workflow run started
   exit=0
   ```

3. Worker stopped, same command again. The snapshot read fails before any decision,
   nothing is dispatched, and the exit is non-zero. Neither the URL nor the token is
   printed:

   ```
   supervisor: cannot read pool snapshot (ECONNREFUSED)
   exit=1
   ```

4. Worker process killed and the persist dir removed after the run.

Production note: the manual-run and scheduled-cycle attestation against the real pool
is executed in the operator acceptance runbook (ticket 16), after the acceptance stop.
The `gh` calls now pass `-R "$GITHUB_REPOSITORY"`, fixing the scheduled runs that failed
with `failed to determine base repo: fatal: not a git repository`.
