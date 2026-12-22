# Reliable proxy sourcing, proxy memory, slot deletion, and cockpit cleanup

**Status:** ready-for-agent

## Problem Statement

The Pool is only as reliable as the egress proxy the next Slot uses to reach Tuxler. Today the
sweep reads one open-source proxy list (stormsia), ranks consumer ASNs first, and probes up to 60
candidates with a six-worker pool. That works when the list happens to contain a fresh residential
egress IP, but it often runs dry: free proxies die, Tuxler bans hosting ASNs, buckets are already
spent, and a proxy can pass the login probe and then fail every root login without spending a
Change. Every GitHub runner starts with no memory of those outcomes, so the same bad proxy is
rediscovered by probing again on the next Cycle.

Three other operator problems surfaced while checking production:

1. The cockpit shows an Allowance of 49 on one Slot and 10 on another, which looks like a
   country-dependent Tuxler quota. It is not: each Bucket has a limit of 10 Changes, and the
   Snapshot's `allowance` is the live total remaining across the home Bucket and every Root
   Bucket's own Bucket. The label does not explain that, so the number reads like a mystery.
2. Removing a Slot from Config only stops it. The removed Slot stays in `desired`, stays in
   `slots`, keeps its runtime view, exits and leases, and can still have a queued or running
   GitHub workflow that is never cancelled. Old removed slots such as `slot-1` and `slot-3`
   remain visible in the cockpit forever as stopped Slots.
3. The cockpit has a Commands Destination that duplicates the chronological Command log and
   the Slot Inspector's "Recent commands" section. The operator does not find it useful.

## Solution

Make the egress proxy path reliable with multiple open-source feeds and persistent proxy health
memory:

- Aggregate a built-in registry of five open-source proxy feeds (stormsia, monosans,
  ProxyScrape, proxy-monster, iplocate) plus operator-supplied overrides and extras. Fetch each
  feed best-effort, normalize JSON and plain-text formats, deduplicate, rank consumer ASNs first,
  and probe with a hard 6-minute time-box, 150 candidate cap, concurrency 8, known-good proxies
  first, and an immediate stop on the first passing proxy.
- Store credential-free proxy identity and health in the Pool Durable Object, with credentials
  kept server-side only. Sweep verdicts and runner outcomes are reported back, and the Pool
  prioritizes known-good proxies and cools down bad ones. `PoolConfig` gains a validated
  `proxies` block with cooldown, retention, and cap settings, editable in the Config editor.
- Keep credential-free proxy health summary data in the Snapshot and cockpit without exposing
  proxy URLs or credentials.

Clarify Allowance in the cockpit and docs without changing its computation or inventing a
country rule. Removing a Slot from Config becomes a hard delete everywhere: Intent, runtime
state, Snapshot Slot list, exits, leases, spawn ledger entries, and its GitHub workflow run
(stop an attached Runner, cancel a queued or in-progress run, refuse or stop a late Runner).
Existing stale removed Slots are auto-cleaned. Removing all Command UI leaves the server Command
log and command API intact for Slot controls.

## User Stories

1. As the operator, I want the sweep to read several open-source proxy feeds, so that one feed
   running dry does not leave the next Slot stuck waiting for a proxy.
2. As the operator, I want feed fetching to be best-effort, so that a dead or slow feed does not
   fail the whole sweep when another feed has usable candidates.
3. As the operator, I want JSON and plain-text feed formats normalized, so that lists with
   different schemas can be mixed without manual editing.
4. As the operator, I want consumer-ASN candidates ranked ahead of hosting ASNs across feeds, so
   that Tuxler's hosting ban rejects fewer probes.
5. As the operator, I want to override or add feeds through CLI flags or environment variables,
   so that I can test a new list or recover from a retired source without changing code.
6. As the operator, I want proxy health remembered in the Pool, so that a dead, banned, or spent
   proxy is not rediscovered and probed again on every Cycle.
7. As the operator, I want known-good proxies tried before unknown feed candidates, so that a
   working egress IP is reused while it still works.
8. As the operator, I want a flaky proxy that fails root logins after passing the sweep to be
   cooled down, so that the next Cycle does not select it again.
9. As the operator, I want the sweep to finish within a hard 6-minute time-box, so that the
   Slot still has time to build after the sweep.
10. As the operator, I want the sweep to stop starting new probes once one proxy passes, so that
    a broken feed does not waste runner time.
11. As the operator, I want proxy credentials parsed from feeds to stay server-side, so that
    they never appear in logs, labels, Snapshot summaries, or the cockpit.
