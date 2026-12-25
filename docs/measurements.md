# Measurements

> Historical measurements. Sections 11 through 24 were recorded while the Pool ran on
> the Cloudflare Worker and Durable Object runtime and Slots ran on GitHub Actions. That
> runtime was removed on 2026-12-25; the current runtime is the self-hosted Node server
> with SQLite state and local Docker Runner containers documented in `README.md` and
> `/home/cipherlogs/Repos/AI/infra/README.md`. The numbers and logs below are unchanged
> historical evidence.

All numbers are from the live relay, single free-tier account, `2026-12-02`.
Raw console output is reproduced verbatim where it matters. Change spend is counted
per bucket.

## 1. Account and ban check (`--ban-check`, 0 changes)

```
client public IP: 41.251.200.179
login ok, handshake 1748 ms (no IP change spent)
<= LIMITS_INFO {"ipLocationPoolLimit":50,"ipLocationChangesLimit":10,
                "bandwidthLimit":-1,"isIPSharingActive":true,...}
<= IP_SHARING_STATE status:OK;enabled:1;residential_blocked_until:0;premium:0;
<= UNBANNED_IP_HOSTING
```

Free tier. 50 location cap. 10 changes/day/bucket. Bandwidth unmetered.

## 2. Bucket isolation (`--quota-depth`, 1 root change + 4 child changes)

```
A exit 154.161.96.4 port 31676 (home bucket)
B bucket before: used=undefined
B -> DE: IP_CHANGED_SUCCESSFULLY ip=92.208.68.241 1182 ms
B -> FR: IP_CHANGED_SUCCESSFULLY ip=92.169.71.113 1994 ms
B -> NL: IP_CHANGED_SUCCESSFULLY ip=84.83.3.243   561 ms
B -> ES: IP_CHANGED_SUCCESSFULLY ip=84.77.105.121  554 ms
child bucket: 4 successful changes after the home bucket was nearly spent
B bucket reported: used=4
```

**Verdict: bucket isolation is real.** The child has its own counter and its own
allowance. Depth multiplies rotation budget.

## 3. US yield in a child bucket (1 root change + 1 child change)

```
root: IP_CHANGED_SUCCESSFULLY ip=98.245.112.191 (1 home change)
child limits: pool=50 changes=10 bandwidth=-1
child used: 0
1. IP_CHANGED_SUCCESSFULLY ip=140.177.209.140 United States/Saint Charles 1292 ms
2. FAILED timed out waiting for a matching frame
held exit 140.177.209.140 FAILED read ECONNRESET
child after: used=1
```

**Verdict: the second change got no reply at all**: not `NOT_AVAILABLE`, not
`BUT_LIMIT`, just silence. The held exit died.

## 4. Calibration: pacing vs supply (`us-calibrate`, 2 root changes + 2 child)

```
PHASE 1 (root bucket, 3s gaps)
  root 1. IP_CHANGED_SUCCESSFULLY ip=104.12.34.219 Smyrna  202 ms
  root 2. FAILED timed out (no reply for 30s)
  root summary: 1/3 ok

PHASE 2 (child bucket, 5s gaps)
  parent:  IP_CHANGED_SUCCESSFULLY ip=136.33.18.207
  child 1. IP_CHANGED_SUCCESSFULLY ip=136.33.18.207  Kansas City 1027 ms
  child 2. IP_CHANGED_SUCCESSFULLY ip=99.41.93.13    Cedar Hill    202 ms
  child summary: 2/2 ok, 2 distinct
```

**Verdicts:**
- Success is fast when it happens: **202 ms**.
- Failure is silence, not a supply error → **the relay rate-limits changes per session**.
- At 5 s spacing the child answered both → **pacing is the fix**.
- Child change #1 returned the **parent's own IP** → **dedupe is mandatory**.
- `ipLocationPoolLimit` stayed **50** in the child → it is account-scoped, not a
  per-bucket multiplier.

## Budget ledger (home bucket, 10/day)

| Probe | Home changes |
|---|---|
| `--quota-depth` root | 1 |
| `us-yield` root | 1 |
| `us-calibrate` phase 1 | 1 successful |
| `us-calibrate` phase 2 root | 1 |
| **Total** | **4** |

## Still unmeasured

- Sustainable US IPs/hour per bucket with 5–10 s pacing and reconnect-on-silence.
- Real branch factor: how many child sessions one exit carries in practice.
- Whether ~156 concurrent sessions trip `IP_NOT_CHANGED_MULTI_LOGIN`.
- Depth-3 end-to-end latency.
- `BANNED_IP_HOSTING` from a GitHub runner (datacenter): answered in §17 (2026-12-17).

## 5. Depth-1 tree after the fixes (`probe:depth --depth 3 --branch 2`)

```
ok   [root]    108.211.152.96  United States/Saint Louis
ok   [root/0]  139.94.164.46   United States/Chicago
ok   [root/1]  38.179.46.131   United States/Louisville
dup  [root/1]  108.211.152.96
DEAD [root/0/2] parent root/0 cannot carry a tunnel
DEAD [root/1/4] parent root/1 cannot carry a tunnel
depth 0: 1/1  depth 1: 2/2  depth 2: 0/4
changes spent 5, failures {"duplicate":2,"bad-parent":4}
```

**Verdicts:** country validation works (only US accepted); duplicates are retried and
replaced; the parent gate stops dead-end logins. **Depth 2 is refused by the relay.**

## 6. Concurrent logins (`probe:logins --n 10`, 0 changes)

```
1..10 ok, 1.7–2.5 s, all redirected to server23.ipsharkk.com
10/10 concurrent sessions accepted
```

**Verdict: there is no ~5-session account cap.** The depth-2 failure is not a
session-count limit; it is the nested control connection being closed.

## 7. The extension data plane (`probe-api`)

```
LOGIN          → PREMIUM_EXPIRED
STARTUP_DATA   → PREMIUM_EXPIRED
GET_NEW_SERVER → PREMIUM_EXPIRED
```

**Verdict: `ext_api.php` is premium-only, and this account's premium has expired.**
The relay protocol still works on the free tier at 10 changes/bucket/day. This
invalidates the "ext_api as primary" decision *for this account until renewal*.

## Budget ledger (home bucket, 10/day)

| Run | Home changes |
|---|---|
| `--quota-depth` | 1 |
| `us-yield` | 1 |
| `us-calibrate` | 2 |
| `probe:depth` (branch 3) | 6 |
| `probe:depth` (branch 2) | 4 |
| **Total** | **14 (over the free 10; expect `IP_NOT_CHANGED_LIMITS` until reset)** |

Children of one parent share the parent's egress IP, so their changes are metered
against the **parent's** bucket. That is why a tree run consumes the home budget
faster than "one change per root" suggests.

## 8. Nesting diagnostic (`probe:nesting`)

```
1. root exit                        ok 197.251.240.188 -> server21:32040
2. one-hop child                    ok host=server21.ipsharkk.com
   child exit                       ok 35.144.27.163 -> server21:30012
3. two-hop grandchild, stack        ok  VERDICT: works with stack layering
3. two-hop grandchild, flat         FAILED timed out waiting for a frame, frames=(none)
```

**Verdicts:**
- **The relay does accept a two-hop control session.** Depth 2 is not blocked by the
  relay. The earlier `bad-parent` failures were a bug in our gate: it dialled the
  exit's control port on `server1`, but the exit lives on `server21`. Fixed.
- **XOR layering must be one layer per hop** ("stack"). A single shared layer ("flat")
  produces no frames at all; this confirms `dialThrough` is correct.
- The earlier `control socket closed` run was concurrent (4 grandchildren at once).
  Whether concurrency, not depth, is the real limiter is still untested.

## 9. Budget status

```
ACCOUNT_INFO currentIPLocationChanges: 12   (limit 10)
RESET_INFO   2026-12-02T08:27:52-05:00  =  13:27:52 UTC
```

Over budget at 11:41 UTC; reset in ~1h45m. A change now returns
`IP_NOT_CHANGED_LIMITS`. Note `currentIPLocationPool: 148`, well above the
`ipLocationPoolLimit: 50` field, so that field is not a held-exit cap.

## 10. Depth attempts after the gate removal (2026-12-02, after reset)

**Depth 1 is reliable.** Every run fills all children:
`depth 1: 3/3 ready`, `depth 1: 2/2 ready`.

**Depth 2 is not.** Across four runs at concurrency 1:

| Run | depth 2 reached | how it failed |
|---|---|---|
| branch 2 | 2/4 | 2 built, 2 `control socket closed` |
| branch 3 (gate) | 0/9 | gate said `bad-parent` for all |
| branch 3 (real path) | 0/9 | 6 × `login: control socket closed` |

So a 2-hop control session succeeds **occasionally** (§8 proved it once) and is
refused most of the time. `probe:nesting` shows it *can* work, so this is flakiness
in the relay, not a protocol rule we can rely on.

**Do not build the product on depth ≥ 2.** Treat depth as opportunistic: descend
while the relay allows it, and count whatever you get. Scale through **more roots**
(more egress IPs), which is deterministic.

Also observed: one valid US exit (`152.97.163.143`) was **rejected on a Cymru DoH
timeout**, costing a change. Validation must retry the lookup once before failing
closed, or fall back to the relay's `countryIso` when the registry is unreachable.

## Revised yield estimate

Depth 1, one home bucket, ~50% acceptance:

```
10 home changes -> 10 root exits -> 10 child buckets x 10 changes = 100 changes
100 changes x ~50% = ~50 distinct US IPs/day per home bucket
```

Multiply by distinct egress IPs. Each additional egress IP is another ~50/day.

## 11. Pool Durable Object, live (2026-12-03)

`tuxpool-edge` is deployed on the Cloudflare account already in use, on the
`vonii` workers.dev subdomain. The object is SQLite-backed (`new_sqlite_classes`),
one instance named `pool`. GitHub runners reach it with `TUXPOOL_POOL_URL` and
`TUXPOOL_POOL_TOKEN`; the old `pool-state` branch is no longer written.

**Protocol proof.** `scripts/edge-check.mts` runs 13 checks over HTTP + WebSocket:
auth refusal, ticket trade, snapshot on connect, duplicate shadow + eviction,
liveness over age, unregister ownership, command delivery, ack, absent-slot
failure, and snapshot shape. It passes against workerd locally and against
production, same script.

**Live pool traffic.** A slot registered two exits through the object and reported
`holding` with `leasable: 2`; `changesSpent` rose to 10 while `allowance` fell to 0,
which is the corrected live remainder. Cross-runner duplicate evictions were counted
by the object (`duplicatesRemoved`) during the checks.

**Command latency (live, GitHub runner on the other end):**

| Command | Ack | Effect |
|---|---|---|
| `drain` | <5 s | phase `draining`, keeps holding |
| `stop` | <10 s | phase `stopped`, socket closed, run `success`, reason `stop-requested`, no re-dispatch |
| `start` | ~12 s to a visible run | workflow dispatched from the object |
| `rotate` | ~36 s | bought a replacement; at ack the old exit is gone and the new one present |

