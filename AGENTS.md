## Agent skills

Issue tracker, triage labels and domain docs: see the Agent skills section in the global `~/AGENTS.md` (docs/agents/issue-tracker.md, triage-labels.md, domain.md in this repo).

### Environment

- Node version is pinned in `.nvmrc`.
- Create agent worktrees with `npm run worktree:new -- --ticket <name>` under
  `.worktrees/`; never put worktrees on `/tmp` (small tmpfs).
- Before implementing a spec with tickets, read `docs/agents/spec-contracts.md`.
- Live evidence is dispatched through `.github/workflows/live-slot.yml`; see
  `docs/agents/live-runs.md`. Never copy it to a temporary workflow or push it to `main`.
- Script names for checks, status tools and deploy live in `package.json`.
  Landing, rendering, deploy and rollback recipes: `docs/agents/landing.md`
  and `README.md`. Status commands and their env: `docs/agents/live-runs.md`;
  run `npm run relay:push` only when updating the relay host is in scope.
- GitHub identity: `nkverse`. Commits use that author, and the repo-local
  `core.sshCommand` selects `~/.ssh/nkverse`; the GitHub MCP and `GITHUB_PAT_TOKEN` need an
  account that can see this repository.
