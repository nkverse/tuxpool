# 15: Cockpit browser scenario

**What to build:** One scripted browser scenario proves the cockpit works through the real HTTP and WebSocket surface, and gives the operator a command to repeat against production.

**Blocked by:** 04 (Serve the cockpit from the worker origin), 09 (Slot inventory table), 10 (Exit inventory table), 11 (Slot controls: start and stop).

Status: resolved

- [ ] One documented command runs the scenario against a local worker.
- [ ] The scenario logs in, sees the slot and exit tables render live data, stops a slot, sees `delivered` then `acked`, confirms the slot's desired state is stopped, starts a slot, and sees a dispatched result.
- [ ] The scenario fails on a page error, a console error, a missing ack, or a missing table row.
- [ ] The same scenario can be pointed at production with the real URL and token. The operator runs that leg after a deploy, and the evidence is recorded.
- [ ] The Astryx doctor reports no warnings.
- [ ] All GitHub checks are green on the pushed branch. No deploy happens while a check is red.

## Comments

### 2026-12-03 — local scenario implemented

Command: `npm run e2e:browser` (`node --import tsx scripts/cockpit-scenario.mts`).
Local mode builds `web`, starts `wrangler dev` on free worker/inspector ports with
a fresh `--persist-to` under `/home`, starts a local GitHub dispatch stub
(`GITHUB_API_BASE`), seeds one holding slot and one exit, then drives the real
cockpit through `agent-browser`.

Transcript (second of two consecutive clean runs after merging
`origin/feat/cockpit-v1`):

```text
building the cockpit…
  ok  seed pool and runner (0.1s)
  ok  log in (0.2s)
  ok  slot and exit tables render live data (0.1s)
  ok  stop delivered then acked, desired stopped (1.7s)
  ok  start dispatched, desired running (0.2s)
cockpit scenario passed (local, 11.3s)
  base        http://127.0.0.1:37071
  delivered   delivered
  acked       acked: stopped by scenario
  dispatched  delivered: workflow dispatched
  desired     running
  screenshot  /tmp/opencode/cockpit-run/t15-scenario.png
```

The screenshot shows the acked state: slot `slot-0`, desired `stopped`,
per-slot command status `acked: stopped by scenario`, and live totals/rows.
The failing conditions are all fatal: missing login, missing slot/exit row,
missing `delivered`, missing `acked`, missing `workflow dispatched`, a desired
state that does not flip, a page error, or a console error.

Cleanup proof: after each run `pgrep -af "wt/15"` is empty,
`/home/cipherlogs/.cache/tuxpool-scenario-*` does not exist, and
`agent-browser session list` reports no active sessions. The script also tries
to re-bind both worker ports after teardown and exits non-zero if either is
still held.

Production leg — operator-run after the ticket 16 deploy (not run here):

```bash
TUXPOOL_URL=https://<pool-host> \
TUXPOOL_POOL_TOKEN=... \
TUXPOOL_SCENARIO_SLOT=slot-0 \
npm run e2e:browser
```

Production mode starts no worker, seeds nothing and stubs nothing; it mutates
the chosen slot (stop, then start) and asserts the real runner's ack. The
production token is never printed (the login value is written to the page over
stdin). Local mode uses a throwaway UUID and passes it to `wrangler dev` as a
`--var` argument, so it is visible in that child's argv; it is not a real
credential.

Gate: `npm test` (261 pass), `npm run typecheck`, `npm run web:typecheck`,
`npm run web:build`, and `astryx doctor --built dist` (pass 26, warn 0, fail 0)
all pass. First CI on `a4b8c950`, run
[47126013126](https://github.com/pilotxstudioinc/tuxpool/actions/runs/47126013126),
green.

Note: an early draft closed the agent-browser session before opening it; that
intermittently left a blank page. The scenario now relies on the unique
per-run session name instead of a pre-open `close`. Seven consecutive local
runs passed after that change.

### 2026-12-03 — reconciled with ticket 12 (`06397231`)

Merged `origin/feat/cockpit-v1` @ `06397231` (ticket 12, drain/rotate). The
only overlap was `web/src/SlotTable.tsx`: the result keeps ticket 12's
`drainAction` / phase wiring and this ticket's
`data-testid="desired-<slot>"`; every other file is unchanged. The scenario
now runs against the full UI (drain/rotate, command log, config editor).

Two clean runs on the merged UI:

```text
attempt 1 — exit 0, 10.9s
  ok  seed pool and runner (0.0s)
  ok  log in (0.2s)
  ok  slot and exit tables render live data (0.1s)
  ok  stop delivered then acked, desired stopped (1.7s)
  ok  start dispatched, desired running (0.1s)
  base http://127.0.0.1:37547
  acked acked: stopped by scenario · dispatched delivered: workflow dispatched

attempt 2 — exit 0, 11.1s
  ok  seed pool and runner (0.1s)
  ok  log in (0.1s)
  ok  slot and exit tables render live data (0.1s)
  ok  stop delivered then acked, desired stopped (1.7s)
  ok  start dispatched, desired running (0.2s)
  base http://127.0.0.1:36341
  acked acked: stopped by scenario · dispatched delivered: workflow dispatched
```

The screenshot now also shows the Drain action shipped by ticket 12.

Cleanup proof after both runs: no `wt/15`/scenario processes, no
`/home/cipherlogs/.cache/tuxpool-scenario-*` dirs, `agent-browser session
list` reports no active sessions, and the script re-bound both worker ports
without error.

Gate on this head: `npm test` (261 pass), `npm run typecheck`,
`npm run web:typecheck`, `npm run web:build`, `astryx doctor --built dist`
(pass 26, warn 0, fail 0) all pass.

### Cockpit v1 closure — 2026-12-03

Resolved. Branch `ticket/15-cockpit-browser-scenario` @ `fcb5a882`; CI run https://github.com/pilotxstudioinc/tuxpool/actions/runs/47127060428 (green); integration merge `1acefad6` on `feat/cockpit-v1`.

`npm run e2e:browser` starts a throwaway worker + dispatch stub, seeds the pool and a runner, and drives the real cockpit: login, live slot/exit tables, stop delivered→acked with desired stopped, start→workflow dispatched with desired running; it fails on page/console errors, missing ack or missing rows, and cleans up every process/port/session. Two clean local runs recorded in this ticket's Comments. The production leg is operator-run in ticket 16 with the documented command.

The code review (standards + spec) was run on the full integration branch; its findings were fixed in `1cd14c1b` (start falls back to config defaults, origin enforcement on all cookie mutations, prune persists/broadcasts slot removal, acks are runner-bound, phase changes on ack not delivery, connected is derived from live sockets, config slots appear in the UI, plus the low-risk dedupe and docs fixes). Full gate after the fixes: 293 tests, both typechecks, web build, Astryx doctor 0 warnings, and the browser scenario passing.
