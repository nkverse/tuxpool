# 05: Runner reports its selected proxy outcome and Pool cools down bad proxies

**What to build:** The Runner's existing report payload carries the selected proxy's credential-free key and an outcome when a Cycle ends or a build fails. The Pool maps outcomes into proxy health without breaking reports that lack the new fields or carry malformed ones. A connected build with exits reports success. Proxy or connectivity failures, including `hosting-banned`, `login-rejected`, `bucket-unreadable`, zero-spend `build-failed`, and repeated root login failure, apply the runner failure cooldown. `egress-ip-reused` applies the hard cooldown. Normal exhaustion, saturation, draining, stop-requested, and cancelled removals are neutral for proxy health.

**Blocked by:** 02

**Status:** resolved

- [x] A Runner report carrying a credential-free proxy key and a successful connected build with exits records success and known-good health for that proxy.
- [x] A proxy or connectivity failure outcome (`hosting-banned`, `login-rejected`, `bucket-unreadable`, zero-spend `build-failed`, or repeated root login failure) applies the runner failure cooldown.
- [x] An `egress-ip-reused` outcome applies the hard cooldown.
- [x] Normal rotation, Bucket exhaustion, saturation, draining, stop-requested, and cancelled removal outcomes leave proxy health unchanged.
- [x] An older report without proxy fields is still accepted, and a report with a malformed key or unknown outcome does not fail the report or corrupt proxy records.
- [x] Proxy credentials never appear in the Runner report, Pool state, or logs.
- [x] `npm test`, `npm run verify:worker`, and `npm run lint` pass.


## Comments

- 2026-12-22: Implemented on branch `proxy-reliability/05-runner-reports-proxy-outcome` at `b48c06bc`, merged into `proxy-reliability-integration`. Added credential-free proxyKey/proxyOutcome Runner report fields, final Cycle outcome reporting, Pool runner outcome cooldown mapping with neutral outcomes ignored and malformed or older reports accepted. Checks: `npm test` (1058 pass), `npm run verify:worker` (103 checks) and `npm run lint` passed.
