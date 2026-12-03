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
