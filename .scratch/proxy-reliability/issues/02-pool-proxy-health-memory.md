# 02: Pool remembers proxy health and exposes a credential-free summary

**What to build:** The Pool Durable Object stores proxy health records keyed by the credential-free key `protocol:host:port`, keeping optional credentials server-side only. `PoolConfig` gains a validated `proxies` block with defaults `knownGoodTtlMs` 86400000, `hardCooldownMs` 86400000, `softCooldownMs` 3600000, `runnerFailureCooldownMs` 86400000, `retentionMs` 604800000, and `maxRecords` 500. Old configs without a `proxies` block load with defaults, and invalid values are rejected or normalized to valid defaults. An authenticated Worker endpoint on the existing Pool HTTP seam accepts verdict reports and maps sweep verdicts to proxy health: `unbanned` records success and known-good, `banned` and `spent` apply the hard cooldown, `error`, `slow`, `no-verdict`, and `mismatch` apply the soft cooldown, and `excluded` records an observation without penalizing health. Records idle beyond retention are pruned, and new records above `maxRecords` evict the least-useful or oldest records. The Snapshot contains a credential-free proxy health summary with counts by status and records carrying status, last seen, and cooldown, never credentials or full proxy URLs.

**Blocked by:** None (can start immediately)

**Status:** ready-for-agent

- [ ] `PoolConfig` accepts a valid `proxies` block, rejects or normalizes invalid fields, and loads an old config with no `proxies` block using the documented defaults.
- [ ] An authenticated verdict report through the Pool HTTP seam updates the matching proxy record, and an unauthenticated report is refused.
- [ ] Verdict mapping sets known-good for `unbanned`, hard cooldown for `banned` and `spent`, soft cooldown for `error`, `slow`, `no-verdict`, and `mismatch`, and leaves health unpenalized for `excluded`.
- [ ] Records idle past `retentionMs` are pruned and records beyond `maxRecords` evict least-useful or oldest records first.
- [ ] The Snapshot exposes proxy health counts by status and credential-free records with status, last seen, and cooldown, and contains no proxy credentials or full proxy URLs.
- [ ] `npm test`, `npm run verify:worker`, and `npm run lint` pass.