`rotate` latency is the change itself (session + `IP_CHANGED_SUCCESSFULLY`), not
dispatch overhead. It is the honest number to put behind a spinner.

**One failure, not the object's:** a `start`ed slot ended `bucket-unreadable`; the
relay sent no account frames within the 15 s read budget. The run still succeeded and
recycled; only `maxCycles: 1` stopped the next cycle. Worth a wider read timeout or
one retry, separately from the pool work.

## 12. Exit lifetime (`npm run probe:lifetime`, 2–3 changes)

Free tier, `2026-12-06`.

**Run A: distinct root and child, the evidence for the verdict:**

```
entry: server1.ipsharkk.com
probe: http://ipwho.is:80/
budget: 4 changes
root: 41.155.27.202 -> server53.ipsharkk.com:30368
changes spent: 1
root-alive: works ip=41.155.27.202 detail=(none)
root-concurrent: both-work a=works b=works
child: 143.105.209.178 -> server53.ipsharkk.com:30496
changes spent: 2
child-alive: works ip=143.105.209.178 detail=(none)
root-with-child: works ip=41.155.27.202 detail=(none)
child-direct: refused ip=(none) detail=tunnel read: read ECONNRESET
child-concurrent: both-work a=works b=works
root-after-stop: refused ip=(none) detail=tunnel read: read ECONNRESET
child-after-parent-stop: refused ip=(none) detail=tunnel read: read ECONNRESET
child-direct-after-stop: refused ip=(none) detail=tunnel closed before the probe answered
changes spent: 2
```

Run A predates two additions to the script: the `root-bucket-resume` line and the
`ip=`/`detail=` fields on the concurrent lines. The verdicts below come from Run A;
Run B exercises the additions.

**Run B: the account over its change limit:**

```
root: 154.164.180.234 -> server114.ipsharkk.com:30036
changes spent: 1 (requested: 1)
root-alive: works ip=154.164.180.234 detail=(none)
root-concurrent: both-work ip=154.164.180.234 a=works b=works detail=(none)
child: duplicate 154.164.180.234 -> server114.ipsharkk.com:30036 — retrying
child: duplicate 154.164.180.234 -> server114.ipsharkk.com:30036 — retrying
child: duplicate twice — no distinct child bought
child-alive: not-measured ip=(none) detail=no child exit was bought
root-with-child: not-measured ip=(none) detail=no child exit was bought
child-direct: not-measured ip=(none) detail=no child exit was bought
child-concurrent: not-measured ip=(none) a=not-measured b=not-measured detail=(none)
root-bucket-resume: changesUsed=23 limit=10
root-after-stop: refused ip=(none) detail=tunnel read: read ECONNRESET
child-after-parent-stop: not-measured ip=(none) detail=no child exit was bought
child-direct-after-stop: not-measured ip=(none) detail=no child exit was bought
changes spent: 3 (requested: 3)
```

Run B bought no distinct child, so it is **not** evidence about child lifetime. It
does show two things: a `changed` reply can return the root's own `ip:port` (the
duplicate already recorded in §4), and a fresh login through the root can read the
change counter (`changesUsed=23 limit=10`). The absolute 23 did not reconcile with
the nine changes these runs requested, so this run does **not** settle whether that
counter is account-wide or per bucket; §2 measured it per bucket, and Run B is not a
clean test of it. Treat it as an open question.

**Verdicts:**

- **A root is a standalone exit while its session is alive.** Two independent
  connections to the same `serverN:port` both reached the endpoint as the root's own
  IP, and the root also served probe traffic while carrying a child's control session
  (`root-with-child: works`). The port did not require the creating session to dial it.
- **A root does not outlive its session.** After `session.stop()` the same port reset
  every probe (`root-after-stop: refused`). The exit is bound to the session's lifetime,
  not to the dialer's identity.
- **A child is not a standalone exit.** Dialling its own `serverN:port` reset even while
  the root was alive (`child-direct: refused`), and the same child worked when dialled
  through `[root, child]` (`child-alive: works`). A child is reachable only through its
  parent chain, which is what the tree already does.
- **A child dies with its root.** Both the chain and the direct dial were refused after
  the root stopped (`child-after-parent-stop`, `child-direct-after-stop`).
- **No exit required credentials once its `serverN:port` was known.** The probe dial
  spoke the relay framing and nothing else. While an exit is alive, its port is a bearer
  credential.
- Concurrent connections are not exclusive: both probe pairs reported `both-work`. The
  relay never named an exit `busy` in these runs.

**Measured on:** Run A root `41.155.27.202` on `server53`, child `143.105.209.178` on
`server53`. Run B root `154.164.180.234` on `server114`. A first attempt dialled the
child directly and read `ECONNREFUSED`; that is the same finding as `child-direct`, not
evidence that the child was dead, and it is not used as a verdict. A different public
source address was not tested; the dial carried no account credentials, so the source
address is unlikely to matter, but it was not proved.

**Consequence:** the pool may lease a **root** while the runner still holds its session,
because a root is standalone and can share its port with its children's control sessions.
It may not lease any exit after the creating session ends, and a dead root still kills
its children. Because the port is anonymous while alive, a lease must be authenticated
by the pool, never by knowing the port. This is the combined reading of the three
policies in `exit-lifetime`: **roots leasable while held, exits session-bound for
lifetime, ports anonymous while alive.**

## 13. Duplicate rate from fresh Roots (`npm run probe:dupes -- --buys 20`, 10 changes)

Free tier, `2026-12-07`.

Each buy opens a fresh session, reads the home Bucket `(account, egress IP)` and asks
for one change, so every buy is a fresh Root metered on the same Bucket. Duplicate
identity is by IP across all buys. The buy lines below are verbatim; the summary line
is the reducer's output over those same 19 lines, regenerated without another buy
after the Change-metering fix in the same commit.

```
{"buy":1,"freshSession":true,"freshRoot":true,"homeBucket":"160.179.231.254","relayHost":"server137.ipsharkk.com","kind":"changed","tag":"IP_CHANGED_SUCCESSFULLY","lastOfBucket":false,"ip":"74.138.167.110","port":31468,"verdict":"distinct","band":"first","sameIpSamePort":false,"bucket":{"usedBefore":0,"usedAfter":1,"limit":10,"remainingBefore":10}}
{"buy":2,"freshSession":true,"freshRoot":true,"homeBucket":"160.179.231.254","relayHost":"server137.ipsharkk.com","kind":"changed","tag":"IP_CHANGED_SUCCESSFULLY","lastOfBucket":false,"ip":"74.138.167.110","port":31468,"verdict":"repeat-same-port","band":"first","sameIpSamePort":true,"bucket":{"usedBefore":1,"usedAfter":1,"limit":10,"remainingBefore":9}}
{"buy":3,"freshSession":true,"freshRoot":true,"homeBucket":"160.179.231.254","relayHost":"server137.ipsharkk.com","kind":"changed","tag":"IP_CHANGED_SUCCESSFULLY","lastOfBucket":false,"ip":"74.138.167.110","port":31468,"verdict":"repeat-same-port","band":"first","sameIpSamePort":true,"bucket":{"usedBefore":1,"usedAfter":1,"limit":10,"remainingBefore":9}}
{"buy":4,"freshSession":true,"freshRoot":true,"homeBucket":"160.179.231.254","relayHost":"server82.ipsharkk.com","kind":"changed","tag":"IP_CHANGED_SUCCESSFULLY","lastOfBucket":false,"ip":"38.236.185.115","port":32464,"verdict":"distinct","band":"first","sameIpSamePort":false,"bucket":{"usedBefore":1,"usedAfter":2,"limit":10,"remainingBefore":9}}
{"buy":5,"freshSession":true,"freshRoot":true,"homeBucket":"160.179.231.254","relayHost":"server82.ipsharkk.com","kind":"changed","tag":"IP_CHANGED_SUCCESSFULLY","lastOfBucket":false,"ip":"38.236.185.115","port":32464,"verdict":"repeat-same-port","band":"first","sameIpSamePort":true,"bucket":{"usedBefore":2,"usedAfter":2,"limit":10,"remainingBefore":8}}
{"buy":6,"freshSession":true,"freshRoot":true,"homeBucket":"160.179.231.254","relayHost":"server33.ipsharkk.com","kind":"changed","tag":"IP_CHANGED_SUCCESSFULLY","lastOfBucket":false,"ip":"187.234.92.24","port":31144,"verdict":"distinct","band":"first","sameIpSamePort":false,"bucket":{"usedBefore":2,"usedAfter":3,"limit":10,"remainingBefore":8}}
{"buy":7,"freshSession":true,"freshRoot":true,"homeBucket":"160.179.231.254","relayHost":"server33.ipsharkk.com","kind":"changed","tag":"IP_CHANGED_SUCCESSFULLY","lastOfBucket":false,"ip":"187.234.92.24","port":30796,"verdict":"repeat-new-port","band":"first","sameIpSamePort":false,"bucket":{"usedBefore":3,"usedAfter":3,"limit":10,"remainingBefore":7}}
{"buy":8,"freshSession":true,"freshRoot":true,"homeBucket":"160.179.231.254","relayHost":"server30.ipsharkk.com","kind":"changed","tag":"IP_CHANGED_SUCCESSFULLY","lastOfBucket":false,"ip":"72.198.194.175","port":32596,"verdict":"distinct","band":"first","sameIpSamePort":false,"bucket":{"usedBefore":3,"usedAfter":4,"limit":10,"remainingBefore":7}}
{"buy":9,"freshSession":true,"freshRoot":true,"homeBucket":"160.179.231.254","relayHost":"server30.ipsharkk.com","kind":"changed","tag":"IP_CHANGED_SUCCESSFULLY","lastOfBucket":false,"ip":"72.198.194.175","port":32596,"verdict":"repeat-same-port","band":"middle","sameIpSamePort":true,"bucket":{"usedBefore":4,"usedAfter":4,"limit":10,"remainingBefore":6}}
{"buy":10,"freshSession":true,"freshRoot":true,"homeBucket":"160.179.231.254","relayHost":"server66.ipsharkk.com","kind":"changed","tag":"IP_CHANGED_SUCCESSFULLY","lastOfBucket":false,"ip":"76.98.207.151","port":30336,"verdict":"distinct","band":"middle","sameIpSamePort":false,"bucket":{"usedBefore":4,"usedAfter":5,"limit":10,"remainingBefore":6}}
{"buy":11,"freshSession":true,"freshRoot":true,"homeBucket":"160.179.231.254","relayHost":"server66.ipsharkk.com","kind":"changed","tag":"IP_CHANGED_SUCCESSFULLY","lastOfBucket":false,"ip":"76.98.207.151","port":30336,"verdict":"repeat-same-port","band":"middle","sameIpSamePort":true,"bucket":{"usedBefore":5,"usedAfter":5,"limit":10,"remainingBefore":5}}
{"buy":12,"freshSession":true,"freshRoot":true,"homeBucket":"160.179.231.254","relayHost":"server66.ipsharkk.com","kind":"changed","tag":"IP_CHANGED_SUCCESSFULLY","lastOfBucket":false,"ip":"208.80.214.10","port":31068,"verdict":"distinct","band":"middle","sameIpSamePort":false,"bucket":{"usedBefore":5,"usedAfter":6,"limit":10,"remainingBefore":5}}
{"buy":13,"freshSession":true,"freshRoot":true,"homeBucket":"160.179.231.254","relayHost":"server146.ipsharkk.com","kind":"changed","tag":"IP_CHANGED_SUCCESSFULLY","lastOfBucket":false,"ip":"70.115.130.118","port":30112,"verdict":"distinct","band":"middle","sameIpSamePort":false,"bucket":{"usedBefore":6,"usedAfter":7,"limit":10,"remainingBefore":4}}
{"buy":14,"freshSession":true,"freshRoot":true,"homeBucket":"160.179.231.254","relayHost":"server146.ipsharkk.com","kind":"changed","tag":"IP_CHANGED_SUCCESSFULLY","lastOfBucket":false,"ip":"70.115.130.118","port":30112,"verdict":"repeat-same-port","band":"last","sameIpSamePort":true,"bucket":{"usedBefore":7,"usedAfter":7,"limit":10,"remainingBefore":3}}
{"buy":15,"freshSession":true,"freshRoot":true,"homeBucket":"160.179.231.254","relayHost":"server132.ipsharkk.com","kind":"changed","tag":"IP_CHANGED_SUCCESSFULLY","lastOfBucket":false,"ip":"75.35.187.42","port":30132,"verdict":"distinct","band":"last","sameIpSamePort":false,"bucket":{"usedBefore":7,"usedAfter":8,"limit":10,"remainingBefore":3}}
{"buy":16,"freshSession":true,"freshRoot":true,"homeBucket":"160.179.231.254","relayHost":"server132.ipsharkk.com","kind":"changed","tag":"IP_CHANGED_SUCCESSFULLY","lastOfBucket":false,"ip":"75.35.187.42","port":30132,"verdict":"repeat-same-port","band":"last","sameIpSamePort":true,"bucket":{"usedBefore":8,"usedAfter":8,"limit":10,"remainingBefore":2}}
{"buy":17,"freshSession":true,"freshRoot":true,"homeBucket":"160.179.231.254","relayHost":"server63.ipsharkk.com","kind":"changed","tag":"IP_CHANGED_SUCCESSFULLY","lastOfBucket":false,"ip":"98.97.12.228","port":32044,"verdict":"distinct","band":"last","sameIpSamePort":false,"bucket":{"usedBefore":8,"usedAfter":9,"limit":10,"remainingBefore":2}}
{"buy":18,"freshSession":true,"freshRoot":true,"homeBucket":"160.179.231.254","relayHost":"server63.ipsharkk.com","kind":"changed","tag":"IP_CHANGED_SUCCESSFULLY","lastOfBucket":false,"ip":"98.97.12.228","port":32044,"verdict":"repeat-same-port","band":"last","sameIpSamePort":true,"bucket":{"usedBefore":9,"usedAfter":9,"limit":10,"remainingBefore":1}}
{"buy":19,"freshSession":true,"freshRoot":true,"homeBucket":"160.179.231.254","relayHost":"server112.ipsharkk.com","kind":"changed","tag":"IP_CHANGED_SUCCESSFULLY","lastOfBucket":false,"ip":"76.36.142.167","port":30708,"verdict":"distinct","band":"last","sameIpSamePort":false,"bucket":{"usedBefore":9,"usedAfter":10,"limit":10,"remainingBefore":1}}
{"summary":true,"homeBucket":"160.179.231.254","freshRootPerBuy":true,"requestedBuys":20,"buys":19,"distinct":10,"repeats":9,"refusals":0,"sameIpSamePort":8,"sameIpNewPort":1,"duplicateRate":0.47368421052631576,"bands":[{"band":"first","buys":8,"distinct":4,"repeats":4,"refusals":0,"sameIpSamePort":3,"sameIpNewPort":1,"duplicateRate":0.5},{"band":"middle","buys":5,"distinct":3,"repeats":2,"refusals":0,"sameIpSamePort":2,"sameIpNewPort":0,"duplicateRate":0.4},{"band":"last","buys":6,"distinct":3,"repeats":3,"refusals":0,"sameIpSamePort":3,"sameIpNewPort":0,"duplicateRate":0.5}],"unbanded":{"buys":0,"distinct":0,"repeats":0,"refusals":0},"outcomes":{"changed":19},"changesSpent":10,"changesMetered":"bucket","changesLimit":10,"bucket":{"usedStart":0,"usedEnd":10,"limit":10},"stop":"limit","liveness":"not-requested"}
```

