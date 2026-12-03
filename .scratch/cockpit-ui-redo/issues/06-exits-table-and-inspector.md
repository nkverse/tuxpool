# 06: Rebuild Exits with the template filter bar and exit inspector

**What to build:** The Exits destination uses the template's own filter bar for slot and
country instead of two hand-made selects, gains column visibility, density and sorting, and
opens an exit inspector from a row. Rotate lives in the inspector with its one-change cost
and its refusal reason when allowance is spent.

**Blocked by:** 03.

**Status:** ready-for-agent

- [ ] Exits can be filtered by slot and by country through the template's filter bar.
- [ ] Column visibility, density and sorting come from the template, not hand-made controls.
- [ ] Activating an exit row opens the inspector with address, slot, city, country, age and
      leasable state.
- [ ] Rotate is in the inspector, states that it spends one change, and is refused with a
      reason when the allowance is gone.
- [ ] The exit table still renders from live data, including the seeded exit the browser
      scenario asserts on, and its rows keep their identifiers.

