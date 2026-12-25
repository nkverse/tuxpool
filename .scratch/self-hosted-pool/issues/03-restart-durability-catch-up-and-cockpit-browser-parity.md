# 03: Restart durability, catch-up reconciliation and Cockpit browser parity

**What to build:** A server process restart against the same SQLite file preserves configured Slots, Slot intent, exits, commands, Leases and Settings in the Snapshot and re-arms the timer. A clean restart with an expired Lease or a stored alarm time in the past runs catch-up reconciliation immediately. The existing browser Cockpit scenario runs in local mode against the Node server on a temporary SQLite data folder instead of `wrangler dev`, with its existing login, Slots and Exits tables, Slot stop and start flow, Proxy health section, permanent Slot removal and add-back assertions intact.

**Blocked by:** 02

**Status:** resolved

## Acceptance criteria

- [x] A restart-persistence check starts the server on a temporary SQLite file, mutates config and Slot intent, registers test exits, stops the process, starts a new process on the same file and asserts the Snapshot, config, intent, exits and re-armed alarm survive.
- [x] A clean restart against a stored expired Lease or past alarm runs catch-up reconciliation immediately and the Snapshot shows the caught-up state.
- [x] `npm run e2e:browser` starts the Node server on a temporary SQLite file and keeps the existing browser assertions: login through `login-submit`, `slot-row-${SLOT}` and `exit-row-*` rows, `stop-${SLOT}` then `confirm-stop` with `command-status-${SLOT}` delivered then acked and desired stopped, `start-${SLOT}` then `confirm-start` showing workflow dispatched, `config-proxy-health` and `config-proxy-health-summary`, permanent removal through `config-remove-slot-9` and `confirm-remove-slot`, and add-back through `config-add-slot`.
- [x] The Astryx doctor passes on the built web output.
- [x] `npm test`, `npm run lint` and `npm run check:issues` pass.

## Comments

- 2026-12-25: Resolved on branch `self-hosted-pool/03-restart-cockpit` at commit `f5e44f10cb2efd8dc38ef6caab2719165c6f4c78`.
- Restart check: `npm run verify:restart` starts the Node server process on a temporary SQLite file, mutates config and Slot intent, registers test exits, stops the process, restarts on the same file and asserts the Snapshot, config, intent, exits, command log and re-armed alarm survive. Its second process pair stores an expired Lease and a delivered command, stops until the stored alarm is past, restarts and asserts the immediate boot catch-up Snapshot has no Lease and a stale failed command.
- Cockpit local mode: `scripts/cockpit-scenario.mts` now starts the Node server process with `TUXPOOL_SLOT_LAUNCHER=github` and a temporary SQLite data folder in place of `wrangler dev`, keeps production `TUXPOOL_URL` mode, and cleans up the process and SQLite files. `src/node/config.ts` passes `TUXPOOL_SLOT_LAUNCHER` into the Pool core env.
- `npm run verify:restart`: pass (restart persistence and boot catch-up).
- `npm run verify:server`: pass (127 checks).
- `npm run e2e:browser`: pass in local mode against the Node server on temporary SQLite, preserving login, Slot and Exit rows, stop delivered/acked/desired stopped, start workflow dispatched, Proxy health, permanent removal and add-back assertions.
- `npm test`: pass (1388 tests, 0 fail).
- `npm run lint`: pass (preflight Node v22.23.2, typecheck, worker typecheck, web typecheck, test typecheck, knip, canonical check).
- `npm run check:issues`: pass (`self-hosted-pool: 11 tickets`).
- `npm run verify:worker`: pass (existing worker path still passes).
- Astryx doctor on built web output: pass (26 pass, 0 fail).