**Change cost:** 19 buys for **10 Changes**, `0 → 10` of 10. The Bucket's own counter
is the ground truth: nine `changed` replies moved nothing and metered nothing, and
eight of those were the exact `ip:port` the previous buy delivered. The run stopped on
`limit` when the Allowance ran out; the 20-buy cap was not reached.

**Verdict: the hypothesis is not supported.** A fresh Root does not start returning
duplicates as the Bucket depletes. The duplicate rate is flat across the bands
(first 0.50, middle 0.40, last 0.50), every repeat was the exit the previous buy had
just delivered (8 same `ip:port`, 1 new port on the same IP), and every **metered**
Change returned a distinct address: 10 Changes, 10 distinct IPs, 0 refusals. Tuxler
answers a request inside an unchanged Bucket state with the exit already issued and
does not charge for it; the request that finally moves is charged and always returned
a new IP. A duplicate is therefore an artifact of asking again without the Bucket
moving, not evidence that the address is exhausted.

**Consequence for the saturation rule:** key the strike on metered Changes, or on the
Bucket counter, not on duplicate replies. The longest unmetered repeat streak while
supply was healthy was 2 (buys 1–3: distinct, repeat, repeat), one short of the default
`K = 3`; counting an unmetered repeat as an empty purchase would have marked a
productive Bucket saturated on its third buy even though the next metered buy
delivered a new address.

**Adopted for the runner (ticket 03):** `K = 3` consecutive **metered empty** purchases
and a five-minute cooldown, both in `src/supply.ts`. An empty purchase is a metered
Change that returned no unique live Exit (duplicate held by a live owner, registry
shadow, dead on probe, or `incomplete`). A repeat-by-IP is an unmoved request: it is
retried after the paying Bucket's quiet window, spends no Change and never strikes.
The rules above and this implementation agree, so no contradiction is recorded.

**Not measured:** the `--liveness` arm did not run. The run ended on `limit`, so no
repeat exit was still held to probe; the arm spends no Change by construction and
reports skipped, not failed, for an unusable endpoint or a non-repeating latest exit.


## 14. Live slot with growth and saturation (2026-12-07)

One real Slot on a GitHub-hosted runner's fresh egress, with no pool connection so
production state was untouched. The workflow ran:

```
node --import tsx scripts/runner.mts --roots 3 --branch 2 --country US --hold 5
```

with `EXIT_PROBE_INTERVAL_MS=20000`. The fresh Bucket read `0/10`. Verbatim lines
(the event stream is trimmed to the ones this measurement uses):

```
egress ip 134.33.81.174 · tier unknown · used 0/10
bucket allowance: 10 change(s)
root 1/3: 2 ready, 2 leasable, 4 changes
root 2/3: 3 ready, 3 leasable, 3 changes
root 3/3: 3 ready, 3 leasable, 4 changes
forest: 8 leasable, 8 unique IPs, 11 changes
ip ledger: {"held":8,"duplicates":2,"takeovers":0}
probe: 8 probed, 8 ok, 0 definitive, 0 timeout, 0 endpoint
dead [root/2] silent: the relay did not answer the change within 30000 ms
ready [root/2] 72.79.123.29 United States/Newark
refill: new root tree 0 ready, 0 leasable, 3 changes
ready [root/3] 67.184.14.34 United States/Naperville
ready [root/4] 99.119.38.253 United States/Crestwood
hold: 13 ready
probe: 13 probed, 7 ok, 6 definitive, 0 timeout, 0 endpoint
probe: 15 probed, 7 ok, 8 definitive, 1 timeout, 0 endpoint · 6 retired
hold: 9 ready
probe: 9 probed, 6 ok, 3 definitive, 0 timeout, 0 endpoint · 2 retired
probe: 7 probed, 5 ok, 2 definitive, 0 timeout, 0 endpoint · 1 retired
probe: 6 probed, 2 ok, 3 definitive, 1 timeout, 0 endpoint · endpoint outage, nothing retired · 1 retired
{"reason":"hold-complete","egressIp":"134.33.81.174","tier":"unknown","uniqueIps":5,"leasable":5,"changesSpent":32}
```

**What it shows:**

- **Duplicates are refused, not handed out.** The build met two duplicate replies on
  Child changes and refused them; the IP ledger ended the build with 8 unique held
  addresses.
- **A silent change is charged and retried.** Child `root/2` got no reply for 30 s;
  the attempt was charged, the session was re-dialled, and the next reply delivered
  `72.79.123.29`. The review's silence rule is the observed behaviour, not a guess.
- **Home saturation stops Root growth, per-Root supply keeps filling.** One refill
  pass bought a whole Root tree and got **0 ready for 3 Changes**: three metered
  replies, each an address already held. That is `K = 3` metered-empty strikes on
  the home Bucket, so no further `refill: new root tree` line appears. Root Buckets
  kept growing Children in the same period (`hold: 13 ready`), which is the
  independence the rule is for.
- **Deaths are replaced, then the slot ends on time.** Probe sweeps retired 6, 2, 1
  and 1 exits; replacements kept 5 exits leasable until `hold-complete`.

**Cost:** 32 Changes across the home and exit Buckets over ~7.8 minutes. The run is
one egress and one sample; the 6-definitive sweep mixes genuine exit churn with
endpoint flakiness, and is not a lifetime measurement. It is evidence that the
refill, duplicate and saturation paths operate against the real relay.

## 15. Live rotation onto a fresh Bucket (2026-12-07)

One rotation chain and one cadence arm on GitHub-hosted runners' fresh egress, with
no pool connection so production state was untouched. The temporary workflow ran:

```
node --import tsx scripts/runner.mts --roots 3 --branch 2 --country US --hold 10
```

with `EXIT_PROBE_INTERVAL_MS=30000` and `TUXPOOL_ROTATE_BELOW=250`. The threshold is
above the maximum forest (20 roots × 11 exits), so the documented "rotate whenever
the runner's own Bucket is dry" meaning applies regardless of pool size. The chain
was dispatched with `cycle=1, maxCycles=2` at code commit `b92b0cf1`, and its
Recycle step dispatched cycle 2 with the same commit.

