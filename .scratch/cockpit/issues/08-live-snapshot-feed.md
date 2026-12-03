# 08: Live snapshot feed, connection state and pool totals

**What to build:** The cockpit keeps one live snapshot, shows whether the feed is current, heals after a reconnect, and presents the pool totals at the top of the screen.

**Blocked by:** 07 (Cockpit login and session lifecycle).

**Status:** ready-for-agent

- [ ] The screen trades its cookie for a ticket, opens the same-origin socket, and replaces its snapshot on every message.
- [ ] Connecting, live, reconnecting and offline are visible, with the time of the last snapshot.
- [ ] The last snapshot stays on screen and is marked stale while the feed is down.
- [ ] The feed reconnects after a worker restart or deploy without a manual refresh.
- [ ] Totals show exits, unique IPs, leasable, connected slots, changes spent, allowance left, and duplicates removed. Allowance left reads `unmetered` when no connected slot is metered.
- [ ] No polling is used for pool reads.
- [ ] All GitHub checks are green on the pushed branch.
