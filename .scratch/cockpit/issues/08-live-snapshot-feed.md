# 08: Live snapshot feed, connection state and pool totals

**What to build:** The cockpit keeps one live snapshot, shows whether the feed is current, heals after a reconnect, and presents the pool totals at the top of the screen.

**Blocked by:** 07 (Cockpit login and session lifecycle).

Status: resolved

- [ ] The screen trades its cookie for a ticket, opens the same-origin socket, and replaces its snapshot on every message.
- [ ] Connecting, live, reconnecting and offline are visible, with the time of the last snapshot.
- [ ] The last snapshot stays on screen and is marked stale while the feed is down.
- [ ] The feed reconnects after a worker restart or deploy without a manual refresh.
- [ ] Totals show exits, unique IPs, leasable, connected slots, changes spent, allowance left, and duplicates removed. Allowance left reads `unmetered` when no connected slot is metered.
- [ ] No polling is used for pool reads.
- [ ] All GitHub checks are green on the pushed branch.

## Comments

### Cockpit v1 closure — 2026-12-03

Resolved. Branch `ticket/08-live-snapshot-feed` @ `3c5012e1`; CI run https://github.com/pilotxstudioinc/tuxpool/actions/runs/47118480052 (green); integration merge `dba71581` on `feat/cockpit-v1`.

One snapshot in React state replaced on every `hello`/`snapshot`; explicit connecting/live/reconnecting/offline plus last-snapshot time; stale Banner keeps the last data during an outage; automatic reconnect after a worker restart with no refresh; totals for exits, unique IPs, leasable, connected slots, changes spent, allowance left (literal `unmetered`) and duplicates. No polling. Browser evidence covers live → stale → reconnect and unmetered.

The code review (standards + spec) was run on the full integration branch; its findings were fixed in `1cd14c1b` (start falls back to config defaults, origin enforcement on all cookie mutations, prune persists/broadcasts slot removal, acks are runner-bound, phase changes on ack not delivery, connected is derived from live sockets, config slots appear in the UI, plus the low-risk dedupe and docs fixes). Full gate after the fixes: 293 tests, both typechecks, web build, Astryx doctor 0 warnings, and the browser scenario passing.
