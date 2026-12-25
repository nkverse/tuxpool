# State map

Every piece of state in tuxpool: what owns it, how long it lives, who may write it, and which
surfaces read it. Written before the slot-state-machine refactor so that "nothing is ignored"
can be checked against a document instead of a memory.

Companion documents: `GLOSSARY.md` (canonical terms),
`docs/adr/0002-shared-authoritative-state-machine.md` (why one machine is authoritative),
`packages/protocol/src/deadlines.ts` (the one deadline table).

## Owners

One fact, one owner. "Owner" is who is allowed to decide the value; everyone else projects it.

| Owner | Holds | Lives in | Rule |
|---|---|---|---|
| Slot actor | Intent and runtime state of one slot | Pool state, persisted in SQLite (`src/node/sqlite-store.ts`) | The only writer of slot state. Runner events are *inputs*, never writes. |
| Slot launcher | Starting, run evidence, cancelling and boot-time stale-container reap for one launcher-owned run per Slot | Local Docker containers through the Docker socket, or GitHub workflow runs; run id and launcher reference persisted on the Slot | Obeys the Pool core's start, evidence, cancel and boot-reap requests; never writes Pool state or starts a Runner on its own. Local Docker is the default and creates one labeled Runner container per Slot, removing it after a stop or drain command settles or the Runner disconnects, on Slot removal and on Pool server boot. GitHub Dispatch remains selectable through `TUXPOOL_SLOT_LAUNCHER=github` or injected core options. |
| Command actor | Lifecycle of one command (`queued → delivered → acked \| failed`) | Pool state, persisted in SQLite (`src/node/sqlite-store.ts`) | Separate from slot state; a command is not a slot state. |
| Session actor | Authenticated / signed out / expired | Browser | Mirrors a server cookie; never invented locally. |
| Transport actor | Live / reconnecting / stale, plus backoff | Browser | Owns the socket lifecycle; UI only reads the status. |
| Request actor | One in-flight operator action | Browser, per command | Born on click, dies on resolution. Holds optimism and its error. |
| View state | Destination, filters, sorts, columns, density, selection, inspector, rail | Browser `useState` | Every value is legal; no transitions. Never sent to the server. |
| Form draft | What the operator is typing | Browser `useState` | Seeded from the server, then owned by the operator until submitted or cancelled. |
| Derived projection | Rows, totals, labels, action enablement | Computed per render | Never stored. If it can be computed, it must not be written. |

The rule that decides the first four: **if you can name the illegal values or the deadline, it
is an actor; if every value is legal, it is a field.**

## 1. Server state: authoritative

All of it is one document read by `load` and written by `persist`, rewritten whole on every
persist. In the self-hosted Node server it is the JSON value of the `pool_document` row in
`<TUXPOOL_DATA_DIR>/tuxpool.sqlite` (WAL, one atomic transaction per persist;
`src/node/sqlite-store.ts`); the fake runtime adapter used by unit tests stores the same
document under the storage key `"pool"`. One instance named `pool` is owned by the self-hosted
Node server (`src/node/server.ts`), alongside the alarm time in `pool_alarm` behind the
`PoolDocumentStore` interface. Persistence and socket state stay behind the runtime adapter
(`src/pool/runtime.ts`), which the Node host (`src/node/pool-host.ts`) and the fake-runtime unit
tests bind to the same core.

One single writer serializes every Pool event (`startup`, HTTP `fetch`, WebSocket
message/close/error and the alarm pass) through the runtime adapter's `runExclusive`
critical section: a promise queue in the Node host (`src/node/pool-host.ts`) and a direct
async wrapper in the fake-context tests. The core constructor loads state, runs socket and
demand reconciliation, persists and arms the alarm inside that critical section;
`PoolCore.ready()` resolves when it finishes.

The alarm time is persisted with the document. An in-process timer owned by `PoolHost` targets
the earliest of the reconcile interval, every Slot deadline, every delivered command ack
deadline and every Lease expiry. Every persist re-arms the timer from the stored alarm, every
alarm pass re-arms it again, and startup runs catch-up immediately when the stored alarm is
due or past.

