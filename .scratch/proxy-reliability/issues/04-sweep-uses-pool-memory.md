# 04: Sweep prioritizes Pool proxy memory and reports verdicts

**What to build:** Before probing feed candidates, the sweep asks the Pool through an authenticated candidate endpoint for prioritized proxy records, including server-side credentials for the sweep to use. Known-good records not in cooldown and not excluded as a running Slot's previous Bucket egress IP come first, followed by ranked feed candidates not in cooldown. Candidates are deduplicated by the credential-free proxy key `protocol:host:port`, so a known-good Pool record replaces its feed duplicate. The sweep reports each probed candidate's verdict to the Pool through an authenticated verdict endpoint best-effort, and a failed report never fails the sweep. Credentials stay server-side and out of logs, labels, and output.

**Blocked by:** 01, 02, 03

**Status:** ready-for-agent

- [ ] The authenticated Pool candidate endpoint returns prioritized proxy records with credentials for the sweep, and an unauthenticated request is refused.
- [ ] A known-good proxy not in cooldown is ordered before an unknown feed candidate, and a known-good key replaces its duplicate from the feed list.
- [ ] A candidate in cooldown is skipped, and a known-good candidate that is a running Slot's previous Bucket egress IP is excluded as before.
- [ ] Each probed candidate's verdict is reported to the Pool verdict endpoint, and an unavailable or failing verdict endpoint does not fail the sweep.
- [ ] Sweep output, logs, labels, and reported verdicts never contain proxy credentials or full proxy URLs.
- [ ] `npm test`, `npm run verify:worker`, and `npm run lint` pass, covering known-good ordering, cooldown skipping, feed deduplication, credential safety, and best-effort reporting through injected feeds, probes, and Pool client.

