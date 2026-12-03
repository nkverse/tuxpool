# 10: Exit inventory table and filters

**What to build:** A dense exit table that lets the operator audit what the pool holds, by slot and by country.

**Blocked by:** 08 (Live snapshot feed).

Status: resolved

- [ ] Each row shows the exit address, city, country, owning slot, first-seen age, and whether it is leasable.
- [ ] A slot filter and a country filter each narrow the table, and they combine.
- [ ] Leasable and held exits are distinguishable without colour alone.
- [ ] Empty states distinguish `no exits yet` from `no exits match these filters`.
- [ ] The table is labelled, keyboard reachable, and scrolls horizontally on narrow screens.
- [ ] The Astryx doctor reports no warnings.
- [ ] All GitHub checks are green on the pushed branch.

## Comments

### Cockpit v1 closure — 2026-12-03

Resolved. Branch `ticket/10-exit-inventory-table` @ `532cb79c`; CI run https://github.com/pilotxstudioinc/tuxpool/actions/runs/47121700631 (green); integration merge `03c84995` on `feat/cockpit-v1`.

Dense labelled exit table (address, city, country, slot, first-seen age, leasable/held as text); slot and country filters each narrow and combine; distinct `No exits yet` and `No exits match these filters` empty states; horizontal scroll and keyboard reachability. Browser evidence covers both filters and both empty states at 480 px.

The code review (standards + spec) was run on the full integration branch; its findings were fixed in `1cd14c1b` (start falls back to config defaults, origin enforcement on all cookie mutations, prune persists/broadcasts slot removal, acks are runner-bound, phase changes on ack not delivery, connected is derived from live sockets, config slots appear in the UI, plus the low-risk dedupe and docs fixes). Full gate after the fixes: 293 tests, both typechecks, web build, Astryx doctor 0 warnings, and the browser scenario passing.
