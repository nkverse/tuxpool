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

- Follow the deploy sequence in `README.md` under "Checks and deploy", and
  the header of `scripts/deploy.mts`. In order: preflight, web build, Astryx
  doctor on the built output, then the wrangler deploy with the immediate
  Durable Object update.
- Run `npm run prod:check` after deploy. It asserts the live snapshot
  schema, so an object still on old code fails the release gate.
- Rollback: follow the rollback note in `README.md`. Do not improvise a
  different order there.

## Rendering the app for screenshots

- Render the built app through `wrangler dev`, as in the `README.md` block
  under "Pool Durable Object":

  ```bash
  npx wrangler dev \
    --var POOL_TOKEN:dev-token \
    --var LEASE_SECRET:dev-lease-secret \
    --var TICKET_SECRET:dev-ticket-secret
  ```

- `npm run web:dev` alone cannot render the cockpit. The server block in
  `web/vite.config.ts` sets only `fs.allow`; it has no `/v1` proxy and no
  socket proxy, so the Vite dev server serves the UI without the live API.
- For an automated screenshot, use `npm run e2e:browser` (see `README.md`
  under "Cockpit browser scenario"): it builds the web app, starts a
  throwaway `wrangler dev`, seeds data, and drives the UI.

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

## Production quota

- Local workerd gates (`npm test`, `verify:worker`, `e2e:browser`) do not
  consume Cloudflare Durable Objects quota. `prod:check`, `pool:snapshot`,
  `pool:command`, production `e2e:browser` mode and deployed `slot.yml`
  workflows do. Avoid extra production calls during quota pressure.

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

## Probe workflows

- The `probe:*` scripts in `package.json` and `.github/workflows/probe.yml`
  are informational diagnostics that exit 0 by design. They are not gates:
  a green probe proves nothing on its own. Read the JSON or log lines they
  print, and use a real gate for the claim that matters.
