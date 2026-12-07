# 05: The pool replaces a dead slot by itself

**What to build:** When a runner disconnects without a stop intent, the pool notices within
seconds and dispatches the replacement itself, from its own alarm. The ten-minute supervisor
cron stops being the thing that keeps the pool full.

**Blocked by:** None (can start immediately)

**Status:** resolved

- [x] A runner that disconnects without a stop intent leaves its slot reported as lost, and a
      replacement run appears without any operator action and without the cron firing.
- [x] A slot whose intent is stopped is never re-dispatched, even after it is lost.
- [x] The replacement is dispatched within a fixed, named interval that a reader can find, and
      that interval is shorter than the old cron period.
- [x] The scheduled supervisor no longer carries an autonomous schedule, and any remaining
      dispatch path says in one line why it still exists.

Checks: `npm test`; `npm run verify:worker`.

## Comments

Branch `ticket/05-replace-dead-slot`, commit `2e7774bc`.

The alarm now calls the supervisor's pure planner with the pool's own facts (config, per-slot
intent, a live socket or an outstanding dispatch window) and dispatches through the existing
start path, attributed to `issuedBy: "alarm"`. The interval is `RECONCILE_MS = 30_000` in
`src/edge/pool-object.ts`, down from the old 10-minute cron. A slot whose dispatch window just
closed is reported `lost` for one tick before its retry, so the loss is never silently reverted.
The alarm skips reconcile when no dispatch transport is configured.

Evidence:

- `npm test` — 612 passed.
- `npm run verify:worker` — 68 checks passed.
- `npm run lint` — passed.
- New alarm tests drive `pool.alarm()` with a stubbed `fetch`, so replacements are proven without
  GitHub or a network; no cron or workflow script is involved.
- `.github/workflows/supervisor.yml` has no `schedule:`; its `workflow_dispatch` is labelled the
  manual refill path after a dispatch outage.
