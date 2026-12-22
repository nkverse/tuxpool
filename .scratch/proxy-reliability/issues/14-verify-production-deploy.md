# 14: Verify the deployed Worker and cockpit with the production check

**What to build:** The Worker and cockpit are deployed with all prior tickets complete and verified with the production check. Production state shows the credential-free proxies config and health summary in the Snapshot, the cockpit shows the clarified Allowance label and Proxy health section, and it no longer shows a Commands Destination or Recent commands. Slot removal works in production: a removed Slot leaves the Snapshot, its Runner and workflow run are stopped or cancelled, and the result is recorded.

**Blocked by:** 01, 02, 03, 04, 05, 06, 07, 08, 09, 10, 11, 12, 13

**Status:** ready-for-agent

- [ ] The Worker and cockpit are deployed with the merged changes from tickets 01 through 13.
- [ ] `npm run prod:check` passes against the deployed environment.
- [ ] The production Snapshot exposes the proxies config with defaults and a credential-free proxy health summary, with no proxy credentials or full proxy URLs.
- [ ] The production cockpit shows the clarified Allowance label and tooltip, the Proxy health settings and summary, and no Commands Destination or Recent commands.
- [ ] Removing a Slot in production removes it from the Snapshot, stops an attached Runner, cancels its workflow run, and leaves the removed Slot absent after reconcile.
- [ ] The deployment and `npm run prod:check` results are recorded in this ticket's Comments with the branch, commit, and checks that passed.

