# 03: Host the cockpit in the sidebar shell

**What to build:** Signed-in operators land in the shipped left-sidebar shell. Slots, Exits,
Commands and Config are four sidebar destinations with working selection; Slots carries the
slot count; the account footer holds the feed status, the last snapshot time and Log out.
The top bar, the tab strip and the four transparent section wrappers are gone. Destinations
still show their current content until later tickets rebuild them.

**Blocked by:** 02.

**Status:** ready-for-agent

- [ ] The signed-in cockpit renders the sidebar shell template's frame, spacing and padding,
      with no hand-composed navigation.
- [ ] All four destinations are reachable in one click, and the current destination is
      visibly selected.
- [ ] The Slots destination shows the slot count in its own sidebar item.
- [ ] The sidebar footer shows the live feed status, the last snapshot time and Log out; the
      standby "Signed in" label is gone.
- [ ] Below the template's breakpoint the rail folds into a drawer that still reaches every
      destination.
- [ ] Session expiry, reconnection status and logout still behave exactly as before.
- [ ] The browser scenario navigates by destination instead of by tab and passes.
- [ ] The Astryx doctor reports no warnings on the built output.

