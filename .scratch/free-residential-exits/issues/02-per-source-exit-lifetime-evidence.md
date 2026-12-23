# 02: Per-source Exit lifetime evidence in proxy memory, Snapshot, and Cockpit

**What to build:** Proxy health memory records born and died timestamps for each Exit source and keeps those records across Cycles. The Snapshot carries per-source live Exit counts, average observed lifetime from born to died, and the total observed lifetime sample count. The Cockpit summary shows a compact per-source row with live count and average observed lifetime, without adding a new Destination. Birth and death are observed when an Exit is registered or held and when it is retired, declared dead, or removed with its Slot.

**Blocked by:** 01 (Source-labeled Exits, namespaced P2P identity, and read-only Cockpit labels)

**Status:** ready-for-agent

- [ ] The Snapshot reports per-source live Exit counts, average observed lifetime, and lifetime sample count, with zero or empty values when a source has no samples.
- [ ] Born and died timestamps update as Exits are registered, survive a Cycle boundary in proxy health memory, and update the average and sample count when an Exit dies.
- [ ] The Cockpit summary displays a compact per-source row with live count and average observed lifetime for Tuxler and P2P residential Exits.
- [ ] Older Snapshots lacking per-source lifetime fields still load and render with empty or zero defaults.
- [ ] `npm test`, `npm run lint`, `npm run verify:worker`, `npm run e2e:browser`, and the Astryx doctor on built web output pass.