The published snapshot contract is schema 10 (`SNAPSHOT_SCHEMA` in
`packages/protocol/src/index.ts`). It covers the `vpngate` Exit source and its
per-source summaries, ephemeral auto slot entries with `auto`, `retiring` and
`autoSpawnDecision` markers, `config.defaults` plus `effectiveDefaults` with
provenance for auto-spawn, total slot ceiling and VPN tunnel cap, and per-slot
`tunnelHealth` with server-evaluated `stale`. Older stored snapshot and config
documents load with defaults for every new field; a legacy Exit record without
`source` still loads as `tuxler`.

### 1.1 Inventory and intent

| Atom | Field | Written by | Lifetime / invariant |
|---|---|---|---|
| Slot inventory | `config.slots` | `applyConfig` from `PUT /v1/config` | Forever. Ordered, names match `/^slot-[a-z0-9-]{1,24}$/`, max 50 (`src/pool/config.ts`: `SLOT_NAME_PATTERN`, `MAX_SLOTS`, `validatePoolConfig`). |
| Start defaults | `config.defaults` | `applyConfig` from `PUT /v1/config`, or the Node server's fresh-state seed | Forever. Ranges enforced by `validatePoolConfig` (`src/pool/config.ts`). Includes `autoSpawnEnabled` (shared default true), `maxTotalSlots` (shared default 8, range 1..50) and `vpnTunnelCap` (default 32, range 2..64); legacy documents without them resolve the defaults. A fresh Node server on an empty SQLite store seeds a stored config with one Slot `slot-0` desired running, `maxTotalSlots: 1`, `autoSpawnEnabled: false` and `vpnTunnelCap: 32`, keeping the shared hold and refill defaults, so provenance reads `config` unless an env override makes it `environment`. Environment overrides (`TUXPOOL_AUTO_SPAWN_ENABLED`, `TUXPOOL_AUTO_SPAWN_MAX_SLOTS`, `TUXPOOL_VPN_TUNNEL_CAP`) are not stored: the snapshot publishes the effective values and their source (`config`, `environment` or `default`) in `effectiveDefaults`, and launcher start inputs carry the effective values plus `TUXPOOL_AUTO_SPAWN_ENABLED_SOURCE`, `TUXPOOL_AUTO_SPAWN_MAX_SLOTS_SOURCE` and `TUXPOOL_VPN_TUNNEL_CAP_SOURCE` provenance env vars so the runner log reports the same origin. |
| Config timestamp | `config.updatedAt` | `handleConfig` | Server-owned; a client cannot backdate. Not currently compared on write; see §6. |
| Intent | `desired[slot] {state, updatedAt}` | `setDesired` only, from start/stop/config add/remove | **Never pruned, never written by a runner event**. Absent entry means running (`slotStateFor`). |
| Auto slots | `slots["auto-<n>"]`, `desired["auto-<n>"]`, `slots["auto-<n>"].autoRetireReason` | `reconcileAutoSlots` from the alarm and config reconcile | Ephemeral runtime slots named `auto-0`, `auto-1`, and so on; never in `config.slots`, and marked `auto: true` in the snapshot. Desired auto count is `ceil(online US nodes / (tunnel cap - 1))` minus declared slots, clamped at zero and capped so declared plus live auto slots never exceed `maxTotalSlots`. Created only when auto-spawn is enabled, unsuppressed, and a running declared slot reports a fresh VPN Gate inventory summary (five-minute staleness threshold). Surplus, unseeded, disabled or operator-drained auto slots enter graceful drain (`autoRetireReason`, `retiring`), are offered no new Leases, finish existing Leases and the hold, and are removed with a tombstone. Persisted views survive Pool reloads while alive; declared slots are never auto-drained or auto-removed. |
| Auto-spawn suppression | `autoSpawnSuppression {reason: "operator-stop" \| "operator-drain", slot, at}` | Operator stop or drain of an `auto-<n>` slot through `/v1/command`; cleared by `applyConfig` when effective auto-spawn enabled or `maxTotalSlots` changes | Persisted; older documents have none. Operator stop removes the auto slot and operator drain retires it, both recording the named reason; while suppression is active no new auto slot is created or re-dispatched and other live auto slots are not removed solely because of it. The suppression decision is published as `auto-spawn-suppressed-operator-stop` or `auto-spawn-suppressed-operator-drain` in `SlotView.autoSpawnDecision` and on the drained slot's `spawnDecision`. |
| Auto-spawn decision | derived `autoSpawnDecision` on `SlotView` and `SlotView.spawnDecision` on auto dispatches and drains | `reconcileAutoSlots`, `dispatch` | Named reasons such as `auto-spawn-capacity`, `auto-spawn-surplus`, `auto-spawn-disabled`, `auto-spawn-seed-stale`, `auto-spawn-seed-missing`, `auto-spawn-seed-stopped`, `auto-spawn-ceiling-limited`, `auto-spawn-suppressed-operator-stop`, `auto-spawn-suppressed-operator-drain`, `concurrency-cap-reached`, and `runner-minutes-backstop`; auto capacity dispatches bypass Tuxler demand and fresh-yield gates while keeping the total ceiling and runner-minutes backstop. |

