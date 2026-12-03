# 14: Config editor

**What to build:** The operator can change the pool inventory and the start defaults from the cockpit, with validation, without spending a change.

**Blocked by:** 05 (Pool config), 09 (Slot inventory table), 11 (Slot controls: start and stop).

Status: resolved

- [ ] The editor shows the current slot list and defaults and saves a complete replacement.
- [ ] Adding a valid slot shows it as `waiting for supervisor`, spends no change, and offers start-now.
- [ ] Removing a slot asks for confirmation, drops it from config, stops a connected runner, and leaves it visibly stopped.
- [ ] An invalid name or out-of-range default shows the specific server message and saves nothing.
- [ ] Saved changes survive reload and a worker redeploy, and other open cockpits update live.
- [ ] Every field is labelled, keyboard operable, and validation messages are announced.
- [ ] The Astryx doctor reports no warnings.
- [ ] All GitHub checks are green on the pushed branch.

## Comments

### Cockpit v1 closure — 2026-12-03

Resolved. Branch `ticket/14-config-editor` @ `9b7fe6ba`; CI run https://github.com/pilotxstudioinc/tuxpool/actions/runs/47125834664 (green); integration merge `359587f2` on `feat/cockpit-v1`.

Config editor shows the current inventory and defaults and saves a complete replacement; adding a valid slot spends no change and appears as waiting-for-supervisor with Start now; removing a connected slot confirms by name, stops the runner, and leaves it visibly stopped; invalid names/defaults show the exact server message and save nothing; saved config survives reload and a worker restart, and a second open cockpit updates live via the snapshot broadcast.

The code review (standards + spec) was run on the full integration branch; its findings were fixed in `1cd14c1b` (start falls back to config defaults, origin enforcement on all cookie mutations, prune persists/broadcasts slot removal, acks are runner-bound, phase changes on ack not delivery, connected is derived from live sockets, config slots appear in the UI, plus the low-risk dedupe and docs fixes). Full gate after the fixes: 293 tests, both typechecks, web build, Astryx doctor 0 warnings, and the browser scenario passing.
