# 08: Production deploy check and live per-source lifetime comparison

**What to build:** The Worker and Cockpit are deployed with all prior tickets and verified with the production check. Live runs record the observed per-source live Exit counts, average observed lifetimes, and lifetime sample counts in the project measurements document, confirming or correcting the hypothesis that P2P residential Exits outlive Tuxler Exits. Production shows source-labeled Exits in the Snapshot and Cockpit, credential-free candidate responses, and P2P Exits counted as leasable supply.

**Blocked by:** 01 (Source-labeled Exits, namespaced P2P identity, and read-only Cockpit labels), 02 (Per-source Exit lifetime evidence in proxy memory, Snapshot, and Cockpit), 03 (Pool candidate endpoint and two-way egress versus lease exclusion), 04 (Runner exit-fill from Pool memory to leasable P2P Exits on the Slot Gateway), 05 (Feed fallback discovery for exit-fill), 06 (Liveness death and refill for P2P Exits), 07 (P2P Exits count as leasable supply without touching Tuxler accounting)

**Status:** resolved

- [x] The Worker and Cockpit are deployed with all prior tickets and `npm run prod:check` passes against the deployed environment.
- [x] The production Snapshot and Cockpit show source labels and per-source live counts and average lifetimes with sample counts, with no credentials exposed.
- [x] Live runs record the observed per-source lifetime comparison in the project measurements document, with the hypothesis confirmed or corrected by the data.
- [x] The deployment and measurement results are recorded in this ticket's Comments with the branch, commit, and checks that passed.

## Comments

- Branch: `free-residential-exits/08-live-measurement`; deployed code on `main` at commit `7465655fa53f3689fc5bb68999fba03013ed1b65`.
- Deploy: Worker `tuxpool-edge` version `5c9ab054-15ae-4a76-9522-4e1206a2f941` at `https://tuxpool-edge.vonii.workers.dev`; `npm run deploy` passed preflight, web build, Astryx doctor on `dist` and wrangler deploy.
- Checks passed: `npm run check:issues`, `npm run lint`, `npm test`, `npm run preflight`, `npm run deploy`, and `npm run prod:check` (17 checks, including schema 9, exit source labels, `proxyHealth.bySource` lifetime stats, credential-free Snapshot and candidate responses, and candidate auth refusals).
- Production verification: Snapshot at `2026-12-23T15:57:39.704Z` showed 60 Exits (48 `p2p-residential`, 12 `tuxler`), 49 leasable, `changesSpent=41`, `allowance=27`, and per-source lifetime stats (Tuxler live 1, average 185455 ms, 36 samples; P2P residential live 48, average 223008 ms, 15 samples). Cockpit read at about `15:57:17Z` showed both source rows with live counts, average lifetimes and sample counts, 60 exit rows with `tuxler` and `p2p-residentialproxyscrape` source tags, and no source filter.
- Live run: production `slot.yml` run `51371669113` on `main` at commit `7465655f`, started through the Pool `start` command after stopping the pre-deploy run; default exit-fill budget, Slot holding about `15:47:34Z` to `16:17:34Z`. P2P residential average observed lifetime 223008 ms is longer than Tuxler 185455 ms (about 38 seconds or 20 percent) in this sample, a preliminary confirmation with small samples (15 P2P against 36 Tuxler) on one Slot and one Cycle, not a rate measurement.
- Measurement record: `docs/measurements.md` section 21.
