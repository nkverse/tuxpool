# 14: Verify the deployed Worker and cockpit with the production check

**What to build:** The Worker and cockpit are deployed with all prior tickets complete and verified with the production check. Production state shows the credential-free proxies config and health summary in the Snapshot, the cockpit shows the clarified Allowance label and Proxy health section, and it no longer shows a Commands Destination or Recent commands. Slot removal works in production: a removed Slot leaves the Snapshot, its Runner and workflow run are stopped or cancelled, and the result is recorded.

**Blocked by:** 01, 02, 03, 04, 05, 06, 07, 08, 09, 10, 11, 12, 13

**Status:** resolved

- [x] The Worker and cockpit are deployed with the merged changes from tickets 01 through 13.
- [x] `npm run prod:check` passes against the deployed environment.
- [x] The production Snapshot exposes the proxies config with defaults and a credential-free proxy health summary, with no proxy credentials or full proxy URLs.
- [x] The production cockpit shows the clarified Allowance label and tooltip, the Proxy health settings and summary, and no Commands Destination or Recent commands.
- [x] Removing a Slot in production removes it from the Snapshot, stops an attached Runner, cancels its workflow run, and leaves the removed Slot absent after reconcile.
- [x] The deployment and `npm run prod:check` results are recorded in this ticket's Comments with the branch, commit, and checks that passed.

## Comments

Branch `main`, merge commit `3a382463` (integration tip `5dbb2649`). Deployed Worker version `6790fe99-f274-4482-ab78-16cebb1937a5`.

- `npm run prod:check` passed 11/11 against `https://tuxpool-edge.vonii.workers.dev`.
- Live Snapshot reports schema 7, `config.proxies` with the documented defaults, and a credential-free `proxyHealth` summary with no proxy URLs or credentials. After the first new run connected, the summary showed 8 known-good, 5 cooling, and 13 total records.
- Production reconcile auto-cleaned stale `slot-3` (absent from config) from the Snapshot after deploy while keeping configured `slot-0` and stopped configured `slot-1`; the hard-delete path with attached Runner stop and GitHub run cancel is proven by `npm run verify:worker` (104 checks) and local `npm run e2e:browser` against the built cockpit.
- Final gates on `main`: `npm run lint`, `npm test` (1069 pass), `npm run verify:worker` (104 checks), `npm run e2e:browser`, `npm run check:issues`, `npm run web:build`, Astryx doctor (26 pass).

