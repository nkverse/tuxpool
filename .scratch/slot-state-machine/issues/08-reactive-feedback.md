# 08: Reactive feedback on every action

**What to build:** One request actor per operator action. The button shows progress and disables the moment it is clicked; the row changes only when the server accepts; a refusal keeps the dialog open with the server's reason and leaves the slot exactly as it was; a request that is never answered times out. The browser scenario proves all of it.

**Blocked by:** 07

**Status:** resolved

## Context

Six booleans, six error strings and two local command arrays across the cockpit all express one shape: `idle → submitting → accepted | rejected | timed-out`. The client may be optimistic about its own request, never about slot state. "Starting…" is the request actor, not a runtime state.

## Acceptance

- [x] The start trigger shows progress and is disabled before the response arrives.
- [x] The row changes only after the server accepts, never on click.
- [x] A refused command leaves the dialog open with the server's reason and does not move the row.
- [x] A refused command renders in the same banner or field treatment as the rest of the cockpit.
- [x] A request resolves from the snapshot when its command id appears; a request whose acknowledgement never comes times out instead of staying pending forever.
- [x] The local issued-command arrays and the six ad-hoc request flags are gone.
- [x] The request machine's React binding is used in the cockpit; the machine inspector is development-only and absent from the production bundle.
- [x] The browser scenario asserts progress before the response, the row changing only on acceptance and the refusal path, and finishes with no page or console error.

## Notes

This is the wave the operator feels. If the button still looks dead for a second, the wave is not done, whatever the tests say.

## Comments

Branch: `ticket/08-reactive-feedback` (based on `feat/slot-state-machine` at `61eca980`).
Commit: `2ba873ac338b62ccdb22a9528eeab3658451c7da`.

- `npm run lint` — pass (typecheck, test typecheck, knip).
- `npm test` — pass, 422 tests.
- `npm run web:build` — pass.
- `npm run web:typecheck` — pass.
- `npm run check:issues` — pass (`slot-state-machine: 8 tickets`).
- `npm --prefix web run astryx -- doctor --built dist` — pass (25 pass, 0 fail).
- Local edge check against workerd (`POOL_DEADLINE_SCALE:0.02`, `POOL_TOKEN:dev-token`, worktree-local persist, wrangler stopped) — pass, 61 checks.
- `npm run e2e:browser` — pass; new refusal, progress-before-response and unchanged-row assertions included, no page or console error.
- Production bundle grep: `createBrowserInspector` / `@statelyai/inspect` absent from `web/dist/assets/*.js` and `*.css` (the source map text still contains the dev source string; runtime assets are clean).

### Review fixes

Commit: `2e62b9d75de0d5e83cbfe3035941df5efec3ecd8`.

- Removed the last local command-tracking set from `SlotControls`; the per-slot status line and announcements now read `latestSlotCommand(commands, slot)` from the snapshot only, so a remounted inspector still shows the slot's latest command.
- Start, stop, drain and rotate now reject immediately when the HTTP record is already `failed`, using the server's exact result. The snapshot copy still resolves every non-failed record.

Re-run results:

- `npm run lint` — pass (typecheck, test typecheck, knip).
- `npm test` — pass, 422 tests.
- `npm run web:build` — pass.
- `npm run web:typecheck` — pass.
- `npm run check:issues` — pass (`slot-state-machine: 8 tickets`).
- `npm run e2e:browser` — pass, including refusal, progress-before-response and unchanged-row assertions, with no page or console error.
- Production bundle grep — `createBrowserInspector` / `@statelyai/inspect` absent from runtime JS/CSS assets.

