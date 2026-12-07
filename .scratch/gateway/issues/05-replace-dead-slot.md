# 05: The pool replaces a dead slot by itself

**What to build:** When a runner disconnects without a stop intent, the pool notices within
seconds and dispatches the replacement itself, from its own alarm. The ten-minute supervisor
cron stops being the thing that keeps the pool full.

**Blocked by:** None (can start immediately)

**Status:** ready-for-agent

- [ ] A runner that disconnects without a stop intent leaves its slot reported as lost, and a
      replacement run appears without any operator action and without the cron firing.
- [ ] A slot whose intent is stopped is never re-dispatched, even after it is lost.
- [ ] The replacement is dispatched within a fixed, named interval that a reader can find, and
      that interval is shorter than the old cron period.
- [ ] The scheduled supervisor no longer carries an autonomous schedule, and any remaining
      dispatch path says in one line why it still exists.

Checks: `npm test`; `npm run verify:worker`.
