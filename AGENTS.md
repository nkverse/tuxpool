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
- Checks: `npm run lint`, `npm test`, `npm run check:issues`. CI also runs
  `scripts/edge-check.mts` against local workerd and `npm run e2e:browser`.
- Deploy: `npm run deploy`; verify the release with `npm run prod:check`.