12. As the operator, I want proxy cooldown and retention values configurable in PoolConfig and
    in the Config editor, so that I can tune behavior without redeploying code.
13. As the operator, I want old configs without a `proxies` block to load with defaults, so that
    existing Pool state does not break after deploy.
14. As the operator, I want the cockpit to show a credential-free proxy health summary, so that
    I can see known-good, cooling, and total proxy counts without exposing credentials.
15. As the operator, I want the sweep to report verdicts to the Pool, so that proxy memory
    reflects dead, banned, spent, slow, and passing candidates.
16. As the operator, I want the Runner to report whether the selected proxy built exits or failed
    during the Cycle, so that post-selection failures are learned automatically.
17. As the operator, I want normal Bucket exhaustion, saturation, drain, and stop outcomes not
    to punish a healthy proxy, so that rotation does not cool down a working egress IP.
18. As the operator, I want the cockpit Allowance label and tooltip to say that the figure is
    total live remaining across the home Bucket and Root Buckets, so that I understand why it
    can exceed 10.
19. As the operator, I want the measured 10-per-Bucket limit and the 49 total explained in the
    docs, so that the next reader does not think Tuxler gives different country allowances.
20. As the operator, I want removing a Slot from Config to delete it from the Slot list and
    Snapshot, so that deleted slots no longer linger as stopped rows everywhere.
21. As the operator, I want removing a Slot to clear its Intent, runtime view, exits, leases,
    spawn ledger entries, and slot actors, so that no hidden state keeps the deleted Slot alive.
22. As the operator, I want removing a Slot to stop an attached Runner and cancel its queued or
    in-progress GitHub workflow run, so that removal stops real work and runner minutes.
23. As the operator, I want removal to complete even if GitHub cancel fails, so that an API error
    does not leave a dead Slot in the Pool.
24. As the operator, I want a late-connecting Runner for a removed Slot to be refused or stopped,
    so that a cancelled run cannot resurrect the deleted Slot.
25. As the operator, I want leases on a removed Slot's exits to end immediately with a readable
    reason, so that consumers learn the exit is gone instead of retrying a dead address.
26. As the operator, I want existing stale removed Slots such as `slot-1` and `slot-3` cleaned
    automatically, so that I do not have to edit state by hand.
27. As the operator, I want a configured Slot whose Intent is stopped to remain present, so that
    hard delete does not confuse "stopped" with "removed from inventory".
28. As the operator, I want removing a Slot from the cockpit Config editor to reflect hard
    delete in its confirmation text and toast, so that the UI copies what the server does.
29. As the operator, I want the server Command log and `/v1/command` API kept, so that Slot
    controls still start, stop, drain, and rotate Slots.
30. As the operator, I want command history for a removed Slot retained in the server log, so
    that past actions remain auditable.
31. As the operator, I want the Commands Destination removed from the cockpit navigation and
    routing, so that I do not land on a screen I do not use.
32. As the operator, I want "Recent commands" removed from the Slot Inspector, so that all
    Command UI is gone consistently.
33. As the operator, I want removed Command UI tests and browser scenario steps updated, so that
    the test suite proves the remaining cockpit rather than stale tabs.
34. As the operator, I want the existing Slots, Exits, and Config Destinations to keep working,
    so that cleanup removes only the unused surface.
35. As the operator, I want proxy sourcing and health memory changes to stay inside the existing
    Pool and runner architecture, so that the Gateway relay and consumer path are unaffected.
36. As the operator, I want a deployed Worker and cockpit verified with the existing production
    check, so that I know the new config, snapshot, and UI behavior is live.

## Implementation Decisions

### Proxy vocabulary and scope

- A proxy candidate is the egress proxy a Runner uses to reach Tuxler, not an Exit. Exit, Slot,
  Pool, Runner, Bucket, Allowance, Change, Cycle, Intent, Runtime state, Supervisor, Cockpit,
  Destination, Inspector, Command log, Command, and Snapshot keep their GLOSSARY meanings.
- Research found no active, free, open-source peer-to-peer residential proxy network with a
  public aggregatable feed. Commercial residential providers are closed paid networks. This spec
  therefore aggregates open proxy lists and ranks consumer ASNs; paid/VPN/p2p integration stays
  out of scope.

### Default feed registry and adapters

- Built-in registry of five sources: stormsia, monosans, ProxyScrape, proxy-monster, and
  iplocate. Exact feed URLs live in the implementation, and each source is fetched best-effort;
  one failing or timed-out source never fails the sweep.
