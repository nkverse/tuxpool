# 04: Sweep prioritizes Pool proxy memory and reports verdicts

**What to build:** Before probing feed candidates, the sweep asks the Pool through an authenticated candidate endpoint for prioritized proxy records, including server-side credentials for the sweep to use. Known-good records not in cooldown and not excluded as a running Slot's previous Bucket egress IP come first, followed by ranked feed candidates not in cooldown. Candidates are deduplicated by the credential-free proxy key `protocol:host:port`, so a known-good Pool record replaces its feed duplicate. The sweep reports each probed candidate's verdict to the Pool through an authenticated verdict endpoint best-effort, and a failed report never fails the sweep. Credentials stay server-side and out of logs, labels, and output.

**Blocked by:** 01, 02, 03

**Status:** resolved

- [x] The authenticated Pool candidate endpoint returns prioritized proxy records with credentials for the sweep, and an unauthenticated request is refused.
- [x] A known-good proxy not in cooldown is ordered before an unknown feed candidate, and a known-good key replaces its duplicate from the feed list.
- [x] A candidate in cooldown is skipped, and a known-good candidate that is a running Slot's previous Bucket egress IP is excluded as before.
- [x] Each probed candidate's verdict is reported to the Pool verdict endpoint, and an unavailable or failing verdict endpoint does not fail the sweep.
- [x] Sweep output, logs, labels, and reported verdicts never contain proxy credentials or full proxy URLs.
- [x] `npm test`, `npm run verify:worker`, and `npm run lint` pass, covering known-good ordering, cooldown skipping, feed deduplication, credential safety, and best-effort reporting through injected feeds, probes, and Pool client.


## Comments

- 2026-12-22: Implemented on branch `proxy-reliability/04-sweep-uses-pool-memory` at `ffb69e2d`, merged into `proxy-reliability-integration`. Added the authenticated Pool proxy client, known-good-first candidate ordering with cooling and excluded-IP skipping and feed deduplication, best-effort credential-free verdict reporting and the sweep-with-pool orchestration. Checks: `npm test` (1052 pass), `npm run verify:worker` (103 checks) and `npm run lint` passed.