### 1.2 Runtime: what the machine replaces

| Atom | Field | Written by | Note |
|---|---|---|---|
| Phase | `slots[slot].phase` | socket open `openSocket`, report `applyReport`, stop `command`, ack `webSocketMessage`, close `webSocketClose`, re-derived on read `slotView` | Replaced by the machine's runtime state. `offline` disappears. |
| Connected | `slots[slot].connected` | `openSocket`, `applyReport`, `webSocketClose` | Stored, but never trusted: the live socket set wins (`slotView`). Keep as a projection, not state. |
| Leasable / unique IPs | `slots[slot]` | `ensureView`, `applyReport`, zeroed on close `webSocketClose` | A capability report; zeroed when the socket goes. |
| Changes spent / allowance | `slots[slot]` | `applyReport` | `allowance: null` means unmetered (`src/pool/protocol.ts`). The Snapshot allowance is the live total remaining across the home Bucket and every Root Bucket, so it can exceed the 10-per-Bucket limit. Gates rotate (`command`). |
| Bucket / country / run id / connectedAt | `slots[slot]` | `openSocket`, `applyReport`, launcher start result | Identity of the runner; from the launcher's assigned run id at start, from headers at connect, from the report after. |
| Launcher reference | `slots[slot].launcherRef` | launcher start result, removed with the Slot | Opaque launcher-owned handle such as a local Runner container id; persisted with the Slot, never published in the Snapshot. Older documents load `null`. Local containers carry `tuxpool.managed`, `tuxpool.pool`, `tuxpool.server`, `tuxpool.slot` and `tuxpool.run_id` labels so deferred stop and drain cleanup, Slot removal and Pool server boot remove or reap the right container. |
| Egress proxy key | `slots[slot].egressProxyKey` | `applyReport`, cleared on disconnect, new report, prune or removal | Credential-free `protocol:host:port` key of the free proxy or `vpngate:<HostName>` node carrying this running Slot's Tuxler egress; excluded from leasing and exit-fill while the Slot runs, cleared when the Slot ends or rotates. |
| Gateway | `slots[slot].gateway` | `applyReport` | The address the Slot's tunnel published. A Lease is issued only while it is set; a report without one loses the Slot's Leases. |
| Hold deadline | `slots[slot].holdUntil` | `applyReport` | Epoch ms the Slot's hold ends. Bounds every Lease on the Slot from above; `null` before the hold and after it. |
| Tunnel health | `slots[slot].tunnelHealth` | `applyReport` (each report supersedes; an older report omitting it clears the summary) | VPN Gate inventory and supervisor summary: credential-free egress node or fallback identity, active US exit tunnel count, last successful list refresh timestamp, online US node count, effective tunnel cap and US exit capacity, supervisor status (`active`, `usExits`, `stopped`, `egress`, `cleanup`), named `skip`, and `lastFailure`. Published with `stale: true` when no inventory exists or the report or refresh is older than five minutes (`VPN_GATE_INVENTORY_STALE_MS`); legacy stored slot views load zero counts, `null` timestamps and `null` status/skip/failure with the effective cap from config and `stale: true`. |
| Last seen | `slots[slot].lastSeen` | `openSocket`, `applyReport`, `webSocketClose`, `heartbeat` | Drives the 30-minute view prune (`prune`). The cause of `stopped → offline`. |
| Slot view TTL | - | `prune`, `alarm` | Views older than `max(ttl*2, 30 min)` are dropped. Intent survives. |

