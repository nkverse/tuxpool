# 11: Slot controls: start and stop

**What to build:** The operator can start a stopped slot with a prefilled start popover, and stop a running slot after a confirmation that names it. Each command reports delivery, then the runner's ack.

**Blocked by:** 02 (Durable desired intent), 05 (Pool config), 09 (Slot inventory table).

Status: resolved

- [ ] Start is enabled only when desired is stopped and no runner is connected. Stop is enabled only when desired is running. Every disabled action states its reason.
- [ ] The start popover collects country, roots, branch, hold minutes and max cycles, prefilled from config defaults, and submits them as one command.
- [ ] Starting an already connected slot is refused and shows the server's reason.
- [ ] Stop asks for confirmation that names the slot before it sends anything.
- [ ] A command shows `delivered`, then `acked` with the runner's result. The screen never invents an ack.
- [ ] Commands still send while the feed is reconnecting, with a note that results may lag.
- [ ] `Waiting for supervisor` slots offer start-now.
- [ ] Command results are announced to assistive technology, and every control is keyboard operable.
- [ ] All GitHub checks are green on the pushed branch.

## Comments

### Cockpit v1 closure — 2026-12-03

Resolved. Branch `ticket/11-slot-controls-start-stop` @ `79c36990`; CI run https://github.com/pilotxstudioinc/tuxpool/actions/runs/47123660156 (green); integration merge `9c676017` on `feat/cockpit-v1`.

Per-slot Start/Stop with explicit disabled reasons; Start popover prefilled from config defaults and submitted as one command; Stop confirmation names the slot; response shown as returned, then replaced by the authoritative `snapshot.commands` entry (never an invented ack); commands still send while the feed is down with a may-lag note; waiting slots offer Start now; results announced. Server start params are validated before intent/dispatch.

The code review (standards + spec) was run on the full integration branch; its findings were fixed in `1cd14c1b` (start falls back to config defaults, origin enforcement on all cookie mutations, prune persists/broadcasts slot removal, acks are runner-bound, phase changes on ack not delivery, connected is derived from live sockets, config slots appear in the UI, plus the low-risk dedupe and docs fixes). Full gate after the fixes: 293 tests, both typechecks, web build, Astryx doctor 0 warnings, and the browser scenario passing.
