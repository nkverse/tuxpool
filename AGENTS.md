## Agent skills

### Issue tracker

Issues live as local markdown under `.scratch/<feature>/`. See `docs/agents/issue-tracker.md`.

### Triage labels

Default five-role vocabulary, recorded as `Status:` lines in issue files. See `docs/agents/triage-labels.md`.

### Domain docs

Single-context: `GLOSSARY.md` + `docs/adr/` at the repo root. See `docs/agents/domain.md`.

### Environment

- Node 22 is pinned in `.nvmrc`; `npm run preflight` refuses the wrong major.
- Create agent worktrees with `npm run worktree:new -- --ticket <name>`. It keeps them
  under `.worktrees/`, reuses `node_modules` without a reinstall, and prints a free
  worker port and persist dir. Do not put worktrees on `/tmp` (small tmpfs).
- Before implementing a spec with tickets, read `docs/agents/spec-contracts.md`.
- Live evidence is dispatched through `.github/workflows/live-slot.yml`; see
  `docs/agents/live-runs.md`. Never copy it to a temporary workflow or push it to `main`.
- Status tools: `npm run pool:snapshot`, `npm run relay:status`, `npm run check:tailnet`.
  `npm run relay:push` updates the relay host, so run it only when that step is in scope.
  The commands and their env are in `docs/agents/live-runs.md`.
- Checks: `npm run lint`, `npm test`, `npm run check:issues`. CI also runs
  `npm run verify:worker` (local workerd + `scripts/edge-check.mts`) and `npm run e2e:browser`.
- Deploy: `npm run deploy` (immediate Durable Object update). `npm run prod:check` asserts the
  live snapshot schema, so an object still on old code fails the release gate.
- GitHub identity: `nkverse`. Commits use that author, and the repo-local
  `core.sshCommand` selects `~/.ssh/nkverse`; the GitHub MCP and `GITHUB_PAT_TOKEN` need an
  account that can see this repository.
