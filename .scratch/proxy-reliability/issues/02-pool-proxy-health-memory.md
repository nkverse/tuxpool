# 02: Pool remembers proxy health and exposes a credential-free summary

**What to build:** The Pool Durable Object stores proxy health records keyed by the credential-free key `protocol:host:port`, keeping optional credentials server-side only. `PoolConfig` gains a validated `proxies` block with defaults `knownGoodTtlMs` 86400000, `hardCooldownMs` 86400000, `softCooldownMs` 3600000, `runnerFailureCooldownMs` 86400000, `retentionMs` 604800000, and `maxRecords` 500. Old configs without a `proxies` block load with defaults, and invalid values are rejected or normalized to valid defaults. An authenticated Worker endpoint on the existing Pool HTTP seam accepts verdict reports and maps sweep verdicts to proxy health: `unbanned` records success and known-good, `banned` and `spent` apply the hard cooldown, `error`, `slow`, `no-verdict`, and `mismatch` apply the soft cooldown, and `excluded` records an observation without penalizing health. Records idle beyond retention are pruned, and new records above `maxRecords` evict the least-useful or oldest records. The Snapshot contains a credential-free proxy health summary with counts by status and records carrying status, last seen, and cooldown, never credentials or full proxy URLs.

**Blocked by:** None (can start immediately)

**Status:** resolved

- [x] `PoolConfig` accepts a valid `proxies` block, rejects or normalizes invalid fields, and loads an old config with no `proxies` block using the documented defaults.
- [x] An authenticated verdict report through the Pool HTTP seam updates the matching proxy record, and an unauthenticated report is refused.
- [x] Verdict mapping sets known-good for `unbanned`, hard cooldown for `banned` and `spent`, soft cooldown for `error`, `slow`, `no-verdict`, and `mismatch`, and leaves health unpenalized for `excluded`.
- [x] Records idle past `retentionMs` are pruned and records beyond `maxRecords` evict least-useful or oldest records first.
- [x] The Snapshot exposes proxy health counts by status and credential-free records with status, last seen, and cooldown, and contains no proxy credentials or full proxy URLs.
- [x] `npm test`, `npm run verify:worker`, and `npm run lint` pass.


## Comments

- 2026-12-22: Implemented on branch `proxy-reliability/02-pool-proxy-health-memory` at `457d70b0`, merged into `proxy-reliability-integration`. Added PoolConfig proxies defaults and validation, Durable Object proxy memory keyed by protocol:host:port, authenticated verdict and candidate endpoints, verdict cooldown mapping, retention and maxRecords pruning, and credential-free Snapshot proxy health summary. Checks: `npm test` (1046 pass), `npm run verify:worker` (103 checks) and `npm run lint` passed.
