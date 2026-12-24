# 03: Restart durability, catch-up reconciliation and Cockpit browser parity

**What to build:** A server process restart against the same SQLite file preserves configured Slots, Slot intent, exits, commands, Leases and Settings in the Snapshot and re-arms the timer. A clean restart with an expired Lease or a stored alarm time in the past runs catch-up reconciliation immediately. The existing browser Cockpit scenario runs in local mode against the Node server on a temporary SQLite data folder instead of `wrangler dev`, with its existing login, Slots and Exits tables, Slot stop and start flow, Proxy health section, permanent Slot removal and add-back assertions intact.

**Blocked by:** 02

**Status:** ready-for-agent

## Acceptance criteria

- [ ] A restart-persistence check starts the server on a temporary SQLite file, mutates config and Slot intent, registers test exits, stops the process, starts a new process on the same file and asserts the Snapshot, config, intent, exits and re-armed alarm survive.
- [ ] A clean restart against a stored expired Lease or past alarm runs catch-up reconciliation immediately and the Snapshot shows the caught-up state.
- [ ] `npm run e2e:browser` starts the Node server on a temporary SQLite file and keeps the existing browser assertions: login through `login-submit`, `slot-row-${SLOT}` and `exit-row-*` rows, `stop-${SLOT}` then `confirm-stop` with `command-status-${SLOT}` delivered then acked and desired stopped, `start-${SLOT}` then `confirm-start` showing workflow dispatched, `config-proxy-health` and `config-proxy-health-summary`, permanent removal through `config-remove-slot-9` and `confirm-remove-slot`, and add-back through `config-add-slot`.
- [ ] The Astryx doctor passes on the built web output.
- [ ] `npm test`, `npm run lint` and `npm run check:issues` pass.
