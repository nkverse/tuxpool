## Agent skills

Issue tracker, triage labels and domain docs: see the Agent skills section in the global `~/AGENTS.md` (docs/agents/issue-tracker.md, triage-labels.md, domain.md in this repo).

### Environment

- Node version is pinned in `.nvmrc`.
- Create agent worktrees with `npm run worktree:new -- --ticket <name>` under
  `.worktrees/`; never put worktrees on `/tmp` (small tmpfs). Pass optional
  `--branch <slug>/NN-<ticket>` for spec ticket branches (default `ticket/<name>`).
- Before implementing a spec with tickets, read `docs/agents/spec-contracts.md`.
- Live evidence is dispatched through `.github/workflows/live-slot.yml`; see
  `docs/agents/live-runs.md`. Never copy it to a temporary workflow or push it to `main`.
- Script names for checks and status tools live in `package.json`. Stack
  deploy, systemd, backup and restore live in `/home/cipherlogs/Repos/AI/infra`.
  Landing, rendering, deploy and rollback recipes: `docs/agents/landing.md`
  and `README.md`. Status commands and their env: `docs/agents/live-runs.md`;
  run `npm run relay:push` only when updating the relay host is in scope.
- Search `src`, `scripts`, `web/src`, `packages` (or rely on `.ignore`) rather
  than broad `web` to avoid `node_modules` output.
- GitHub identity: `nkverse`. Commits use that author, and the repo-local
  `core.sshCommand` selects `~/.ssh/nkverse`; the GitHub MCP and `GITHUB_PAT_TOKEN` need an
  account that can see this repository.

### Ops checks & invariants

- Before claiming pool state, run a live check: `npm run pool:snapshot` (owner snapshot
  via session login, read-only) or `node --import tsx scripts/snapshot-summary.mts`
  (consumer feed, read-only); `npm run pool:command -- <action> <slot> [arg]` writes
  Pool commands; `npm run relay:status` for relay hosts; `gh run view <id>` for CI
  conclusions.
- Counting a Root's children: count live depth-1 exits from the snapshot, never
  `root.children` — `dropNode` (`src/tree.ts`) retains shadow-dropped leaves; see the
  `growOneChild` comment in `src/runner.ts`.
- VPN Gate provider/API facts and refresh cadence: `docs/vpngate.md`.