- Support two adapter families: JSON feeds (arrays with common field variants, plus the object
  wrapper with a `proxies` array used by proxy-monster) and plain-text lines of `ip:port` or
  `scheme://ip:port`, with optional `user:pass@` credentials. Unsupported formats such as HTML
  tables and Clash/V2Ray YAML are skipped.
- Feeds normalize into the existing candidate shape: protocol, host, port, optional credentials,
  country, ASN organization, ASN class, uptime, and latency. Deduplicate by protocol, host, and
  port. Keep the current consumer-first ranking, then uptime descending, latency ascending, and
  stable host/port ordering, and the current 2:1 SOCKS5/HTTP interleave.
- Feed selection: existing `--feed` and `TUXLER_SWEEP_FEED` still override with one feed.
  `--feeds` and `TUXLER_SWEEP_FEEDS` replace the built-in registry with a comma-separated list.
  `--extra-feeds` and `TUXLER_SWEEP_EXTRA_FEEDS` append to the active list. Never log credentials
  or complete proxy URLs; labels stay credential-free.
- Credentialed proxies are accepted. Credentials stay in the Pool Durable Object and the runner
  environment only. Snapshots, cockpit data, sweep output, and error messages never include
  proxy credentials.

### Sweep budget and ordering

- Sweep defaults: hard 6-minute overall time-box, 150 candidate cap, concurrency 8 worker pool,
  three consecutive fresh connection confirmations, and existing per-probe limits (30 s max
  probe, 12 s confirm timeout, 3 relay-host attempts, 10 s proxy connect timeout). These live as
  script constants with CLI flags, not in PoolConfig.
- Before probing feed candidates, the sweep asks the Pool for candidate proxy records. It
  prioritizes known-good records not in cooldown and not excluded as a running Slot's previous
  Bucket egress IP, then ranked feed candidates not in cooldown. Deduplicate by credential-free
  proxy key (`protocol:host:port`) so a known-good record replaces its feed duplicate.
- A pass stops new probes from starting. In-flight probes settle before returning. The sweep
  reports each candidate's verdict to the Pool best-effort; a failed report never fails a sweep.

### Proxy health memory in the Pool

- Proxy records live in the Pool Durable Object, keyed by credential-free `protocol:host:port`.
  A record carries source, optional credentials, protocol, host, port, ASN metadata, last success
  time, last failure reason, last verdict, last Seen time, cooldown-until time, and status.
- Status values include known-good, cooling, and untested. Sweep verdict mapping: `unbanned`
  records success and known-good status; `banned` and `spent` apply the hard cooldown; `error`,
  `slow`, `no-verdict`, and `mismatch` apply the soft cooldown; `excluded` is an observation and
  does not penalize proxy health because the exclusion is caused by a Slot's previous Bucket.
- Runner feedback: the Runner reports the selected proxy's credential-free key and an outcome
  when its Cycle ends or its build fails. A connected build with exits reports success. Proxy or
  connectivity failures (`hosting-banned`, `login-rejected`, `bucket-unreadable`, zero-spend
  `build-failed`, or repeated root login failure) apply the runner failure cooldown;
  `egress-ip-reused` applies the hard cooldown. Normal rotation, exhaustion, saturation, draining,
  stop-requested, and cancelled removals are neutral for proxy health.
- New authenticated Worker endpoints on the existing Pool HTTP seam: one for the sweep to fetch
  prioritized proxy candidates (including server-side credentials for the sweep to use), and one
  for the sweep to report verdicts. They use the existing Pool/operator token authorization and
  never log credentials. A Runner's proxy outcome travels in its existing report payload as a
  credential-free key and outcome.
- PoolConfig gains a validated `proxies` block with defaults: `knownGoodTtlMs` 86400000,
  `hardCooldownMs` 86400000, `softCooldownMs` 3600000, `runnerFailureCooldownMs` 86400000,
  `retentionMs` 604800000, `maxRecords` 500. Fields are positive integers with sane bounds;
  missing fields normalize to defaults so old configs load. Records idle beyond retention are
  pruned, and new records evict least-useful/oldest records above `maxRecords`.
- The Snapshot exposes a credential-free proxy health summary (counts by status and the
  credential-free records with status, last seen, and cooldown, never credentials or full proxy
  URLs). The cockpit Config editor gains a Proxy health section that edits the `proxies` block
  and shows the summary.
- The Runner still reads `TUXLER_PROXY` as today. Proxy credentials collected by the sweep are
  passed to the workflow environment through `$GITHUB_ENV` as before, never printed.

### Allowance clarification

- Keep the existing computation: each Bucket has Tuxler's live limit (measured 10 on the free
  account), and the Snapshot `allowance` is the live total remaining across the home Bucket and
  every Root Bucket. Do not add country-based allowance logic.
