# 12: Slot controls: drain and rotate

**What to build:** The operator can drain a slot and rotate one bad exit. The cost, the refusal reasons and the result are visible.

**Blocked by:** 10 (Exit inventory table and filters), 11 (Slot controls: start and stop).

Status: resolved

- [ ] Drain is enabled only when a runner is connected and the slot is not already draining. Otherwise the reason is shown.
- [ ] Drain reports `delivered`, then `acked` with the runner's result.
- [ ] Rotate is offered per exit and warns that it spends one change.
- [ ] Rotate is enabled only when the slot is connected, the exit is leasable, and allowance is not zero. Otherwise the reason is shown.
- [ ] A rotate refused for zero allowance shows the runner's reason and spends nothing.
- [ ] After a successful rotate, the old address is gone from the next snapshot and the replacement is visible.
- [ ] Every control is keyboard operable, and its result is announced.
- [ ] All GitHub checks are green on the pushed branch.

## Comments

### Cockpit v1 closure — 2026-12-03

Resolved. Branch `ticket/12-slot-controls-drain-rotate` @ `26f7b7a4`; CI run https://github.com/pilotxstudioinc/tuxpool/actions/runs/47125939620 (green); integration merge `06397231` on `feat/cockpit-v1`.

Drain enabled only when connected and not already draining; Rotate per exit warns it spends one change, enabled only when connected/leasable/allowance-not-zero with reasons otherwise; delivered → acked is runner-authoritative; a zero-allowance rotate is refused with the runner's reason (and a server guard for the stale-snapshot race); after ack the old address is gone and the replacement is visible. Browser evidence covers all paths.

The code review (standards + spec) was run on the full integration branch; its findings were fixed in `1cd14c1b` (start falls back to config defaults, origin enforcement on all cookie mutations, prune persists/broadcasts slot removal, acks are runner-bound, phase changes on ack not delivery, connected is derived from live sockets, config slots appear in the UI, plus the low-risk dedupe and docs fixes). Full gate after the fixes: 293 tests, both typechecks, web build, Astryx doctor 0 warnings, and the browser scenario passing.
