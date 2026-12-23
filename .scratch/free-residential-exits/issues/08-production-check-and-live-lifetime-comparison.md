# 08: Production deploy check and live per-source lifetime comparison

**What to build:** The Worker and Cockpit are deployed with all prior tickets and verified with the production check. Live runs record the observed per-source live Exit counts, average observed lifetimes, and lifetime sample counts in the project measurements document, confirming or correcting the hypothesis that P2P residential Exits outlive Tuxler Exits. Production shows source-labeled Exits in the Snapshot and Cockpit, credential-free candidate responses, and P2P Exits counted as leasable supply.

**Blocked by:** 01 (Source-labeled Exits, namespaced P2P identity, and read-only Cockpit labels), 02 (Per-source Exit lifetime evidence in proxy memory, Snapshot, and Cockpit), 03 (Pool candidate endpoint and two-way egress versus lease exclusion), 04 (Runner exit-fill from Pool memory to leasable P2P Exits on the Slot Gateway), 05 (Feed fallback discovery for exit-fill), 06 (Liveness death and refill for P2P Exits), 07 (P2P Exits count as leasable supply without touching Tuxler accounting)

**Status:** ready-for-human

- [ ] The Worker and Cockpit are deployed with all prior tickets and `npm run prod:check` passes against the deployed environment.
- [ ] The production Snapshot and Cockpit show source labels and per-source live counts and average lifetimes with sample counts, with no credentials exposed.
- [ ] Live runs record the observed per-source lifetime comparison in the project measurements document, with the hypothesis confirmed or corrected by the data.
- [ ] The deployment and measurement results are recorded in this ticket's Comments with the branch, commit, and checks that passed.
