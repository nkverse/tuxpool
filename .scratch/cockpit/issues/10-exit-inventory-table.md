# 10: Exit inventory table and filters

**What to build:** A dense exit table that lets the operator audit what the pool holds, by slot and by country.

**Blocked by:** 08 (Live snapshot feed).

**Status:** ready-for-agent

- [ ] Each row shows the exit address, city, country, owning slot, first-seen age, and whether it is leasable.
- [ ] A slot filter and a country filter each narrow the table, and they combine.
- [ ] Leasable and held exits are distinguishable without colour alone.
- [ ] Empty states distinguish `no exits yet` from `no exits match these filters`.
- [ ] The table is labelled, keyboard reachable, and scrolls horizontally on narrow screens.
- [ ] The Astryx doctor reports no warnings.
- [ ] All GitHub checks are green on the pushed branch.