- Clarify the cockpit slot field label/tooltip as remaining across the home and Root Buckets,
  and document the 49-versus-10 explanation in measurements/docs so the measured facts and the
  Pool-wide total are unambiguous.

### Hard Slot deletion and stale cleanup

- Removing a Slot from Config (`PUT /v1/config`) is an immediate hard delete everywhere:
  remove it from `config.slots`, `desired`, the stored Slot/runtime view, Snapshot Slot list,
  exits, leases (ended with `slot-gone`), spawn ledger entries/reservations, and slot actors. The
  Supervisor fills only `config.slots`, and no removed Slot can be resurrected.
- If a Runner socket is attached, deliver the existing stop Command (so Command history remains
  accurate) and cancel the Slot's GitHub workflow run when a run id exists. If no Runner is
  attached but a run id exists for a queued or in-progress dispatch, cancel that workflow run via
  the existing GitHub API client seam. Carry the stop/cancel on a fresh Runner for a Slot no
  longer in Config: refuse the socket/report or send stop so it exits without reappearing.
- Cancel failure (API error, rate limit, missing run) is logged safely without credentials and
  does not block deletion. Removal still returns success and leaves no Slot record.
- Existing stale slots whose names are absent from `config.slots` are auto-cleaned on config save
  and alarm reconcile. Configured Slots with Intent stopped remain in the Pool. Command log
  history mentioning a removed Slot is retained server-side.
- The cockpit Config editor Remove dialog and toast describe permanent removal, runner stop, and
  run cancellation.

### Remove all Command UI

- Remove the Commands Destination from the cockpit navigation, routing/hash mapping, and view
  union; delete its screen and model files. Remove the Slot Inspector "Recent commands" section
  and any timeline/model helpers that become unused. Unknown `#/commands` hashes fall back to
  Slots as they already do.
- Keep the server Command log, Snapshot commands array, `/v1/command` endpoint, and Slot control
  actions (start, stop, drain, rotate). Update browser scenario steps, unit tests, screenshots,
  docs, and GLOSSARY so they describe Slots, Exits, and Config Destinations and the server-side
  Command log only.

## Testing Decisions

- Test external behavior through the existing seams, not internals: feed adapters and sweep
  orchestration through sweep tests with injected feeds, probes, clock, and Pool report client;
  worker endpoints, PoolConfig validation, proxy memory, slot hard delete, GitHub cancel, stale
  cleanup, late-runner refusal, and runner report handling through Durable Object tests and
  `npm run verify:worker`; Runner proxy outcome through Runner tests; cockpit changes through
  web component tests and `npm run e2e:browser`; issue/docs prose through `npm run check:issues`.
- Good tests assert observable outcomes: a feed parse produces a candidate usable by the sweep;
  a known-good proxy is ordered before a feed candidate; a passed sweep stops starting new probes;
  credentials never appear in output or Snapshot; a verdict changes candidate ordering or
  cooldown; removing a Slot removes it from Snapshot, exits and leases, and triggers cancel; a
  late Runner cannot recreate absent slots; the cockpit no longer shows Commands or Recent
  commands while Config and Slot controls still work.
- Checks: `npm run lint`, `npm test`, `npm run verify:worker`, `npm run e2e:browser`,
  `npm run check:issues`, Astryx doctor on built web output for web changes, and `npm run
  prod:check` after deploy.

## Out of Scope

- Paid residential/VPN providers, paid Tuxler/premium plans, and any peer-to-peer or Tor
  integration.
- HTML table or Clash/V2Ray YAML feed adapters.
- Changing the Allowance computation, adding country-dependent allowances, or changing Tuxler
  account tiers.
- Removing the server Command log, `/v1/command` endpoint, or Slot controls.
- Changing the meaning of the Slot stop Command; a configured stopped Slot stays configured.
- Durable proxy rotation beyond health memory and existing Cycle rotation.

## Further Notes

- Current free-tier Tuxler measurement: `LIMITS_INFO.ipLocationChangesLimit` is 10 per Bucket.
  The Snapshot's `allowance` field is documented in the Runner as the live remainder across the
  home Bucket and every exit Bucket, so values above 10 are expected after Roots are built. The
  observed `103.14.164.30` run logged `used 0/10` at connection yet reported `allowance` 49 after
  Root Buckets were added, with 37 Changes spent.
- Production evidence from the earlier sweep work is in `docs/measurements.md` and
  `docs/agents/live-runs.md`. Free proxies can pass a sweep and die immediately afterwards, which
  is why runner feedback and repeated connection confirmation both matter.
