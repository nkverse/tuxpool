# Landing runbook

Short pointers and hard-won rules for landing work. Detailed recipes stay in
the files named here; this page says where they live and what not to do.

## Landing a branch

- Run the gates in the integration worktree first, before merging.
- Merge in the main checkout at the repo root. `main` is checked out there,
  so merging `main` inside a worktree is not possible and must not be tried.
- If the branch is not on origin, backup-push it before merging:
  `git push -u origin <branch>`.
- Delete branches only after the merge to `main` is confirmed. Use
  `git branch -d` for merged branches. Never delete an unmerged branch.
  Use `-D` only for a branch that was explicitly superseded and transcribed
  elsewhere, with a provenance note saying where its content went.
- After remote branch deletes, run `git fetch --prune` so local remote
  tracking branches match origin.

## Landing hygiene

- Squash or rename debug and WIP commits before landing. New commits with
  `debug(...)` or `wip` subjects are rejected by the pre-push hook
  (`scripts/check-commits.mts`).

## Deploy

- The self-hosted stack belongs to `/home/cipherlogs/Repos/AI/infra`
  (`cipherlogs/infra`). Follow its `README.md` and `runbooks/cutover.md` for
  the Compose stack, fresh env file, systemd boot unit, Tailscale Serve and
  backup and restore. The tuxpool repository owns its Dockerfiles and checks,
  not a deploy script.
- Build and restart locally with `docker compose build` and
  `docker compose up -d` from the infra checkout. The default Slot launcher is
  local Docker (`TUXPOOL_SLOT_LAUNCHER=local`). The optional GitHub Actions
  launcher fallback is documented in the infra `runbooks/github-launcher.md`;
  it needs a Pool URL reachable by GitHub-hosted runners.
- Run `npm run prod:check` against the local Pool with `TUXPOOL_POOL_URL` and
  `TUXPOOL_POOL_TOKEN` from the infra `.env` (see `README.md` under "Checks
  and deploy"). It asserts the live snapshot schema 10 and exits non-zero on a
  failed check.
- Rollback or recovery: use the infra runbooks (`backup-restore.md`,
  `cutover.md`) and `deploy/gateway-relay/runbook.md` for the relay host. Do
  not improvise a different order.

## Rendering the app for screenshots

- Build the Cockpit and run the self-hosted Node server with temporary SQLite
  state, as in `README.md` under "Pool server":

  ```bash
  npm run web:build
  TUXPOOL_DATA_DIR=tmp/render-data TUXPOOL_BIND_PORT=8787 \
  POOL_TOKEN=dev-token LEASE_SECRET=dev-lease-secret \
  TICKET_SECRET=dev-ticket-secret CONSUMER_TOKEN=dev-consumer-token \
  npm run server
  ```

- `npm run web:dev` alone cannot render the cockpit. The server block in
  `web/vite.config.ts` sets only `fs.allow`; it has no `/v1` proxy and no
  socket proxy, so the Vite dev server serves the UI without the live API.
- For an automated screenshot, use `npm run e2e:browser` (see `README.md`
  under "Cockpit browser scenario"): it builds the web app, starts a
  throwaway Node server with a temporary SQLite data folder, seeds data, and
  drives the UI.

## Running gates without flooding context

- Redirect gate output to a log file, then extract only the summary:

  ```bash
  mkdir -p tmp
  npm test > tmp/gate.log 2>&1
  echo "exit:$?"
  grep -E "pass|fail|error" tmp/gate.log
  ```

- Never pipe a gate through `tail` or `head`: the pipeline exits with the
  pager's status and hides a failure.
- Use `npm run gate:all` for the full gate set, run sequentially. Never run
  gates concurrently in the same checkout; `gate:all` takes a cross-worktree
  lock.
- When many agents run in parallel, full `npm test` runs contend. Stagger
  gates where possible, expect timeout flakes, and rerun before treating a
  timeout as a code failure.

## Local checks and live Pool access

- Local gates (`npm test`, `verify:server`, `verify:restart`, `e2e:browser`
  local mode) use free loopback ports and temporary SQLite data folders, so
  they do not touch the local stack on `127.0.0.1:8787` or its data folder.
  `npm run verify:local-runner` also builds and removes its own temporary
  production and probe overlay Runner images and containers. It is not part of
  `gate:all` because it needs Docker and a build; run it explicitly on a Docker
  host.
- `prod:check`, `pool:snapshot`, `pool:command`, production `e2e:browser` mode
  and real Slot commands read or mutate live Pool state. There is no hosted
  request or logging quota on the self-hosted stack, but avoid unnecessary
  mutations and never print tokens, cookies or relay keys.

## Scenario standards

- Select controls by scoped `data-testid`: scope to the panel or row first,
  then pick the control inside it.
- Single-toggle proofs only: click once, then assert the resulting state.
  Never use click-until-it-works loops; they hide the bug they claim to fix.
- Known Astryx 0.7.17 platform gaps:
  - Selector clear has no `testid` prop.
  - Disabled checkboxes use `aria-disabled`, not the native disabled state.
  - Closed popovers stay mounted but hidden, so presence in the DOM is not
    proof of visibility; assert visibility or open state instead.

## Final cleanup checklist

- Run `npm run worktree:clean` to remove merged worktrees under `.worktrees/`, delete their
  branches and prune `.worktrees/.ports.json`. Unmerged worktrees are skipped; force-remove
  one only after its branch was transcribed or is no longer wanted.
- Run `git status` and audit the output: only known ignored or untracked artifacts should
  remain, and no worktree branch should linger after landing.
- Verify remotes and canonical repository references with `git remote -v` and
  `npm run check:repo-refs`; operational files and `package.json` `repository` should name
  `cipherlogs/tuxpool`.
- After cutovers, verify the runtime env files and defaults are updated to the new host,
  owner, repository, Pool URL and tokens, so no stale values remain in the infra `.env`,
  `GITHUB_REPO` defaults, systemd unit or Compose environment.

## Probe workflows

- The `probe:*` scripts in `package.json` and `.github/workflows/probe.yml`
  are informational diagnostics that exit 0 by design. They are not gates:
  a green probe proves nothing on its own. Read the JSON or log lines they
  print, and use a real gate for the claim that matters.