Cycle 1 ([run 47885236184](https://github.com/nkverse/tuxpool/actions/runs/47885236184)):

```
egress ip 3.42.157.120 · tier unknown · used 0/10
bucket allowance: 10 change(s)
rotate: own Bucket exhausted, 16 leasable under 250, recycling for a fresh egress IP
{"reason":"budget-exhausted","egressIp":"3.42.157.120","tier":"unknown","uniqueIps":16,"leasable":16,"changesSpent":23}
re-dispatched slot as cycle 2
```

Cycle 2 ([run 47886167297](https://github.com/nkverse/tuxpool/actions/runs/47886167297)):

```
egress ip 13.71.232.144 · tier unknown · used 0/10
bucket allowance: 10 change(s)
rotate: own Bucket exhausted, 15 leasable under 250, recycling for a fresh egress IP
{"reason":"budget-exhausted","egressIp":"13.71.232.144","tier":"unknown","uniqueIps":15,"leasable":15,"changesSpent":25}
```

The cadence arm ([run 47887505548](https://github.com/nkverse/tuxpool/actions/runs/47887505548))
ran the same workflow with `TUXPOOL_ROTATE_BELOW=1` and `--hold 3` on egress
`134.33.81.170` (fresh `0/10`), so the dry Bucket kept holding instead of rotating:

```
2026-12-07T18:12:24.1274997Z probe: 3 probed, 3 ok, 0 definitive, 0 timeout, 0 endpoint
2026-12-07T18:13:50.7633991Z probe: 5 probed, 4 ok, 1 definitive, 0 timeout, 0 endpoint
2026-12-07T18:14:23.4187988Z probe: 5 probed, 3 ok, 2 definitive, 0 timeout, 0 endpoint · 1 retired
2026-12-07T18:14:55.8864097Z probe: 4 probed, 3 ok, 1 definitive, 0 timeout, 0 endpoint · 1 retired
```

**What it shows:**

- **Rotation is early and real.** Both Cycles ended at the first dry tick, about
  2 m 40 s into a 10-minute hold (cycle 1: hold 18:01:03 → rotate 18:03:43; cycle 2:
  18:06:53 → 18:09:30). Each read its own Bucket as `exhausted` with a pool of 16 and
  15 leasable Exits, far under the 250 threshold, and ended `budget-exhausted` with
  `recycle: true`.
- **The re-dispatch works and lands on a fresh Bucket.** The Recycle step printed
  `re-dispatched slot as cycle 2` at 18:03:48, five seconds after rotation, and the
  new runner opened on `13.71.232.144` with `used 0/10` and `10 change(s)`. The new
  IP is different from the rotated one, so this is a fresh Bucket rather than a
  reused spent address; no `egress-ip-reused` exit occurred.
- **The 30-second probe cadence holds.** In the cadence arm the last two sweeps are
  32.7 s and 32.4 s apart. The 86.6 s gap between the first two is a refill pass
  buying Roots between sweeps: a probe sweep is followed by `refill()` in the same
  tick, and the next sweep starts only once the pass ends. The same reason explains
  why the rotating Cycles each log one sweep (rotation fires on the first dry tick,
  before a second sweep can happen), so the cadence is measured here, where the dry
  Bucket holds.
- **The counter is total spend, not the threshold.** Cycle 1 spent 23 Changes and
  cycle 2 spent 25, including the Roots and Children bought before the home Bucket
  emptied.

**Contradiction found by the first run:** `scripts/runner.mts` wrote `recycle=true`
while `slot.yml` compared `recycle == 'yes'`, so the first rotation ([run
47884363907](https://github.com/nkverse/tuxpool/actions/runs/47884363907), commit
`532398b9`) ended `success` with `rotate: own Bucket exhausted, 13 leasable under
250` and its Recycle step **skipped**: no Slot had ever re-dispatched. That
contradicts the spec's "the workflow already re-dispatches on `recycle=yes`". Commit
`b92b0cf1` writes `yes`/`no` and adds a test that reads the workflow's literal and
the runner's output together; the chain above is the run after that fix.

**Cost:** 23 + 25 Changes for the chain, 11 for the cadence arm, and 29 for the run
that exposed the mismatch: 88 Changes, each Bucket being a fresh egress with 10
Changes/day. The chain is one sample on one pair of addresses; it is evidence that
rotation, re-dispatch and the fresh-Bucket reading operate against the real relay,
not a rate measurement.

## 16. Dialling a runner-held exit from the operator's machine (2026-12-07)

The gate for the Gateway feature: can an exit a live runner is holding be dialled
from this laptop, and does traffic through it egress from the exit's own address?
`npm run probe:exit-dial` reads `GET /v1/snapshot` with the pool token, selects one
live exit carrying `relayHost`, `port` and a `via` chain, dials that lineage
root-first with `dialThrough`, and asks `http://ipwho.is/` for the caller's address
through the tunnel. It spends no Changes.

The pool was live throughout. Cycle 1 of the slot
([run 47930105785](https://github.com/nkverse/tuxpool/actions/runs/47930105785))
held 13–23 leasable exits; after its rotation at 22:14 UTC, cycle 2
([run 47931803649](https://github.com/nkverse/tuxpool/actions/runs/47931803649))
took over the same `slot-0`.

Snapshot fields at 22:12 UTC, filtered to `live=true` (`lastProbeAgo` and `expiresIn`
are relative to the snapshot's own `now`):

```
98.34.213.41 server132.ipsharkk.com:32512 live=true probeOk=true lastProbeAgo=26s expiresIn=34s via=0 seenAgo=18s
172.58.255.21 server146.ipsharkk.com:30456 live=true probeOk=true lastProbeAgo=26s expiresIn=34s via=0 seenAgo=18s
140.177.209.140 server97.ipsharkk.com:32452 live=true probeOk=true lastProbeAgo=26s expiresIn=34s via=0 seenAgo=18s
98.196.170.143 server75.ipsharkk.com:30612 live=true probeOk=true lastProbeAgo=25s expiresIn=35s via=0 seenAgo=18s
174.101.230.253 server78.ipsharkk.com:32476 live=true probeOk=true lastProbeAgo=23s expiresIn=37s via=0 seenAgo=18s
35.146.139.158 server37.ipsharkk.com:30856 live=true probeOk=true lastProbeAgo=25s expiresIn=35s via=1 seenAgo=18s
70.236.174.91 server37.ipsharkk.com:31112 live=true probeOk=true lastProbeAgo=23s expiresIn=37s via=1 seenAgo=18s
96.239.25.227 server33.ipsharkk.com:32788 live=true probeOk=true lastProbeAgo=23s expiresIn=37s via=1 seenAgo=18s
```

The runner's own sweep in the same window dialled through those exits successfully:

```
2026-12-07T22:12:33.0366613Z probe: 23 probed, 10 ok, 13 definitive, 0 timeout, 0 endpoint · 11 retired
2026-12-07T22:13:12.3375267Z probe: 15 probed, 8 ok, 7 definitive, 0 timeout, 0 endpoint · 2 retired
```

The probe from this laptop, at 22:13 UTC:

```
exit: 35.146.139.158 (relay server37.ipsharkk.com:30856)
lineage: server75.ipsharkk.com:30612 -> server37.ipsharkk.com:30856
probe: http://ipwho.is:80/
own address: 160.179.231.254
echoed ip: (none)
elapsed: 268 ms
probe-tunnel: tunnel closed before the probe answered
exit=4
```

A second sample on a fresh cycle, at 22:16 UTC:

```
snapshot now 2026-12-07T22:16:36.582Z leasable 5 exits 5
73.245.200.212 server42.ipsharkk.com:31716 live=true probeOk=true lastProbeAgo=57s via=1
```

```
exit: 73.245.200.212 (relay server42.ipsharkk.com:31716)
lineage: server42.ipsharkk.com:31972 -> server42.ipsharkk.com:31716
probe: http://ipwho.is:80/
own address: 160.179.231.254
echoed ip: (none)
elapsed: 271 ms
probe-tunnel: tunnel closed before the probe answered
exit=4
```

Every live exit in the first window, root or child, answered the same way:

```
-- 98.34.213.41 server132.ipsharkk.com:32512 via []
direct  => tunnel  tunnel closed before the probe answered 282ms
-- 172.58.255.21 server146.ipsharkk.com:30456 via []
direct  => tunnel  tunnel read: read ECONNRESET 269ms
-- 140.177.209.140 server97.ipsharkk.com:32452 via []
direct  => tunnel  tunnel closed before the probe answered 275ms
-- 98.196.170.143 server75.ipsharkk.com:30612 via []
direct  => tunnel  tunnel read: read ECONNRESET 278ms
-- 174.101.230.253 server78.ipsharkk.com:32476 via []
direct  => tunnel  tunnel read: read ECONNRESET 282ms
-- 35.146.139.158 server37.ipsharkk.com:30856 via [{"host":"server75.ipsharkk.com","port":30612}]
direct  => tunnel  tunnel read: read ECONNRESET 270ms
parent  => tunnel  tunnel read: read ECONNRESET 283ms
chain   => tunnel  tunnel read: read ECONNRESET 273ms
-- 70.236.174.91 server37.ipsharkk.com:31112 via [{"host":"server78.ipsharkk.com","port":32476}]
direct  => tunnel  tunnel read: read ECONNRESET 273ms
parent  => tunnel  tunnel read: read ECONNRESET 280ms
chain   => tunnel  tunnel read: read ECONNRESET 266ms
-- 96.239.25.227 server33.ipsharkk.com:32788 via [{"host":"server78.ipsharkk.com","port":32476}]
direct  => tunnel  tunnel read: read ECONNRESET 271ms
parent  => tunnel  tunnel read: read ECONNRESET 263ms
chain   => tunnel  tunnel read: read ECONNRESET 281ms
```

The refusal is not about the header: a raw TCP connection to an exit port is
closed after the same ~280 ms whether or not anything is sent.

```
connect server75.ipsharkk.com:30612; send header for example.com:80 after 999999ms
159ms connected
279ms closed
```

```
connect server75.ipsharkk.com:30612; send header for example.com:80 after 1000ms
162ms connected
291ms closed
1163ms wrote header
```

The second run had already been closed at 291 ms; its header write at 1163 ms went
to a dead socket, which is the same close the probe's own header saw.

Control: an exit this laptop opened itself, from its own account, dialled with the
same `dialThrough` and the same probe endpoint, works on the first try.

```
change: changed
own-exit: 154.162.58.217 -> server113.ipsharkk.com:30132
own-exit probe: ok ip=154.162.58.217 detail= 1125ms
```

The no-live path, at 22:14 UTC between the two cycles when the pool held nothing:

```
no-live-exit: the snapshot holds no exits
exit=3
```

**What it shows:**

- **FAIL: an exit a runner holds is not dialable from this machine.** Eight live
  exits across two snapshots (five roots dialled directly and three children
  dialled through their `via` chain) accepted TCP and were closed 263–283 ms
  later. No echo came back, so none egressed from the exit's address.
- **The protocol, the framing and the code are not the failure.** The runner's own
  sweep dialled the same exits successfully in the same window, and an exit this
  laptop opened itself echoed its own address in 1125 ms using the same dial and
  probe. The variable that changed is which machine opened the session.
- **The shape of the refusal points at source-address binding.** The relay
  accepted the TCP connection and closed it after a fixed ~280 ms, with or
  without a header. A port that only closed on a bad target would have stayed open
  for the no-data case. This is consistent with an exit port being usable only by
  the client address that opened the session, not with an exhausted exit.
- **Zero exits is a named refusal, not a hang.** With the pool empty the script
  printed `no-live-exit: the snapshot holds no exits` and exited 3, and the unit
  test drives that path against a local snapshot.

**Consequence:** the Gateway's premise (a local process dialling runner-held exits
on the operator's behalf) does not hold. The spec's own rule applies: the gate
failed, so the spec is rewritten rather than patched. The viable shapes are the
ones where the machine that serves a consumer is also the machine that opened the
session, or where a runner sells the exit from inside its own session.

**Cost:** at most 2 home Changes: the control exit spent one, and the second login
of the same bucket returned the same address `154.162.58.217`, which the relay does
not meter as a new Change. The probe itself spends none.

## 17. Hosting ban on GitHub-hosted runner egress (2026-12-17)

GitHub-hosted slots started failing mid-session while the control channel stayed
healthy. Diagnostic run [50156990867](https://github.com/nkverse/tuxpool/actions/runs/50156990867)
on `ticket/diag-runner-exit` captured the cause:

```
egress before/with-session/after-change: 172.210.61.211 (ipwho.is, api.ipify.org, ifconfig.me)
session: server58.ipsharkk.com · outcome IP_CHANGED_SUCCESSFULLY 172.59.219.104:32148
frames: ... USER_AGENT, BANNED_IP_HOSTING, YOUR_IP(172.210.61.211)
initial tunnel 32752: closed in 24 ms
raw no-send on exit port: still open after 2000 ms
changed exit: ipwho.is:80 and example.com:80 closed with 0 bytes, including delayed retries
```

The same checked-out code from this laptop on residential egress answered HTTP 200
through its exit and echoed the exit IP, with `UNBANNED_IP_HOSTING` instead.

**Verdict:** Tuxler classifies GitHub-hosted runner egress as hosting. The control
channel and IP changes still work, but exit traffic is blocked once bytes are sent.
Residential or self-hosted egress is required for working exits.

**Consequence:** the session fails with `hosting-banned` on `BANNED_IP_HOSTING`;
bucket reading, the tree and the runner surface that named refusal, stop the slot
without recycling, and spend no change on the banned egress.

## 18. Stage 1 proxy sweep: free-list egress through Tuxler (2026-12-21)

Login-only sweep through stormsia's free proxy list, run locally with
`node --env-file-if-exists=../../.env --import tsx scripts/probe-sweep.mts --limit 30`
from worktree `ticket/egress-proxy`. Each candidate is one Tuxler login with the
session dialing Tuxler directly through the candidate proxy (`TUXLER_PROXY`
transport); **0 Tuxler changes** are spent.

Direct residential `probe:ban` on the same day showed Tuxler currently sends no
positive hosting frame at all:

```
state=connected handshake=1686 ms clientIp=41.142.173.169
frames: ACCOUNT_INFO CONNECT_LIST IPLIST IP_SHARING_STATE I_AM_ALIVE LIMITS_INFO
        LOGIN_FINISHED MAC_VERSION_PORT_BLOCK MAKE_SECOND_CONNECTION
        MAKE_TEST_ME_MAGIC PREMIUM_INFO REPORT_POLICY RESET_INFO TIMEVAL
        USER_AGENT YOUR_IP
```

There is no `UNBANNED_IP_HOSTING` in a residential login; only a hosting egress gets
a verdict (`BANNED_IP_HOSTING`, §17). Therefore Stage 1 passes a candidate when
login and account frames arrive, no `BANNED_IP_HOSTING` arrives through a 250 ms
settle window after `YOUR_IP`, and `YOUR_IP` equals the feed's advertised `out_ip`.
(The first Stage 2 dispatch, §19, showed the feed's `out_ip` is stale for some
multi-exit proxies and that many high-uptime rows carry real proxy credentials, so
the rule now compares `YOUR_IP` against the runner's own direct egress IP and uses
real `auth_user`/`auth_pass` rows silently; the log below records the earlier rule.)

An earlier 30-candidate sweep under the original strict `UNBANNED_IP_HOSTING`
rule recorded 6 full logins with matching `YOUR_IP` and no ban (e.g. Korea Telecom
`socks5://183.106.215.208:1080` → `59.24.42.101`), 1 `BANNED_IP_HOSTING` (Datacamp
`socks5://65.21.252.66:10805`), 23 proxy CONNECT/timeout errors and 0
`UNBANNED_IP_HOSTING` frames. Re-run with the settled pass rule:

```
sweep: feed=https://raw.githubusercontent.com/stormsia/proxy-list/main/data/proxies.json rows=714 selected=30 limit=30
sweep 1/30 socks5://5.255.109.35:1080 country=NL asn="The Infrastructure Group B.V." class=consumer uptime=77.0 rtt=13187ms verdict=error observed=? expected=5.255.109.35 ok=no ms=3997 detail="proxy socks5://5.255.109.35:1080 CONNECT server1.ipsharkk.com:29990 failed: SOCKS5 CONNECT refused: TTL expired"
sweep 2/30 socks5://171.253.93.203:1080 country=VN asn="Viettel Group" class=consumer uptime=75.8 rtt=8669ms verdict=error observed=? expected=116.96.43.233 ok=no ms=15000 detail="connect to 171.253.93.203:1080 timed out"
sweep 3/30 http://72.56.73.23:80 country=NL asn="SPRINTLINK" class=consumer uptime=97.1 rtt=634ms verdict=error observed=? expected=72.56.73.23 ok=no ms=3457 detail="proxy http://72.56.73.23:80 CONNECT server1.ipsharkk.com:29990 failed: HTTP proxy CONNECT refused with status 503"
sweep 4/30 socks5://171.253.88.221:1088 country=VN asn="FPT Telecom Company" class=consumer uptime=63.8 rtt=15552ms verdict=mismatch observed=116.96.43.233 expected=58.186.113.25 ok=no ms=27464 detail="YOUR_IP 116.96.43.233 does not equal advertised out_ip 58.186.113.25"
sweep 5/30 socks5://65.21.252.66:10805 country=US asn="Datacamp Limited" class=consumer uptime=62.5 rtt=2727ms verdict=no-verdict observed=? expected=149.40.50.106 ok=no ms=49418 detail="no login/account/YOUR_IP without BANNED_IP_HOSTING within 12000 ms (frames: CONNECT_LIST,MAKE_TEST_ME_MAGIC,MAKE_SECOND_CONNECTION,LOGIN_FINISHED,ACCOUNT_INFO,LIMITS_INFO,PREMIUM_INFO,RESET_INFO)"
sweep 6/30 http://64.188.29.191:8080 country=US asn="MADGEN-01" class=consumer uptime=94.8 rtt=973ms verdict=error observed=? expected=64.188.29.191 ok=no ms=350 detail="proxy http://64.188.29.191:8080 CONNECT server1.ipsharkk.com:29990 failed: HTTP proxy CONNECT refused with status 400"
sweep 7/30 socks5://121.169.46.116:1090 country=KR asn="Korea Telecom" class=consumer uptime=61.7 rtt=2461ms verdict=unbanned observed=121.169.46.116 expected=121.169.46.116 ok=yes ms=12254
winner: socks5://121.169.46.116:1090
```

**What it shows:**

- Free residential-looking proxies can complete a full Tuxler login as the runner's
  egress: candidate 7 logged in through `socks5://121.169.46.116:1090`, and Tuxler's
  `YOUR_IP` was the proxy's advertised `121.169.46.116`.
- The login-only pass gate catches leaks and bans: candidate 4 was rejected because
  `YOUR_IP` (`116.96.43.233`) did not match the feed's advertised `out_ip`
  (`58.186.113.25`); candidate 5 (Datacamp) was a hosting/cloud ASN and did not
  yield a clean login; candidate 3 (`http://72.56.73.23:80`) refused `CONNECT` to
  Tuxler port 29990 with HTTP 503.
- The sorted candidate list ranked consumer-looking ASNs first, sampled SOCKS5 and
  HTTP CONNECT (2:1), and stopped at the first pass after 7 of 30 candidates.
- Cost: **0 Tuxler changes**. Stage 2 (`live-slot.yml` production-shaped run) is
  recorded in §19.

## 19. Stage 2 GitHub-hosted proxy sweep and slot run (2026-12-21)

Production-shaped dispatch on `ticket/egress-proxy`:

```bash
gh workflow run live-slot.yml --ref ticket/egress-proxy \
  -f roots=3 -f branch=2 -f holdMinutes=10 -f maxCycles=2
```

The first run, [50859822446](https://github.com/nkverse/tuxpool/actions/runs/50859822446)
(commit `df7f49d1`), failed at `Select egress proxy` after 30 candidates and spent
**0 Tuxler changes** (no slot runner started). Verbatim excerpt:

```
sweep: feed=https://raw.githubusercontent.com/stormsia/proxy-list/main/data/proxies.json rows=622 selected=30 limit=30
sweep 1/30 socks5://171.253.93.203:1083 country=VN asn="Viettel Group" class=consumer uptime=100.0 rtt=4484ms verdict=mismatch observed=42.112.99.189 expected=171.224.214.93 ok=no ms=25222 detail="YOUR_IP 42.112.99.189 does not equal advertised out_ip 171.224.214.93"
sweep 2/30 socks5://145.220.227.14:3128 country=NL asn="SURF B.V." class=consumer uptime=100.0 rtt=6321ms verdict=error observed=? expected=145.220.227.14 ok=no ms=20338 detail="control socket closed"
sweep 7/30 socks5://216.132.114.27:62000 country=US asn="GTT Communications Inc." class=consumer uptime=97.2 rtt=1222ms verdict=error observed=? expected=216.132.114.27 ok=no ms=70 detail="proxy socks5://216.132.114.27:62000 CONNECT server1.ipsharkk.com:29990 failed: SOCKS5 proxy requires username/password, but the URL has none"
sweep 20/30 socks5://65.21.252.66:10805 country=US asn="Datacamp Limited" class=consumer uptime=59.1 rtt=5582ms verdict=error observed=? expected=149.40.50.106 ok=no ms=45084 detail="proxy socks5://65.21.252.66:10805 CONNECT server54.ipsharkk.com:30563 failed: SOCKS5 method choice timed out"
sweep 30/30 http://41.220.22.7:80 country=ZW asn="TELONE" class=consumer uptime=89.4 rtt=2127ms verdict=error observed=? expected=41.220.17.62 ok=no ms=522 detail="proxy http://41.220.22.7:80 CONNECT server1.ipsharkk.com:29990 failed: proxy closed the connection during HTTP CONNECT response"
sweep: no passing proxy after 30 candidate(s) (mismatch=1 error=29)
```

**What the failed run showed and changed:**

- Candidate 1 (`socks5://171.253.93.203:1083`, Viettel) completed a full Tuxler
  login through the GitHub runner with `YOUR_IP=42.112.99.189` and no
  `BANNED_IP_HOSTING`; it was rejected only because stormsia's advertised `out_ip`
  (`171.224.214.93`) was stale. The pass rule now fetches the runner's own direct
  egress IP once and requires `YOUR_IP != direct egress IP`, keeping `out_ip` as
  visibility only.
- Most high-uptime rows failed with `SOCKS5 proxy requires username/password, but
  the URL has none`: the feed now carries real `auth_user`/`auth_pass` credentials.
  Selection now sends them when `auth_pass` is non-empty, ignores the bogus
  country-name/`null`-password metadata rows, and never logs credentials (only the
  credential-free `protocol://host:port` label; the full URL goes silently to
  `$GITHUB_ENV`).
- Cost: **0 Tuxler changes**.

Local rerun of the fixed login-only sweep on the same day (still **0 Tuxler
changes**, credentials never printed):

```
sweep: direct egress ip=41.142.173.169
sweep: feed=https://raw.githubusercontent.com/stormsia/proxy-list/main/data/proxies.json rows=1528 selected=30 limit=30
sweep 1/30 socks5://216.132.114.27:62000 country=US asn="GTT Communications Inc." class=consumer uptime=97.2 rtt=15883ms verdict=banned observed=? expected=216.132.114.27 ok=no ms=4496 detail="the relay marked this egress IP as hosting (BANNED_IP_HOSTING); exit traffic is blocked"
sweep 2/30 socks5://66.80.2.252:62000 country=SG asn="GTT Communications Inc." class=consumer uptime=96.5 rtt=1490ms verdict=unbanned observed=66.80.2.252 expected=66.80.2.252 ok=yes ms=17518
winner: socks5://66.80.2.252:62000
```

The authenticated row (`socks5://216.132.114.27:62000`) now completed a Tuxler
login and returned the named `BANNED_IP_HOSTING` verdict instead of failing with
"requires username/password", and candidate 2 passed with `YOUR_IP=66.80.2.252`
different from the direct egress `41.142.173.169`.

The next dispatch, [50863869366](https://github.com/nkverse/tuxpool/actions/runs/50863869366)
(commit `8c6d2957`), swept and selected a proxy but the slot failed bucket read;
both cycles spent **0 Tuxler changes**:

```
sweep: direct egress ip=130.131.119.176
sweep: feed=https://raw.githubusercontent.com/stormsia/proxy-list/main/data/proxies.json rows=925 selected=30 limit=30
sweep 1/30 socks5://45.61.188.134:44499 country=US asn="PONYNET" class=consumer uptime=86.1 rtt=3081ms verdict=banned observed=? expected=2605:6404:18a:67b6:8c60:a76c:4dd8:cd75 ok=no ms=3925 detail="the relay marked this egress IP as hosting (BANNED_IP_HOSTING); exit traffic is blocked"
sweep 2/30 socks5://171.253.93.203:1080 country=VN asn="Viettel Group" class=consumer uptime=76.1 rtt=3752ms verdict=error observed=? expected=171.224.214.93 ok=no ms=15010 detail="connect to 171.253.93.203:1080 timed out"
sweep 3/30 http://64.188.29.191:8080 country=US asn="MADGEN-01" class=consumer uptime=94.8 rtt=805ms verdict=error observed=? expected=64.188.29.191 ok=no ms=107 detail="proxy http://64.188.29.191:8080 CONNECT server1.ipsharkk.com:29990 failed: HTTP proxy CONNECT refused with status 400"
sweep 4/30 socks5://171.253.93.203:1088 country=VN asn="Viettel Group" class=consumer uptime=65.7 rtt=3143ms verdict=unbanned observed=171.253.93.203 expected=117.7.83.190 ok=yes ms=37787 detail="feed out_ip 117.7.83.190 differs from observed 171.253.93.203 (accepted: YOUR_IP is not direct egress)"
selected proxy=socks5://171.253.93.203:1088 (exported TUXLER_PROXY)
runner config: branch=2 roots=3 holdMinutes=10 refillBudget=unset rotateBelow=250 probeIntervalMs=30000 proxy=socks5://171.253.93.203:1088
bucket read failed: connect to 171.253.93.203:1088 timed out
recycle=yes reason=bucket-unreadable egress_ip=unknown unique_ips=0 leasable=0 changes_spent=0
```

Its auto-recycled Cycle 2 ([run 50864270686](https://github.com/nkverse/tuxpool/actions/runs/50864270686))
re-swept (`direct egress ip=74.179.102.246`, rows=964), picked the same proxy at
4/30 after `ms=43307`, then failed `bucket read failed: proxy
socks5://171.253.93.203:1088 CONNECT server17.ipsharkk.com:31155 failed: SOCKS5
method choice timed out`, again `reason=bucket-unreadable`, 0 changes.

**What the failed slot run showed and changed:** the proxy passed one slow login
(38–43 s) but stalled on the runner's next connection. The sweep now rejects a
login slower than 30 s and, after a passing login, requires one fresh second
proxied connection to Tuxler's entry host before accepting the proxy; if that check
fails, the sweep continues to the next candidate.

Local rerun of the reliability-gated sweep on the same day (0 Tuxler changes;
credentials never printed):

```
sweep: direct egress ip=41.142.173.169
sweep: feed=https://raw.githubusercontent.com/stormsia/proxy-list/main/data/proxies.json rows=878 selected=30 limit=30
sweep 1/30 socks5://171.253.93.203:1080 country=VN asn="Viettel Group" class=consumer uptime=76.1 rtt=3752ms verdict=unbanned observed=171.253.88.221 expected=171.224.214.93 ok=yes ms=35443 detail="feed out_ip 171.224.214.93 differs from observed 171.253.88.221 (accepted: YOUR_IP is not direct egress)"
winner: socks5://171.253.93.203:1080
```

The login passed within the 30 s gate and the fresh second connection succeeded;
the `ms` shown is total probe time including that confirmation.

The next dispatch, [50869642753](https://github.com/nkverse/tuxpool/actions/runs/50869642753),
found no passing proxy in 30 candidates (`slow=4 error=24 no-verdict=2`, **0 changes
spent**); candidate 16 (`socks5://118.68.3.58:1080`) passed login but was rejected
by the fresh connection check (`connect to 118.68.3.58:1080 timed out`). The
stormsia feed refreshed shortly afterward (now 1094→1430 rows, with authenticated
GTT rows near the top), so Stage 2 was re-dispatched.

Cycle 1 of the successful chain, [50872624760](https://github.com/nkverse/tuxpool/actions/runs/50872624760)
(commit `1c2a6623`), swept and ran a full slot on proxy egress `103.14.164.30`:

```
sweep: direct egress ip=172.210.6.70
sweep: feed=https://raw.githubusercontent.com/stormsia/proxy-list/main/data/proxies.json rows=1430 selected=30 limit=30
sweep 1/30 socks5://216.132.114.27:62000 country=US asn="GTT Communications Inc." class=consumer uptime=97.2 rtt=1691ms verdict=banned observed=? expected=216.132.114.27 ok=no ms=3430 detail="the relay marked this egress IP as hosting (BANNED_IP_HOSTING); exit traffic is blocked"
sweep 2/30 socks5://103.14.164.30:42000 country=TH asn="AboveNet Communications Taiwan" class=consumer uptime=96.4 rtt=2960ms verdict=unbanned observed=103.14.164.30 expected=103.14.164.30 ok=yes ms=15439
selected proxy=socks5://103.14.164.30:42000 (exported TUXLER_PROXY)
runner config: branch=2 roots=3 holdMinutes=10 refillBudget=unset rotateBelow=250 probeIntervalMs=30000 proxy=socks5://103.14.164.30:42000
egress ip 103.14.164.30 · tier unknown · used 0/10
bucket allowance: 10 change(s)
root 1/3: 3 ready, 3 leasable, 4 changes
root 2/3: 3 ready, 3 leasable, 4 changes
root 3/3: 3 ready, 3 leasable, 4 changes
forest: 9 leasable, 9 unique IPs, 12 changes
hold: 9 ready
probe: 9 probed, 5 ok, 4 definitive, 0 timeout, 0 endpoint
...
hold: 18 ready
rotate: own Bucket exhausted, 18 leasable under 250, recycling for a fresh egress IP
recycle=yes
reason=budget-exhausted
egress_ip=103.14.164.30
unique_ips=18
leasable=18
changes_spent=28
```

The Recycle step re-dispatched Cycle 2, [50874088203](https://github.com/nkverse/tuxpool/actions/runs/50874088203),
which re-swept a different proxy and again reached a positive leasable count:

```
sweep: direct egress ip=20.80.93.209
sweep: feed=https://raw.githubusercontent.com/stormsia/proxy-list/main/data/proxies.json rows=1452 selected=30 limit=30
sweep 1/30 socks5://172.245.21.34:36253 country=US asn="Sky UK Limited" class=consumer uptime=100.0 rtt=1779ms verdict=unbanned observed=94.192.8.121 expected=94.192.8.121 ok=yes ms=6561
selected proxy=socks5://172.245.21.34:36253 (exported TUXLER_PROXY)
runner config: branch=2 roots=3 holdMinutes=10 refillBudget=unset rotateBelow=250 probeIntervalMs=30000 proxy=socks5://172.245.21.34:36253
egress ip 94.192.8.121 · tier unknown · used 0/10
bucket allowance: 10 change(s)
forest: 8 leasable, 8 unique IPs, 13 changes
hold: 8 ready
probe: 8 probed, 7 ok, 1 definitive, 1 timeout, 0 endpoint
...
probe: 6 probed, 6 ok, 0 definitive, 0 timeout, 0 endpoint
...
hold: 9 ready
rotate: own Bucket exhausted, 9 leasable under 250, recycling for a fresh egress IP
recycle=yes
reason=budget-exhausted
egress_ip=94.192.8.121
unique_ips=9
leasable=9
changes_spent=32
```

**What the Stage 2 chain shows:**

- **A GitHub-hosted runner got an unbanned bucket through a free proxy.**
  Cycle 1 selected `socks5://103.14.164.30:42000` at candidate 2/30 (candidate 1,
  GTT, returned `BANNED_IP_HOSTING`), then the scheduler opened the session with
  `egress ip 103.14.164.30`, `bucket allowance: 10 change(s)`, and spent it normally.
- **Real exit traffic worked end-to-end.** Cycle 1 built `9 leasable, 9 unique IPs`
  and its live probe reported `probe: 9 probed, 5 ok, 4 definitive, 0 timeout,
  0 endpoint`; the runs ended with `leasable=18` (Cycle 1) and `leasable=9`
  (Cycle 2). Cycle 2 briefly retired exits in two failed probe rounds, then
  refilled and recovered to `probe: 6 probed, 6 ok` and `leasable=9`, which is
  expected free-proxy/exit volatility rather than a hosting ban.
- **Both cycles re-swept and picked fresh proxies.** Cycle 1 used direct egress
  `172.210.6.70` and proxy egress `103.14.164.30`; Cycle 2 used direct egress
  `20.80.93.209` and proxy egress `94.192.8.121`. Every cycle's sweep
  logged the direct-egress comparison, never logged credentials, and exported
  `TUXLER_PROXY` into `$GITHUB_ENV`.
- **The reliability gate works.** The prior run rejected slow logins (`slow=4`)
  and a proxy that failed a fresh second connection (`candidate 16`), and the
  first failed cycle run in §19 (`50863869366`) showed the gate's motivating
  failure: a proxy that passed one slow login but could not carry the runner's
  bucket read.
- **Next gate (deferred):** durable rotation, paid/VPN egress, and the GCP
  login-only probe. Stage 1 and Stage 2 proof are complete on free proxies.


## 20. Allowance is a Pool-wide total, not a country quota (2026-12-21)

The free Tuxler account allows **10 Changes per Bucket**. Every Root adds its
own Bucket, and the home Bucket pays for new Roots. The Snapshot's per-Slot
`allowance` is the live total remaining across the home Bucket and every Root
Bucket, so the number exceeds 10 once Roots exist: it is not a
country-dependent Tuxler quota.

The production run on egress proxy `103.14.164.30` logged `used 0/10` at
connection and then reported `allowance=49` after its Root Buckets were added,
with **37 Changes spent**. The arithmetic is per-Bucket limits summed Pool-wide:
each Bucket contributes at most its own 10 Change allowance, and the reported
total is the live remainder across all of them. The cockpit labels the field
`Allowance (home + roots)` with a tooltip explaining that same Pool-wide total;
the computation changed neither before nor after this clarification.

## 21. Per-source live Exits and observed lifetime comparison (2026-12-23)

The free residential Exits work shipped on `main` at commit
`7465655fa53f3689fc5bb68999fba03013ed1b65`. `npm run deploy` built the web
workspace, passed the Astryx doctor on `dist` and deployed Worker `tuxpool-edge`
to `https://tuxpool-edge.vonii.workers.dev`. Verbatim tail:

```
Uploaded tuxpool-edge (12.10 sec)
Deployed tuxpool-edge triggers (1.43 sec)
  https://tuxpool-edge.vonii.workers.dev
Current Version ID: 5c9ab054-15ae-4a76-9522-4e1206a2f941
```

`npm run prod:check` passed 17 checks against the deployed Worker, including
schema 9, exit source labels, `proxyHealth.bySource` lifetime stats,
credential-free Snapshot and candidate responses, and candidate auth refusals.
Relevant verbatim lines:

```
ok 9 - the cookie reads /v1/snapshot at protocol 1, schema 9, with config and repo
ok 10 - Snapshot exits and leases carry valid source labels and feed shapes
ok 11 - Snapshot proxyHealth.bySource covers tuxler and p2p-residential with lifetime stats
ok 12 - Snapshot exits and proxyHealth expose no credentials and leases omit password
ok 13 - unauthenticated candidate requests return 401 without credentials
ok 14 - a UI session cookie is refused (403) by exit-fill candidates without credentials
ok 15 - a UI session cookie is accepted by /v1/proxy-candidates as documented
prod:check passed 17 check(s) against https://tuxpool-edge.vonii.workers.dev
```

For the live measurement, the pre-deploy Slot run was stopped and the Pool
`start` command started production `slot.yml` run `51371669113` on `main` at
commit `7465655f`. The Slot used the default exit-fill budget (5-minute time
box, concurrency 8, no fixed cap) and held from about `15:47:34Z` to
`16:17:34Z`. The production Snapshot at `2026-12-23T15:57:39.704Z` had 60
Exits (48 `p2p-residential`, 12 `tuxler`), 49 leasable, `changesSpent=41` and
`allowance=27`. Verbatim count and per-source blocks:

```
  "counts": {
    "exits": 60,
    "uniqueIps": 60,
    "leasable": 49,
    "demand": 0,
    "slots": 2,
    "connectedSlots": 1,
    "leased": 0,
    "leaseErrors": 0,
    "duplicatesRemoved": 57,
    "leasesIssued": 33,
    "leasesExpiredWhileHeld": 0,
    "leasesEndedByDemandReduction": 0,
    "leasesEndedByLoss": 4,
    "leasesReleased": 29
  },
```

```
    "bySource": {
      "tuxler": {
        "live": 1,
        "averageLifetimeMs": 185455,
        "lifetimeSamples": 36
      },
      "p2p-residential": {
        "live": 48,
        "averageLifetimeMs": 223008,
        "lifetimeSamples": 15
      }
    },
```

The Cockpit read at about `15:57:17Z` showed the same lifetime averages and
sample counts, with Tuxler live 2 rather than 1 because the live count varies
between snapshots. Verbatim summary, source rows, row count and filter count
from the Cockpit DOM check:

```
"summary": "Exits 60 Unique IPs 60 Leasable 50 Connected slots 1 Changes spent 41 Allowance left 27 Duplicates removed 57 Tuxler live 2 avg lifetime 3m 5s 36 samples P2P residential live 48 avg lifetime 3m 43s 15 samples",
"sourceRows": {
  "tuxler": "Tuxler\nlive 2\navg lifetime 3m 5s\n36 samples",
  "p2p-residential": "P2P residential\nlive 48\navg lifetime 3m 43s\n15 samples"
},
"rowCount": "60",
"sourceFilterCount": "\"0\"",
```

The exit table carried source tags for both sources in the same read: `tuxler`
on Tuxler Exits and `p2p-residentialproxyscrape` on P2P residential Exits
(tag `p2p-residential` with feed attribution `proxyscrape`), across all 60 rows
(`rowCount` 60), with no source filter control (`sourceFilterCount` `0`).

**What it shows:**

- **The deploy and production check are green.** Worker version
  `5c9ab054-15ae-4a76-9522-4e1206a2f941` serves schema 9 with source-labeled
  Exits, per-source lifetime stats, credential-free Snapshot and candidate
  responses, and refused unauthenticated and UI-session candidate requests.
- **Both sources are live and leasable together.** The Snapshot counts 60
  Exits (48 P2P residential, 12 Tuxler) and 49 leasable, with
  `changesSpent=41` and `allowance=27`, so P2P residential Exits add leasable
  supply without spending Tuxler Changes.
- **The hypothesis is preliminarily confirmed in this sample.** P2P residential
  average observed lifetime is `223008` ms (3m 43s) against Tuxler `185455` ms
  (3m 5s), about 38 seconds or 20 percent longer. The operator's hypothesis
  that P2P residential Exits live longer than Tuxler Exits is supported for
  this sample. The sample is small (15 P2P lifetime samples against 36 Tuxler
  samples) and comes from one Slot and one Cycle, so it is a preliminary
  confirmation, not a rate measurement.
- **Live counts vary between snapshots.** The Cockpit read at about `15:57:17Z`
  showed Tuxler live 2 and leasable 50 while the Snapshot at
  `15:57:39.704Z` showed Tuxler live 1 and leasable 49; averages and sample
  counts matched, so the difference is ordinary churn rather than a reporting
  mismatch.

**Cost and caveats:** 41 Tuxler Changes spent and 27 allowance left across the
home and Root Buckets for the run; P2P residential exit-fill costs no Tuxler
Changes. One Slot and one Cycle, default 5-minute exit-fill time box at
concurrency 8, one Snapshot and one Cockpit read; observed average lifetime is
born-to-died evidence from proxy memory, not a controlled rate measurement.

## 22. Demand-driven live slot on a pre-spent bucket (2026-12-23)

Acceptance experiment for demand-driven-pool tickets 08 and 09. A login-only
sweep selected a same-day partially spent egress (`socks5://98.181.137.83:4145`,
candidate 89/150, 0 Tuxler changes): the bucket started at `used 3/10` with
`reset 2026-12-24T13:28:06.000Z`. The slot runner then ran locally without a
Pool or relay connection, with the spent-bucket gate relaxation and
demand-driven growth on, demand forced above the minimal floor, and the
`branch=2`, `roots=3` production shape:

```bash
TUXPOOL_ALLOW_PARTIALLY_SPENT_BUCKET=true \
TUXPOOL_DEMAND_DRIVEN_GROWTH=true \
TUXPOOL_BRANCH_FLOOR=0 \
TUXPOOL_FORCED_DEMAND=9 \
EXIT_PROBE_INTERVAL_MS=15000 \
TUXPOOL_ROTATE_BELOW=0 \
node --import tsx scripts/runner.mts --roots 3 --branch 2 --country US --hold 4
```

Verbatim excerpt from the run log:

```
runner config: branch=2 roots=3 holdMinutes=4 refillBudget=unset rotateBelow=0 probeIntervalMs=15000 proxy=socks5://98.181.137.83:4145 allowPartiallySpentBucket=on branchFloor=0 demandDrivenGrowth=on forcedDemand=9 exitFillTimeBoxMs=unset exitFillConcurrency=unset
egress ip 98.181.137.83 · tier unknown · used 3/10 · reset 2026-12-24T13:28:06.000Z
bucket allowance: 7 change(s)
root 1/1: 1 ready, 1 leasable, 1 changes
refill: new root tree 1 ready, 1 leasable, 1 changes
refill: new root tree 1 ready, 1 leasable, 2 changes
refill: new root tree 1 ready, 1 leasable, 1 changes
refill: new root tree 1 ready, 1 leasable, 1 changes
refused [root] probe tunnel: tunnel closed before the echo answered
refill: new root tree 0 ready, 0 leasable, 1 changes
forest: 11 leasable, 11 unique IPs, 7 changes
ip ledger: {"held":11,"duplicates":2,"takeovers":0}
hold: 11 ready
probe: 11 probed, 8 ok, 3 definitive, 0 timeout, 0 endpoint
probe: 13 probed, 8 ok, 5 definitive, 0 timeout, 0 endpoint · 3 retired
dead [root/2] silent: the relay did not answer the change within 30000 ms
hold: 13 ready
probe: 13 probed, 8 ok, 5 definitive, 0 timeout, 0 endpoint · 2 retired
bucket-day: {"bucket":"98.181.137.83","day":"2026-12-24","changesSpent":7,"exitsAcquired":5}
{
  "reason": "hold-complete",
  "egressIp": "98.181.137.83",
  "used": 3,
  "limit": 10,
  "resetAt": "2026-12-24T13:28:06.000Z",
  "uniqueIps": 13,
  "leasable": 13,
  "changesSpent": 23
}
```

A post-run login-only probe through the same egress (0 changes) read the bucket
at `10/10` with the same `RESET_INFO 2026-12-24T08:28:06-05:00`
(`2026-12-24T13:28:06Z`) and `clientIp=98.181.137.83`.

**What it shows:**

- **The spent-bucket gate relaxation admits a pre-spent same-day bucket and
  stops at its remaining allowance.** Start state `used 3/10`, allowance
  `7 change(s)`; the home bucket spent exactly 7 changes (`3 -> 10`) and the
  relay reset instant did not move from start to finish.
- **Demand forced above the floor built a working forest on that bucket.** The
  minimal floor was one root (`branchFloor=0`); with `forcedDemand=9` the slot
  grew to `forest: 11 leasable, 11 unique IPs, 7 changes`, then held
  `13 leasable, 13 unique IPs` with `hold-complete`.
- **Probe-healthy leasable exits existed beyond the floor.** The hold probes
  reported `11 probed, 8 ok, 3 definitive` and a later round `13 probed, 8 ok,
  5 definitive`; 8 probe-healthy exits is above the 1-root floor. The
  definitive failures and the one refused root purchase (a later refill built
  a replacement root) are recorded in the log, as are two duplicate IPs
  shadowed by the ledger.
- **The experiment is safe for the gate relaxation.** A reused bucket yielded a
  working, probe-healthy forest beyond the floor; no hosting ban or account
  refusal appeared. Ticket 08 concludes safe, so ticket 09 may default
  `allowPartiallySpentBucket` on after its comparison.

**Cost:** 23 Tuxler changes spent across the home and root buckets (7 home,
16 child-bucket changes), plus 0 changes for the login-only selection and
post-run check.

## 23. Demand-driven flag comparison and staged rollout (2026-12-23)

Staged rollout for `demand-driven-pool` tickets 09 after ticket 08 concluded
safe. The production Pool config was updated through `PUT /v1/config` to
`allowPartiallySpentBucket: true`, `demandDrivenGrowth: true`, `branchFloor: 0`;
the Worker was deployed with the config-preservation fix; and CPAA ran with
`TUXPOOL_DYNAMIC_DEMAND=1` and `DEMAND_DRIVEN_CONCURRENCY=1`. Every stage is
reversible by configuration alone: Pool config flags back to `false` / `0` and
unsetting the two CPAA environment variables restores static demand, fixed
worker concurrency, proactive shape building and the untouched-only gate.

Both campaign windows used the same workload: 8 `OPEN` visits to
`http://ipwho.is/`, a TRAFFIC campaign with `concurrencyLimit: 2`, the
`tuxpool` provider only, US strict country, and 1-2 s dwell. Both finished with
**5 success and 3 failed** visits (62.5% success).

**Flag-off window.** Slot run `51411616457` ran with
`allowPartiallySpentBucket=off branchFloor=0 demandDrivenGrowth=off` and built
proactively: `forest: 13 leasable, 13 unique IPs, 22 changes` at hold start,
with 32 exits acquired. Its runner `bucket-day` totals across six buckets were
**43 changes spent** (`7+7+8+2+10+9`) and 32 exits acquired. Campaign
`demand-09-off-window-ipwho` (`cmy0itlzn000as4naoc5fzzwp`) completed 5 jobs, so
jobs per change spent was **5 / 43 = 0.116**. After the campaign completed,
static demand (`TUXPOOL_PARALLEL=4`) kept **4 healthy, allocated leases** held
idle (`demand: 4`, `leased: 4` at `19:25:53Z`); the post-campaign idle/expiry
interval logged **373** `leases_expired_unused=1` counters as static demand kept
re-asking around the hold boundary, and Pool
`leasesEndedByDemandReduction` stayed **0**.

**Flag-on window.** Slot run `51419893908` ran with
`allowPartiallySpentBucket=on branchFloor=0 demandDrivenGrowth=on`; it built the
minimal floor and held demand-gated:

```
runner config: branch=2 roots=10 holdMinutes=30 refillBudget=10 rotateBelow=2 probeIntervalMs=30000 proxy=socks5://72.205.0.67:4145 allowPartiallySpentBucket=on branchFloor=0 demandDrivenGrowth=on exitFillTimeBoxMs=unset exitFillConcurrency=unset
forest: 1 leasable, 1 unique IPs, 1 changes
bucket-day: {"bucket":"72.205.0.67","day":"2026-12-24","changesSpent":1,"exitsAcquired":1}
```

Campaign `demand-09-on-window` (`cmy0j7eah0002wb7wdb59m0jo`) completed 5 jobs,
so jobs per change spent was **5 / 1 = 5.0**, a 43x improvement. During the
window CPAA logged 4 lease acquisitions (`leases_acquired=1`), **0**
`leases_expired_unused=1`, and ended 8 leases by `demand-reduced`; after the
campaign `demand: 0`, `leased: 0`, and Pool
`leasesEndedByDemandReduction` rose by **8**. No leases were held idle after
completion.

**Decision:** keep the redesign. Jobs per change improved from 0.116 to 5.0
with no campaign-completion regression (5/8 success in both windows), and
idle-expired leases fell from 4 held/idle leases and 373 expired-unused
counters to 0. Total Tuxler cost of the comparison: 43 changes flag-off plus 1
change flag-on = 44 changes.

**Cold-start finding fixed during staging.** With dynamic demand enabled and no
healthy tuxpool `ProxyProfile` rows, the first campaign start returned HTTP 503
`WAITING_PROXY_REGION`: demand is computed from queued BullMQ jobs, but the
pool-warm gate refused to enqueue until a Lease existed. The measured flag-on
window worked around it by starting with static demand to enqueue jobs, then
switching to dynamic demand before the worker picked them up. The underlying
deadlock was fixed in CPAA `apps/api/src/dispatch/batchDispatch.ts`: for
tuxpool-only unpinned jobs under `TUXPOOL_DYNAMIC_DEMAND`, a cold pool no longer
blocks the enqueue that raises demand; pickup's bounded wait absorbs acquisition
and probe latency. A regression test was added in
`apps/api/test/dispatchBatch.test.ts`.

Checks: tuxpool `check:issues` and targeted tests 202/202 passed (including
`scripts/live-proof.test.ts`, `src/pool/core-parity.test.ts`,
`src/workflow-cadence.test.ts`); CPAA `queue-contract` 34/34, `proxy-providers`
206/206, and `api/test/dispatchBatch.test.ts` 37/37 passed.

## 24. Live ubuntu-latest proof of VPN Gate tunnel, egress, US exit, and cleanup (2026-12-24)

Acceptance evidence for VPN Gate provider ticket 11, from a real dispatched `live-slot.yml`
run on `ubuntu-latest`:

https://github.com/nkverse/tuxpool/actions/runs/51501637243

Dispatch:

```bash
gh workflow run live-slot.yml --ref vpngate/11-live-ubuntu-proof-vpngate \
  -f roots=1 -f branch=1 -f country=US -f holdMinutes=4 -f rotateBelow=0 \
  -f maxCycles=1 -f cycle=1 -f egressMode=vpngate
```

`egressMode=vpngate` skips the manual `Select egress proxy` sweep step so no
`TUXLER_PROXY` pin is exported; the runner selects its own VPN Gate egress and runs its US
exit leg. The job concluded `success`, and the post-run `Verify VPN Gate cleanup` step
passed. Verbatim excerpt from `gh run view 51501637243 --log` (timestamps stripped):

```
runner config: branch=1 roots=1 holdMinutes=4 refillBudget=unset rotateBelow=0 probeIntervalMs=30000 proxy=direct allowPartiallySpentBucket=off branchFloor=0 demandDrivenGrowth=off autoSpawnEnabled=true autoSpawnEnabledSource=default maxTotalSlots=8 maxTotalSlotsSource=default vpnTunnelCap=32 vpnTunnelCapSource=default forcedDemand=0 exitFillTimeBoxMs=unset exitFillConcurrency=unset
vpngate: list fresh nodes=95
vpngate: tunnel vpngate:vpn537261568 ready on 127.0.0.1:46065
egress: selected vpngate:vpn537261568 country=JP observedIp=220.147.116.46 verdict=unbanned bucketPolicy=fresh
egress ip 220.147.116.46 · tier unknown · used 0/10 · reset 2026-12-24T13:28:06.000Z
bucket allowance: 10 change(s)
root 1/1: 2 ready, 2 leasable, 2 changes
forest: 2 leasable, 2 unique IPs, 2 changes
vpngate: list fresh nodes=95
vpngate: refresh fresh online-us=1 last=1798083913228
vpngate: US exits listed=95 us=1 eligible=1
vpngate: tunnel vpngate:vpn814188017 ready on 127.0.0.1:43989
exit-fill: holding vpngate:vpn814188017 ip=47.205.138.222 tunnel=127.0.0.1:43989
exit-fill vpngate vpngate:vpn814188017 1/1 qualified ip=47.205.138.222 country=US asn="FRONTIER-FRTR - Verizon Business, US" class=consumer feed=vpngate
reason=hold-complete
unique_ips=105
leasable=105
changes_spent=18
reset_at=2026-12-24T13:28:06.000Z
leak check openvpn: none
leak check microsocks: none
leak check vpngate namespaces: none
leak check vpngate temp configs: none
leak check result: clean
```

**What it shows:**

- **A real OpenVPN tunnel and local microsocks SOCKS5 endpoint came up on ubuntu-latest.**
  `vpngate: tunnel vpngate:vpn537261568 ready on 127.0.0.1:46065` is the egress tunnel;
  `vpngate: tunnel vpngate:vpn814188017 ready on 127.0.0.1:43989` is the concurrent US exit
  tunnel. Readiness waits for OpenVPN `Initialization Sequence Completed`, applies the
  VPN-pushed DNS servers inside the namespace, and requires a SOCKS request echo before a
  tunnel is ready. The proof run exposed and fixed several tunnel runtime bugs on the way
  to this evidence: the missing namespace resolver and VPN-pushed DNS, traffic leaking to
  the host route before OpenVPN initialized, readiness echo host resolution, and the 15 s
  apt install timeout.
- **Runner-selected Tuxler login egress used a non-US VPN Gate node with a fresh bucket and
  zero Changes spent by the login probe.** The runner config shows `proxy=direct` and the
  `Select egress proxy` step was skipped, so no `TUXLER_PROXY` pin shadowed selection.
  `egress: selected vpngate:vpn537261568 country=JP observedIp=220.147.116.46
  verdict=unbanned bucketPolicy=fresh` and `egress ip 220.147.116.46 ... used 0/10` show a
  fresh bucket before any build; the login-only probe spent no Change. The later
  `changes_spent=18` is spent by tree builds and refills, not the login probe.
- **The US exit leg proved echo and US consumer-ASN for a US VPN Gate exit.** The US list
  showed `us=1 eligible=1`; `vpngate:vpn814188017` became ready, was held as
  `ip=47.205.138.222`, and qualified with `country=US asn="FRONTIER-FRTR - Verizon
  Business, US" class=consumer feed=vpngate`. The echo IP and consumer-ASN classification
  are recorded on the qualified line.
- **Post-run cleanup was complete.** After the Slot exited on `hold-complete`, the cleanup
  step reported `none` for OpenVPN processes, microsocks processes, VPN Gate namespaces and
  temporary configs, and `leak check result: clean`.

**Cost:** 18 Tuxler Changes spent by the Slot's tree builds and refills (home bucket
started at `used 0/10` with the same reset instant); 0 Changes by the VPN Gate login probe,
VPN Gate US exit fill, P2P exit fill or cleanup. One live-slot run on ubuntu-latest.
