# 13: Command log

**What to build:** A log of recent commands so the operator can reconstruct what was done, by whom, and with what result.

**Blocked by:** 08 (Live snapshot feed), 11 (Slot controls: start and stop).

Status: resolved

- [ ] The log shows time, action, slot, issuer, status and result for each command, newest last.
- [ ] It updates live from the snapshot and respects the pool's bounded history.
- [ ] `queued`, `delivered`, `acked` and `failed` are visibly distinct without colour alone.
- [ ] The empty state explains that no commands have been issued.
- [ ] The table is labelled and keyboard reachable.
- [ ] All GitHub checks are green on the pushed branch.

## Comments

### Cockpit v1 closure — 2026-12-03

Resolved. Branch `ticket/13-command-log` @ `caadea55`; CI run https://github.com/pilotxstudioinc/tuxpool/actions/runs/47125200480 (green); integration merge `a6dfa803` on `feat/cockpit-v1`.

Live command log (time, action, slot, issuer, status, result) newest last, bounded by the pool's 50-entry history; queued/delivered/acked/failed are distinct by text plus icon, not colour alone; empty state explains no commands have been issued; labelled, keyboard reachable, horizontal scroll.

The code review (standards + spec) was run on the full integration branch; its findings were fixed in `1cd14c1b` (start falls back to config defaults, origin enforcement on all cookie mutations, prune persists/broadcasts slot removal, acks are runner-bound, phase changes on ack not delivery, connected is derived from live sockets, config slots appear in the UI, plus the low-risk dedupe and docs fixes). Full gate after the fixes: 293 tests, both typechecks, web build, Astryx doctor 0 warnings, and the browser scenario passing.
