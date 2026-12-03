# 09: Slot inventory table

**What to build:** A dense, labelled slot table that shows what each slot is doing, what the operator asked for, and what it is spending.

**Blocked by:** 02 (Durable desired intent), 05 (Pool config), 08 (Live snapshot feed).

Status: resolved

- [ ] Each row shows slot, phase, desired, bucket, country, changes spent, allowance (or `unmetered`), age, and a link to the matching GitHub run.
- [ ] A slot that exists only as intent shows stopped/offline, `connected: false`, and zero counts rather than stale numbers.
- [ ] A slot with desired `running` and no connected runner shows `waiting for supervisor`.
- [ ] The run link opens the correct GitHub run.
- [ ] The empty state says there are no slots and points to the config editor.
- [ ] The table is labelled, keyboard reachable, and scrolls horizontally on narrow screens.
- [ ] The Astryx doctor reports no warnings.
- [ ] All GitHub checks are green on the pushed branch.

## Comments

### 2026-12-03 — review fix: the default inventory renders

The slot table now derives rows from `snapshot.config.slots ∪ snapshot.slots`.
A slot that only exists in config is desired `running`, offline, not connected,
with zero counts and allowance `—`, so it reads "waiting for supervisor" with a
"Start now" action. The empty state is therefore only for a config with no slots
and no runtime slots, not for a fresh/default pool. Read the empty-state checkbox
above with that expectation.

### Cockpit v1 closure — 2026-12-03

Resolved. Branch `ticket/09-slot-inventory-table` @ `d5905f04`; CI run https://github.com/pilotxstudioinc/tuxpool/actions/runs/47120880402 (green); integration merge `f2ae05f8` on `feat/cockpit-v1`.

Dense labelled slot table with slot, phase, desired, bucket, country, spent, allowance (`unmetered` when connected-unmetered), age and a GitHub run link; intent-only slots show stopped/offline with zeros; desired-running/disconnected reads `waiting for supervisor`; empty state points at Config; horizontal scroll and keyboard reachability. The review fix derives table rows from `config.slots` ∪ runtime slots, so a fresh configured pool shows the waiting inventory; the empty state now applies only when both are empty.

The code review (standards + spec) was run on the full integration branch; its findings were fixed in `1cd14c1b` (start falls back to config defaults, origin enforcement on all cookie mutations, prune persists/broadcasts slot removal, acks are runner-bound, phase changes on ack not delivery, connected is derived from live sockets, config slots appear in the UI, plus the low-risk dedupe and docs fixes). Full gate after the fixes: 293 tests, both typechecks, web build, Astryx doctor 0 warnings, and the browser scenario passing.