### 1.3 Exits and commands

| Atom | Field | Written by | Invariant |
|---|---|---|---|
| Exit registry | `exits[exitIdentity]` | register, heartbeat, prune, unregister | Keys are credential-free Exit identities: Tuxler `ip:port`, P2P `p2p:<protocol>:<host>:<port>`, VPN Gate `vpngate:<HostName>` independent of its local tunnel port. The duplicate-IP rule is global across sources (`reconcile` in `src/pool/registry.ts`): one record per `ip` only, so a Tuxler, P2P or VPN Gate Exit on the same IP shadow each other even though their identity keys differ. Only the holding slot may remove. `firstSeen` is preserved so a refresh cannot outrank an older record. A shadowed newcomer records no born or died lifetime sample. P2P and VPN Gate Exits end with their Runner socket. A VPN Gate Exit is dialled through the holding Runner's local tunnel SOCKS endpoint keyed by its `vpngate:<HostName>` identity; the local port is a dial detail only. |
| Exit source and attribution | `exits[*].source`, `.feed`, `.protocol`, `.host` | register | `source` is `tuxler`, `p2p-residential` or `vpngate`; legacy records load as `tuxler`. Proxy identities never carry credentials; `feed` is secondary attribution only. A VPN Gate Exit carries `protocol` `socks5` and its hostname in `host`. |
| Exit liveness | `exits[*].live` (computed) | register, heartbeat, prune; derived on read | `live` is computed from dialability, `probeOk` and `probeExpiresAt > now`, never trusted from a writer. A P2P or VPN Gate Exit tolerates one definitive probe failure (kept live by the Runner) and dies on the second; a dead VPN Gate tunnel also retires immediately on tunnel loss, unregisters as dead, cools the node and refills from the next eligible US node. |
| Exit lifetime memory | `exitLifetimes[source] {sumMs,samples}` and `exitLifetimeRecords[identity] {source,ip,port,bornAt,diedAt}` | birth/death paths in the Pool | Per-source completed lifetime sums plus bounded per-Exit born/died timestamps for Tuxler, P2P and VPN Gate sources, persisted across Cycle boundaries and reloads. Older documents load empty defaults. |
| Proxy health memory | `proxies[key]` | verdicts, runner outcomes, P2P/VPN Gate Exit birth/death, prune | Credential-free key `protocol:host:port` for dialable proxies or `vpngate:<HostName>` for VPN Gate node history; credentials stay server-side for authenticated candidate endpoints only. Each record carries `source` (legacy wire feed/verdict attribution, not the Exit source), `exitSource`, and proxy `bornAt`/`diedAt`. VPN Gate records are never served as dialable proxy candidates. |
| Command log | `commands[]` | `recordCommand`, status updates in `command`, `webSocketMessage`, `alarm` | Last 50 (`MAX_COMMANDS`). `issuedBy` is `"ui"`, `"runner"` or `"alarm"` (the pool's own replacement). Server-side only; `/v1/command` and Slot controls remain, with no cockpit Commands Destination. Each stored Command also carries a persisted deferred launcher cleanup field `cleanup: SlotCancelRequest \| null`, created when a connected Runner receives stop or drain, cleared after cleanup runs on ack, failure, deadline or socket close, and loaded as `null` from older documents that lack it. A failed deferred cleanup turns the Command into a named failed Command; a failed Slot-removal cleanup records a separate named failed stop Command while the removal still completes. |
| Duplicates removed | `duplicatesRemoved` | register | Monotonic counter; never corrected when an evicted exit returns. |

### 1.4 Leases and the consumer feed

| Atom | Field | Written by | Invariant |
|---|---|---|---|
| Lease registry | `leases[]` (`id`, `slot`, `exit`, `exitIp`, `gateway`, `username`, `password`, `country`, `source`, `feed?`, `issuedAt`, `expiresAt`, `consumer`, `socketId`) | `fulfillDemands`, removed by release, close, loss or expiry | Persisted. One Exit key per Lease; the key is the namespaced Exit identity (`ip:port`, `p2p:<protocol>:<host>:<port>` or `vpngate:<HostName>`). Source and feed are read-only metadata; a lost Lease is never revived under its id. The token never reaches the snapshot or a cockpit socket. Allocation treats all sources equally and excludes a P2P or VPN Gate Exit whose proxy key is a running Slot's egress. A P2P or VPN Gate Exit under an active Lease is excluded from sweep candidates and egress selection. |
| Consumer demand | `demands` (in-memory `Map<socketId, LeaseDemand>`) | `webSocketMessage` (`demand` message); rebuilt on load by `restoreDemands` | Lives with the socket. Not persisted; a close drops it and releases every Lease that socket held. |
| Attachment identity | `SocketAttachment.consumer`, `.demand` | `openSocket`, `webSocketMessage` (`demand`) | Stored on the live socket so a reconnecting feed keeps its label and demand. A read compares the fields, never the object identity. |
| In-flight reservation | `reservedExits` (in-memory `Set<exitKey>`) | `fulfillDemands`, released in `finally` | Lives only across one token signature. Keeps a concurrent allocator pass off an Exit already promised. |

### 1.5 Events into the machine

These are inputs, not writes. Each currently mutates the document directly; after the
refactor each becomes a transition request that the machine accepts or rejects.

| Event | Entry | Currently changes |
|---|---|---|
| `StartAccepted` | `POST /v1/command start` (`command`) | intent (before launcher start, a bug), command record |
| `StopAccepted` | `POST /v1/command stop` (`command`) | intent, phase if no runner, command record; with no runner the local Docker launcher removes the Slot container immediately, otherwise cleanup waits for the stop command to settle or its Runner socket to close |
| `DrainAccepted` | `POST /v1/command drain` → `deliver` | command record only; phase on ack; the local Docker launcher removes the Slot container after the drain is acknowledged, fails or the Runner disconnects |
| `RotateAccepted` | `POST /v1/command rotate` → `deliver` | command record only; allowance gate |
| `RunnerConnected` | socket open (`openSocket`) | creates/overwrites the view, `phase: building` |
| `RunnerReported` | WS `report` (`webSocketMessage`) → `applyReport` | replaces the view wholesale |
| `CommandAcked` | WS `ack` (`webSocketMessage`) | command status, phase for stop/drain, deferred launcher cleanup for stop/drain |
| `RunnerDisconnected` | close (`webSocketClose`) | `connected`, phase, leasable, unique IPs |
| `DispatchFailed` | launcher start failure (`dispatch`) | failed command, runtime `lost` with no deadline, reservation released |
| `DeadlineElapsed` | alarm (every `RECONCILE_MS`, 30 s, or earlier at a stored deadline) | runtime to `lost`/`stopped`; the same alarm reads launcher run evidence and then starts a desired-running slot with no runner through the Slot launcher |
| `ConfigChanged` | `PUT /v1/config` (`handleConfig`) | intent per added/removed slot, possibly a stop command; Slot removal cancels or removes the launcher-owned Runner container |
| `LauncherReapFailed` | Pool server boot (`reapStaleRuns`) | waiting desired-running Slots become `lost` when the boot stale-container reap cannot reach Docker |

## 2. Client state

One WebSocket (`web/src/feed.ts`), one snapshot holder (`web/src/use-live-feed.ts`), props
downward. There is no client cache library and no second copy of slot data.

### 2.1 Session: becomes a session actor

| Atom | Where | Notes |
|---|---|---|
| `phase` | `App.tsx` | `checking \| signedOut \| signedIn`; plus an expired-notice path. Three states and one event set: a machine. |
| `notice` | `App.tsx` | Explains an expiry; belongs to the `signedOut` state, not beside it. |
| `isLoggingOut` | `App.tsx` | Request state; folds into the session actor's `signingOut`. |
| `cancelled` ×2 | `App.tsx` | Effect-local race guards; disappear when the actor owns the check. |

### 2.2 Transport: becomes a transport actor

| Atom | Where | Notes |
|---|---|---|
| `status` | `feed.ts` closure + `use-live-feed.ts` React | Held twice; the closure copy drives backoff, the React copy drives render. |
| `failures` | `feed.ts` | Reconnect counter → backoff. |
| `retryTimer`, `handshakeTimer`, `socket`, `stopped`, `ws`, `down` | `feed.ts` | Connection mechanics; all legal values, but they have a lifecycle and deadlines, so the actor owns them and the component reads a status. |

### 2.3 View state: stays `useState`

| Surface | Atoms | Where |
|---|---|---|
| Shell | `view`, `isRailCollapsed`, `exitFocus` | `CockpitShell.tsx` |
| Slots table | `query`, `phaseFilter`, `density`, `activeSlot`, `activeColumns`/`columnState`, `detailWidth`, `isCompactSurface` | `SlotTable.tsx` |
| Exits table | `slotFilter`, `countryFilter`, `activeColumns`, `density`, `activeId`, `detailWidth`, `isCompactSurface` | `ExitTable.tsx` |
| Config | `activeSection`, `mobileView`, `isNarrow`, `expandedRow` | `ConfigEditor.tsx` |

### 2.4 Form drafts: stay `useState`

| Draft | Where | Seeded from |
|---|---|---|
| Start popover `country/roots/branch/holdMinutes/maxCycles` | `SlotControls.tsx` (`StartControl`) | Snapshot defaults, **at mount only**; a new snapshot never reaches an open draft (intentional: don't clobber typing, but it must re-seed on open). |
| Config `draft` | `ConfigEditor.tsx` | Snapshot defaults, re-synced by `configKey` and on cancel. |
| New slot `slotName` | `ConfigEditor.tsx` | Operator only. |
| Login `token` | `LoginScreen.tsx` | Operator only; cleared when the request starts. |

### 2.5 Request state: the six ad-hoc flags become request actors

| Flag | Where | Replaced by |
|---|---|---|
| `isSubmitting`, `error` (start) | `SlotControls.tsx` | Request actor per start |
| `isStopping`, `error` (stop) | `SlotControls.tsx` | Request actor per stop |
| `isDraining` | `SlotControls.tsx` | Request actor per drain |
| `isRotating`, `dialogError` | `ExitTable.tsx` | Request actor per rotate |
| `isSaving`, `feedback` | `ConfigEditor.tsx` | Request actor per config write |
| `issued: CommandRecord[]` ×2 | `SlotControls.tsx`, `ExitTable.tsx` | The request actor holds the one record it created; dropped once the snapshot carries that id. |
| `transportError` | `SlotControls.tsx` | Belongs to the request actor, not the control. |

Six booleans, six error strings, two local command arrays, all expressing one shape:
`idle → submitting → accepted | rejected | timed-out`.

### 2.6 Ephemeral: stays local

`open` (start popover, `SlotControls.tsx`), `isOpen` (stop dialog, `SlotControls.tsx`), `confirm` +
`removeTarget` (dialogs, `ExitTable.tsx`, `ConfigEditor.tsx`), `announced` dedupe maps
(`SlotControls.tsx`, `ExitTable.tsx`), toast queue (`ConfigEditor.tsx`),
`lastRowRef` focus restore (`SlotTable.tsx`), resize widths (`SlotTable.tsx`,
`ExitTable.tsx`).

One defect here: `confirm` holds a **copy** of an exit row (`ExitTable.tsx`), so the rotate
dialog can show an exit that has already left the snapshot. It should hold the id like
`activeId` does.

### 2.7 Derived: never stored

Rows (`SlotTable.tsx`, `ExitTable.tsx`), phase options (`SlotTable.tsx`), filtered sets
(`SlotTable.tsx`, `ExitTable.tsx`), totals
(`web/src/totals.ts`), action enablement (`web/src/slot-controls-model.ts`), labels
(`web/src/slot-table-model.ts`), badge count (`CockpitShell.tsx`), stale flag
(`CockpitShell.tsx`).

## 3. Relations: mirrors and rulings

| Mirror | Where | Ruling |
|---|---|---|
| `latest` merge of local `issued` vs `snapshot.commands` | `web/src/slot-controls-model.ts` | Collapse: the snapshot is the truth; the request actor contributes exactly one record until the snapshot echoes it. |
| Feed `status` in closure and React | `feed.ts`, `use-live-feed.ts` | Transport actor owns it; React subscribes. |
| `isLoggingOut` vs `isSubmitting` (login) | `App.tsx`, `LoginScreen.tsx` | Two names, one transition → session actor. |
| `exitFocus` → `initialSlotFilter` → `slotFilter` | `CockpitShell.tsx` → `ExitTable.tsx` | Keep as a one-shot intent owned by the shell; the table applies it and may then diverge. |
| Rotate dialog row copy vs `activeId` | `ExitTable.tsx` (`confirm` vs `activeId`) | Collapse to id; resolve from the snapshot at render. |
| Columns held twice in the slot table | `SlotTable.tsx` (`activeColumns` vs `columnState`) | Collapse: `columnState` is the controller, `activeColumns` its value. |
| `slotCount` and `visible` both call `deriveSlotRows` | `CockpitShell.tsx`, `SlotTable.tsx` | Compute once in the shell, pass down. |
| Totals partially re-summed | `web/src/totals.ts` (`computeTotals`) re-sums two of seven | Server computes all seven; the client copies. |
| Two clocks: browser receive time vs `snapshot.now` | `use-live-feed.ts` vs `SlotTable.tsx` | **Keep both, name them.** One is feed staleness, the other domain age. Not a mirror. |
| Actions computed in the browser | `web/src/slot-controls-model.ts` | Delete the rules; render the server-computed `actions[]`. |

## 4. Actions and their effects

What the operator sees for each action, across every surface. This is the table the refactor
must make true.

| Action | Trigger (button) | Dialog | Row / inspector | Command log |
|---|---|---|---|---|
| Start (stopped slot) | `submitting` on click: spinner, disabled | closes on accept, stays open with reason on refuse | intent running; runtime `awaiting-supervisor` immediately, `building` on connect, `holding` on first report | new command `queued → delivered` or `failed` |
| Start now (waiting, disconnected) | same | same | runtime re-enters `awaiting-supervisor` with a fresh deadline | new command |
| Stop | confirm dialog names the slot | closes on accept | `stopping` → `stopped`; no decay afterwards | command |
| Drain | disabled unless connected, reason from server | - | `draining` → `awaiting-supervisor` when the runner leaves (recycle) | command |
| Rotate | disabled when allowance is 0, reason from server | closes on accept | exit row unchanged until the runner rotates; command status carries the outcome | command |
| Add slot | per-row save | - | new row `awaiting-supervisor` **with no deadline** (nothing was launched) | none; config does not start a Slot |
| Remove slot | confirm | - | hard delete from config, Snapshot, exits and leases; launcher cancel requested; late runner refused | stop command if a runner is attached, named failed stop command if launcher cleanup fails, history retained |
| Edit defaults | per-row save | - | nothing until the next launcher start | none |

## 5. Decisions taken

1. **Ownership checks**: the guards that protect a slot's model (a report naming another slot,
   an acknowledgement from a socket that did not receive the command, a second runner on a held
   slot) are enforced in the slot's own actor. The boundary guards live in
   `src/pool/core.ts`: `countryRefusal` at `/v1/register`, the caller's window clamped in
   `prune`, and a server-stamped `updatedAt` on every config write. Exit identity is namespaced
   per source, but duplicate IP detection is global: `reconcile` groups records by `ip` alone, so
   the Pool never holds or hands out the same residential IP from two sources.
2. **Deadlines** live in one table, `packages/protocol/src/deadlines.ts`. The acknowledgement
   deadline is read from the runtime state a command landed in, because a command issued during
   a build is only applied at a root boundary and would otherwise be failed while it is still
   legitimate.
3. **Config write shape**: the server stamps `updatedAt`, so a client cannot backdate a write.
   `readStoredConfig` reverts a stored config that carries no timestamp, so storage outliving
   the code cannot resurrect an unversioned write.
4. **Totals**: deferred to its own change. Moving two numbers to server-side counts is a display
   correction, not a state-model one.
