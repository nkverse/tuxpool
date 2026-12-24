/**
 * The Pool core: the single source of truth the cockpit and every runner talk to.
 *
 * It runs against a small runtime adapter (`PoolRuntimeAdapter`) that supplies
 * storage for the single `pool` document, the alarm, the single-writer critical
 * section, and the WebSocket surface. Cloudflare's Durable Object runtime, the
 * self-hosted Node server and the fake-context tests each bind that surface, so
 * this file imports no runtime-specific types.
 *
 * `register` delegates the duplicate decision to `reconcile`, which already knows
 * that a live exit outranks a dead one and that age breaks the tie. Sockets are
 * accepted through the runtime, so a quiet pool costs nothing to keep a cockpit
 * attached to.
 *
 * Authentication is *not* here. The edge verifies the bearer token or the signed
 * ticket and forwards role/slot claims as headers; this core trusts them.
 */
import {
  buildDispatchInputs,
  defaultPoolConfig,
  migrateLegacyDefaultPoolConfig,
  normalizeProxySettings,
  resolveEffectiveDefaults,
  validateCountry,
  validatePoolConfig,
  validateStartParams,
  withProxyDefaults,
  withSpawnDefaults,
  workflowSlotName,
  type PoolConfig,
} from "./config.ts";
import {
  autoSlotName,
  decideSpawn,
  deriveFreshYield,
  desiredAutoSlots,
  effectiveRunnerMinutesReserve,
  emptyRunnerMinutesLedger,
  evaluateAutoSeed,
  FRESH_YIELD_WINDOW_MS,
  isAutoSlotName,
  isSupplyHealthy,
  reconcileRunnerMinutes,
  releaseRunnerMinutes,
  reserveRunnerMinutes,
  rollRunnerMinutesLedger,
  runnerMinutesView,
  spawnPolicyConfig,
  type AutoSeedSlotFact,
  type RootYieldObservation,
  type RunnerMinutesLedger,
} from "./spawn-policy.ts";
import type { RelayHop } from "@tuxpool/protocol";
import {
  reconcile,
  type ExitRecord,
  type RegisterResult,
  type UnregisterProbeState,
  type UnregisterRequest,
} from "./registry.ts";
import {
  aliveRun,
  isSlotRunAlive,
  planSupervisor,
  type LiveRun,
  type SupervisorSnapshot,
} from "./supervisor.ts";
import {
  applyCommandEvent,
  createSlotActor,
  sendSlotEvent,
  slotActions,
  slotState,
  type CommandState,
  type SlotActor,
  type SlotState,
} from "@tuxpool/protocol/machines";

import type {
  AutoSpawnDecisionView,
  ChannelHealthView,
  ClientMessage,
  CommandAction,
  CommandRecord,
  CommandRequest,
  EffectivePoolDefaults,
  GatewayAddress,
  GatewayNullReason,
  Lease,
  LeaseLostReason,
  LeaseView,
  PoolSnapshot,
  ProxyProtocol,
  RunnerMinutesQuotaView,
  RunnerReport,
  RuntimeState,
  ServerMessage,
  SlotActionView,
  SlotTunnelFailure,
  SlotTunnelHealth,
  SlotTunnelHealthView,
  SlotTunnelSkip,
  SlotTunnelStatusSummary,
  SlotView,
  SpawnDecisionView,
  StartParams,
  SupplyReason,
} from "./protocol.ts";
import {
  DEFAULT_VPN_TUNNEL_CAP,
  LEASE_TOKEN_VERSION,
  PROTOCOL_VERSION,
  SNAPSHOT_SCHEMA,
  VPN_GATE_INVENTORY_STALE_MS,
  VPN_TUNNEL_CAP_MAX,
  VPN_TUNNEL_CAP_MIN,
  exitIdentity,
  exitProxyKey,
  isExitSource,
  isValidVpngateHost,
  proxyKeyFromExitIdentity,
  isProxyProtocol,
  isRuntimeState,
  normaliseDeadlineScale,
  runtimeDeadlineMs,
  runtimePresentation,
  signLeaseToken,
  type ExitSource,
} from "./protocol.ts";
import type { PoolRuntimeAdapter, PoolSocket } from "./runtime.ts";
import {
  MAX_CONSUMER_PARALLEL,
  MAX_LEASE_MS,
  allocateLeases,
  clampParallel,
  countLeasable,
  readMaxConsumerParallel,
  surplusLeaseIds,
  type LeaseAssignment,
  type LeaseDemand,
} from "../edge/leases.ts";
import {
  applyProxyVerdict,
  applyRunnerProxyOutcome,
  emptyExitLifetimeEvidence,
  emptyExitLifetimeRecords,
  exitSourceSummaries,
  noteExitLifetimeBorn,
  noteExitLifetimeDied,
  noteProxyExitBorn,
  noteProxyExitDied,
  parseProxyKey,
  parseProxyVerdictBatch,
  proxyCandidatesForExitFill,
  proxyCandidatesForSweep,
  proxyHealthSummary,
  pruneProxyRecords,
  readExitLifetimeEvidence,
  readExitLifetimeRecords,
  readStoredProxyRecords,
  recordExitLifetime,
  type ExitLifetimeEvidence,
  type ExitLifetimeRecords,
  type StoredProxyRecord,
} from "../edge/proxy-memory.ts";

export interface PoolCoreEnv {
  /** Shared bearer for runners and the operator. */
  POOL_TOKEN: string;
  /**
   * The Lease signing key shared with every Slot's Gateway. A blank value makes
   * the Pool issue no Leases; it is never borrowed from `POOL_TOKEN`.
   */
  LEASE_SECRET: string;
  /** `owner/repo` that hosts the slot workflow. */
  GITHUB_REPO: string;
  /** Token that may dispatch/cancel workflows; absent means commands stay local. */
  GITHUB_DISPATCH_TOKEN?: string;
  /** Workflow file name. Default `slot.yml`. */
  SLOT_WORKFLOW?: string;
  /** Git ref to dispatch. Default `main`. */
  GITHUB_REF?: string;
  /** GitHub API origin for dispatch. Default `https://api.github.com`; tests point it at a stub. */
  GITHUB_API_BASE?: string;
  /** Test-only window multiplier for local workerd and CI; absent in production. */
  POOL_DEADLINE_SCALE?: string;
  /**
   * Operator-configured no-evidence awaiting window in ms (clamped to
   * 60s..30min); absent or invalid means the protocol table value.
   */
  SLOT_AWAITING_TIMEOUT_MS?: string;
  /** Most Leases one consumer may hold at once; default 64, clamped to 1..1000. */
  MAX_CONSUMER_PARALLEL?: string;
  /** Environment override for auto-spawn enabled; valid boolean wins over config. */
  TUXPOOL_AUTO_SPAWN_ENABLED?: string;
  /** Environment override for the total slot ceiling; valid 1..50 wins over config. */
  TUXPOOL_AUTO_SPAWN_MAX_SLOTS?: string;
  /** Environment override for the per-slot VPN tunnel cap; valid 2..64 wins over config. */
  TUXPOOL_VPN_TUNNEL_CAP?: string;
}

/** What the operator asked for; kept apart from the runtime view so it outlives it. */
interface DesiredEntry {
  state: "running" | "stopped";
  updatedAt: number;
}

/** Why auto-spawn is paused after an operator stopped or drained an auto slot. */
interface AutoSpawnSuppression {
  reason: "operator-stop" | "operator-drain";
  /** The auto slot the operator acted on. */
  slot: string;
  at: number;
}

/** The runtime half of a slot; `desired` is derived from intent when read. */
interface RuntimeSlotView {
  slot: string;
  bucket: string | null;
  /**
   * The credential-free Tuxler egress proxy key reported by the current runner
   * incarnation, cleared on a new report, disconnect or removal.
   */
  egressProxyKey: string | null;
  country: string | null;
  connected: boolean;
  leasable: number;
  uniqueIps: number;
  changesSpent: number;
  allowance: number | null;
  runId: string | null;
  /** The Gateway the Slot last published, or null when it runs none. */
  gateway: GatewayAddress | null;
  /** The runner's last reported channel health, or null when none was reported. */
  channel: ChannelHealthView | null;
  /** The runner's last reported reason for a null gateway, or null when none was. */
  gatewayReason: GatewayNullReason | null;
  /** Epoch ms when the Slot's hold ends; null before the hold and after it. */
  holdUntil: number | null;
  /** The latest report's named supply/saturation reason; null when none was carried. */
  supplyReason: SupplyReason | null;
  /** Epoch ms the current saturation cooldown ends; null when none runs. */
  cooldownEndsAt: number | null;
  /** Saturation cooldowns the home Bucket has entered in this episode. */
  cooldownsUsed: number;
  /** The latest spawn decision a runner reported; null when none was carried. */
  spawnDecision: SpawnDecisionView | null;
  /** Runner-minutes quota state a runner reported; null when none was carried. */
  runnerMinutes: RunnerMinutesQuotaView | null;
  /** VPN Gate inventory and tunnel health from the latest report; null when none. */
  tunnelHealth: SlotTunnelHealth | null;
  /** The latest spawn decision the pool itself made for this slot; wins over a reported one. */
  poolSpawnDecision: SpawnDecisionView | null;
  /** Why this ephemeral auto slot is draining for removal; null unless retiring. */
  autoRetireReason: string | null;
  connectedAt: number | null;
  lastSeen: number;
  runtime: RuntimeState;
  runtimeSince: number;
  deadlineAt: number | null;
  /** The attachment id of the socket that owns this slot's runner connection. */
  ownerSocketId: string | null;
}

/** A command record plus the pool's private delivery bookkeeping. */
interface StoredCommand extends CommandRecord {
  ackDeadlineAt: number | null;
  landedRuntime: RuntimeState | null;
  deliveredTo: string | null;
}

/** A Lease plus the socket that asked for it, so a close can return it. */
interface StoredLease extends Lease {
  /** The private registry key `ip:port`; it never travels on a consumer message. */
  exit: string;
  consumer: string;
  socketId: string;
  /**
   * The expiry the token was signed with. A shorter hold may move the effective
   * expiry earlier, and a later longer hold restores it only up to this bound.
   */
  issuedExpiresAt: number;
}

/** One connected consumer's open demand; dropping it frees nothing on its own. */
interface StoredDemand extends LeaseDemand {
  socketId: string;
}

/**
 * Lease lifecycle counters, persisted with the pool document. Terminal counters
 * are monotonic; `issued` rolls back when a Lease is never sent (failed persist,
 * eviction, or send failure), so it counts Leases actually handed out.
 */
interface LeaseCounters {
  issued: number;
  /**
   * Ticket-06 approximation of expired-unused: every Lease ended by its expiry
   * while held, whether or not a consumer used it. Completion-side usage is
   * measured separately by the pump's allocation marker.
   */
  expiredWhileHeld: number;
  demandReduced: number;
  loss: number;
  released: number;
}

interface StoredState {
  version: 2;
  exits: Record<string, ExitRecord>;
  slots: Record<string, RuntimeSlotView>;
  /** Never pruned and never written by a runner event. */
  desired: Record<string, DesiredEntry>;
  /** `null` means no document was ever written, so the defaults are effective. */
  config: PoolConfig | null;
  commands: StoredCommand[];
  /** Active Leases, with the signed token the consumer must present. */
  leases: StoredLease[];
  leaseCounters: LeaseCounters;
  duplicatesRemoved: number;
  /** Runner-minutes backstop ledger: consumed today plus live reservations. */
  spawnLedger: RunnerMinutesLedger;
  /** Recent root outcomes the pool observed, feeding the fresh-yield signal. */
  rootYieldObservations: RootYieldObservation[];
  /**
   * Recently seen root IPs, windowed to the fresh-yield window. An IP that
   * was held and has since expired or been evicted still counts as seen
   * inside the window, so a recycled address is a duplicate for yield
   * purposes until the window passes.
   */
  recentRootIps: Array<{ ip: string; at: number }>;
  /** Credential-free proxy health memory; older documents have none. */
  proxies: Record<string, StoredProxyRecord>;
  /** Completed Exit lifetime evidence per source; older documents have none. */
  exitLifetimes: ExitLifetimeEvidence;
  /** Per-Exit born and died timestamps for every source; older documents have none. */
  exitLifetimeRecords: ExitLifetimeRecords;
  /** Slots hard-deleted from inventory: late runners for these are refused. */
  removedSlots: Record<string, number>;
  /** Operator stop or drain of an auto slot pauses auto-spawn until cleared. */
  autoSpawnSuppression: AutoSpawnSuppression | null;
}

interface SocketAttachment {
  /** Stable id for this socket; absent on an attachment hibernated by older code. */
  socketId: string;
  role: "runner" | "ui" | "consumer";
  slot: string | null;
  runId: string | null;
  /** Readable, stable label for a consumer socket, e.g. `consumer-2`. */
  consumer: string | null;
  /** A consumer's open demand; persisted so hibernation does not drop it. */
  demand: { parallel: number; country: string | null } | null;
}

const MAX_COMMANDS = 50;
/**
 * The reconcile interval: the alarm's ordinary cadence, and so the longest a
 * slot that should be running can stay without a runner before the pool
 * dispatches its replacement itself. It replaces the ten-minute supervisor cron
 * as the thing that keeps the pool full; a dead slot is now replaced in at most
 * this long rather than at the next cron tick. Callers that need a shorter wait
 * arm the alarm at a slot deadline instead.
 */
export const RECONCILE_MS = 30_000;
/**
 * How long after a dispatch the alarm starts reading GitHub run evidence for an
 * awaiting slot. A dispatched run normally appears within a second; after this
 * grace, a completed/failed run is detected on the next alarm instead of being
 * treated as alive until the full awaiting deadline.
 */
const AWAITING_EVIDENCE_GRACE_MS = 60_000;
/**
 * How long one GitHub dispatch (or run-evidence read) may take before it is
 * abandoned. Dispatches run one after another in a reconcile pass, so a hung
 * call would otherwise stall every slot behind it; the bound turns it into a
 * named failed command and the pass moves on.
 */
export const DISPATCH_TIMEOUT_MS = 15_000;
/** Bounds for the operator-configured awaiting window. */
const MIN_AWAITING_MS = 60_000;
const MAX_AWAITING_MS = 1_800_000;
/**
 * Rapid-release backoff: a Lease released by its consumer within this window
 * of being issued counts toward suppressing that Exit for that consumer.
 */
const RAPID_RELEASE_WINDOW_MS = 120_000;
/** How long a suppressed Exit stays suppressed for its consumer. */
const RAPID_RELEASE_SUPPRESSION_MS = 120_000;
/** Rapid releases inside the window that trigger a suppression. */
const RAPID_RELEASE_THRESHOLD = 3;
/** Hard bound on tracked (consumer, Exit) pairs; the oldest are forgotten. */
const MAX_RAPID_RELEASE_TRACKED = 1_024;
/** A slot that has not reported for this long is forgotten, not just hidden. */
const SLOT_TTL_MS = 30 * 60_000;
const DEFAULT_EXIT_TTL_MS = 180_000;
const MAX_EXIT_TTL_MS = 60 * 60_000;

const emptyLeaseCounters = (): LeaseCounters => ({
  issued: 0,
  expiredWhileHeld: 0,
  demandReduced: 0,
  loss: 0,
  released: 0,
});

const emptyState = (): StoredState => ({
  version: 2,
  exits: {},
  slots: {},
  desired: {},
  config: null,
  commands: [],
  leases: [],
  leaseCounters: emptyLeaseCounters(),
  duplicatesRemoved: 0,
  spawnLedger: emptyRunnerMinutesLedger(Date.now()),
  rootYieldObservations: [],
  recentRootIps: [],
  proxies: {},
  exitLifetimes: emptyExitLifetimeEvidence(),
  exitLifetimeRecords: emptyExitLifetimeRecords(),
  removedSlots: {},
  autoSpawnSuppression: null,
});

/** Hard bound on the recent-IP history; the window prunes by age first. */
const MAX_RECENT_ROOT_IPS = 500;

const recordKey = (record: ExitRecord): string => exitIdentity(record);

const json = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json; charset=utf-8" },
  });

const fail = (message: string, status = 400): Response => json({ error: message }, status);

export class PoolCore {
  private state: StoredState = emptyState();
  private loaded = false;
  private readonly deadlineScale: number;
  /** The configured awaiting window, or undefined for the protocol table value. */
  private readonly awaitingMs: number | undefined;
  /** How long a Lease may live; a test injects a shorter ceiling. */
  private readonly leaseMaxMs: number;
  /**
   * One live actor per slot, created lazily from the persisted state. Every
   * transition goes through this actor so the pool never rebuilds a throwaway
   * machine for each event.
   */
  private readonly slotActors = new Map<string, SlotActor>();
  /** Sockets in their close handler are no longer live runners. */
  private readonly closingSockets = new Set<PoolSocket>();
  /** Open demand, keyed by the socket that declared it. */
  private readonly demands = new Map<string, StoredDemand>();
  /** The configured consumer parallel ceiling, from the env. */
  private readonly maxConsumerParallel: number;
  /**
   * Exit keys promised to a Lease whose token is being signed. The allocation is
   * synchronous, the sign is not, so a second allocator pass must see this set.
   */
  private readonly reservedExits = new Set<string>();
  /**
   * Recent rapid-release timestamps per (consumer, Exit), and the suppression
   * deadline a triggered pair carries. In-memory only, like `reservedExits`:
   * a hibernated/evicted object forgets both, which is safe because the worst
   * case is re-offering a bad Exit until three fresh rapid releases re-learn
   * the suppression — self-healing, never a stuck pool.
   */
  private readonly rapidReleases = new Map<string, number[]>();
  private readonly suppressedExits = new Map<string, number>();
  /**
   * Lease tokens refused for exceeding the SOCKS5 password field. A diagnostic
   * for this object's life, deliberately not part of the stored document.
   */
  private leaseErrors = 0;
  /** One configuration-error line per object, not one per allocation pass. */
  private leaseSecretMissingLogged = false;
  /** Resolves once the constructor's initial load and persist have finished. */
  private readonly initialized: Promise<void>;

  constructor(
    private readonly runtime: PoolRuntimeAdapter,
    private readonly env: PoolCoreEnv,
    leaseMaxMs: number = MAX_LEASE_MS,
  ) {
    this.deadlineScale = readDeadlineScale(env.POOL_DEADLINE_SCALE);
    this.awaitingMs = readAwaitingMs(env.SLOT_AWAITING_TIMEOUT_MS);
    this.leaseMaxMs = leaseMaxMs;
    this.maxConsumerParallel = readMaxConsumerParallel(env.MAX_CONSUMER_PARALLEL);
    this.initialized = this.runtime.runExclusive(async () => {
      this.state = await this.load();
      // Storage may outlive an earlier actor; rebuild every slot actor lazily
      // from the loaded map so no stale context can outlive a load.
      this.slotActors.clear();
      this.reconcileSockets();
      this.restoreDemands();
      pruneProxyRecords(
        this.state.proxies,
        normalizeProxySettings(this.config().proxies),
        Date.now(),
      );
      this.loaded = true;
      await this.persist();
    });
  }

  /** Wait for the constructor's initial load and persist. */
  ready(): Promise<void> {
    return this.initialized;
  }

  private async load(): Promise<StoredState> {
    const stored =
      ((await this.runtime.storage.getPool()) as
        | (StoredState & { version?: number })
        | undefined) ?? null;
    if (stored === null) return emptyState();
    const desired = (stored.desired ?? {}) as Record<string, DesiredEntry>;
    const now = Date.now();
    // Storage outlives code, so never trust a document written by an older shape.
    // A v1 slot carries `phase` and no runtime: intent decides whether it is
    // lost (running) or stopped (stopped), and every runner fact is preserved.
    const slots: Record<string, RuntimeSlotView> = {};
    for (const [slot, value] of Object.entries(stored.slots ?? {})) {
      slots[slot] = migrateSlot(slot, value, desired[slot]?.state ?? "running", now);
    }
    // A record written before probe evidence existed has no country or probe
    // fields; it loads unverified rather than inheriting a writer's `live`.
    const exits: Record<string, ExitRecord> = {};
    for (const [key, value] of Object.entries(stored.exits ?? {})) {
      exits[key] = normaliseStoredRecord(value as Partial<ExitRecord>);
    }
    // A document written before Leases existed simply has none.
    const leases = readStoredLeases(stored.leases);
    return {
      version: 2,
      exits,
      slots,
      // A document written before intent existed simply has none; `running` is the
      // effective default, so no entry is the same as a running intent.
      desired,
      config: readStoredConfig(stored.config),
      commands: (stored.commands ?? []).map((command) => migrateCommand(command, now)),
      leases,
      leaseCounters: readLeaseCounters(stored.leaseCounters, leases.length),
      duplicatesRemoved: stored.duplicatesRemoved ?? 0,
      spawnLedger: readSpawnLedger(stored.spawnLedger, now),
      rootYieldObservations: readRootYieldObservations(stored.rootYieldObservations),
      recentRootIps: readRecentRootIps(stored.recentRootIps, now),
      proxies: readStoredProxyRecords(stored.proxies),
      exitLifetimes: readExitLifetimeEvidence(stored.exitLifetimes),
      exitLifetimeRecords: readExitLifetimeRecords(stored.exitLifetimeRecords),
      removedSlots: readRemovedSlots(stored.removedSlots),
      autoSpawnSuppression: readAutoSpawnSuppression(stored.autoSpawnSuppression),
    };
  }

  /** Record one Exit birth in proxy health and lifetime memory. */
  private noteExitBorn(record: ExitRecord, now: number): void {
    noteExitLifetimeBorn(this.state.exitLifetimeRecords, record, record.firstSeen);
    noteProxyExitBorn(this.state.proxies, record, record.firstSeen, now);
  }

  /**
   * Record one Exit death: accumulate its lifetime for its source, store its
   * died timestamp and mark any matching P2P proxy record died. Every deletion
   * path calls this exactly once.
   */
  private noteExitDied(record: ExitRecord, now: number): void {
    const source: ExitSource = isExitSource(record.source) ? record.source : "tuxler";
    recordExitLifetime(this.state.exitLifetimes, source, record.firstSeen, now);
    noteExitLifetimeDied(this.state.exitLifetimeRecords, record, now);
    noteProxyExitDied(this.state.proxies, record, now);
  }

  /** Live sockets are the truth; a document written before a restart may disagree. */
  private reconcileSockets(): void {
    const now = Date.now();
    // Ownership is the live socket's attachment id, so a close from another
    // socket can be told apart after hibernation.
    const live = new Map<string, string>();
    for (const socket of this.runtime.getWebSockets()) {
      if (this.closingSockets.has(socket)) continue;
      const attachment = this.attachmentFor(socket);
      if (
        attachment?.role === "runner" &&
        attachment.slot !== null &&
        this.slotAvailable(attachment.slot)
      ) {
        live.set(attachment.slot, attachment.socketId);
      }
    }

    for (const [slot, view] of Object.entries(this.state.slots)) {
      const intent = this.state.desired[slot]?.state ?? "running";
      const ownerSocketId = live.get(slot);
      if (ownerSocketId !== undefined) {
        view.ownerSocketId = ownerSocketId;
        view.connected = true;
        if (
          intent === "running" &&
          canAcceptRunnerConnection(view.runtime)
        ) {
          this.applySlotTransition(slot, { type: "RUNNER_CONNECTED", at: now }, now, { touch: false });
        }
        continue;
      }
      const wasAttached = view.connected;
      view.connected = false;
      view.ownerSocketId = null;
      view.egressProxyKey = null;
      if (wasAttached) {
        this.applySlotTransition(slot, { type: "RUNNER_DISCONNECTED", at: now }, now, { touch: false });
        if (intent === "stopped") this.settleStopped(slot, now);
      }
    }

    for (const [slot, socketId] of live) {
      if (this.state.slots[slot] !== undefined) continue;
      const intent = this.state.desired[slot]?.state ?? "running";
      this.ensureView(slot, now, {
        connected: true,
        runtime: intent === "stopped" ? "stopped" : "awaiting-supervisor",
        runtimeSince: now,
        deadlineAt: null,
        ownerSocketId: socketId,
      });
      if (intent === "running") {
        this.applySlotTransition(slot, { type: "RUNNER_CONNECTED", at: now }, now, { touch: false });
      }
    }

    // A Lease cannot outlive the runner socket that serves it. A hibernated
    // socket survives here, so a Slot missing from this set is really gone.
    for (const lease of [...this.state.leases]) {
      if (!live.has(lease.slot)) this.loseLease(lease, "slot-gone");
    }
  }

  /**
   * A socket's attachment, assigning an id on first use. Storage outlives code:
   * an attachment hibernated before ownership existed gets an id and is
   * reserialized instead of being rejected.
   */
  private attachmentFor(socket: PoolSocket): SocketAttachment | null {
    const attachment = socket.deserializeAttachment() as SocketAttachment | null;
    if (attachment === null) return null;
    const role: SocketAttachment["role"] =
      attachment.role === "runner" || attachment.role === "consumer" ? attachment.role : "ui";
    const consumer =
      typeof attachment.consumer === "string" && attachment.consumer !== ""
        ? attachment.consumer
        : null;
    const demand = readAttachmentDemand(attachment.demand, this.maxConsumerParallel);
    // A stored demand is a plain object; compare its fields, never its identity,
    // so a read does not re-serialise an attachment that is already correct.
    const sameDemand =
      demand === null
        ? attachment.demand === null
        : attachment.demand !== null &&
          attachment.demand.parallel === demand.parallel &&
          attachment.demand.country === demand.country;
    if (
      typeof attachment.socketId === "string" &&
      attachment.socketId !== "" &&
      attachment.role === role &&
      attachment.consumer === consumer &&
      sameDemand
    ) {
      return attachment;
    }
    const upgraded: SocketAttachment = {
      socketId:
        typeof attachment.socketId === "string" && attachment.socketId !== ""
          ? attachment.socketId
          : crypto.randomUUID(),
      role,
      slot: attachment.slot ?? null,
      runId: attachment.runId ?? null,
      consumer,
      demand,
    };
    try {
      socket.serializeAttachment(upgraded);
    } catch {
      /* a closed socket cannot persist; the id is still usable this run */
    }
    return upgraded;
  }

  /** Rebuild open demands from the sockets that survived a hibernation. */
  private restoreDemands(): void {
    this.demands.clear();
    for (const socket of this.runtime.getWebSockets()) {
      if (this.closingSockets.has(socket)) continue;
      const attachment = this.attachmentFor(socket);
      if (
        attachment?.role !== "consumer" ||
        attachment.consumer === null ||
        attachment.demand === null
      ) {
        continue;
      }
      this.demands.set(attachment.socketId, {
        socketId: attachment.socketId,
        consumer: attachment.consumer,
        parallel: attachment.demand.parallel,
        country: attachment.demand.country,
      });
    }
  }

  private async persist(): Promise<void> {
    await this.runtime.storage.putPool(this.state);
    await this.armAlarm();
  }

  /** Arm at the nearest window, never later than the reconcile interval. */
  private async armAlarm(): Promise<void> {
    const now = Date.now();
    let target = now + RECONCILE_MS;
    for (const view of Object.values(this.state.slots)) {
      if (view.deadlineAt !== null) target = Math.min(target, view.deadlineAt);
    }
    for (const command of this.state.commands) {
      if (command.status === "delivered" && command.ackDeadlineAt !== null) {
        target = Math.min(target, command.ackDeadlineAt);
      }
    }
    // A Lease ends at its own deadline, so the alarm must wake for it even when
    // the reconcile window is still far away.
    for (const lease of this.state.leases) {
      target = Math.min(target, lease.expiresAt);
    }
    // Never defer an alarm that is already armed sooner: a heartbeat-driven
    // persist recomputes `now + RECONCILE_MS` each time and would otherwise
    // push the reconcile wake-up forward forever.
    const existing = await this.runtime.storage.getAlarm();
    if (existing !== null && existing > now) target = Math.min(target, existing);
    await this.runtime.storage.setAlarm(Math.max(target, now + 1));
  }

  async fetch(request: Request): Promise<Response> {
    if (!this.loaded) await this.runtime.storage.getPool();
    const url = new URL(request.url);
    const path = url.pathname;

    if (path === "/socket") return this.openSocket(request);

    if (path === "/snapshot" && request.method === "GET") {
      return json(this.snapshot());
    }

    if (path === "/list" && request.method === "GET") {
      return json(await this.list());
    }

    if (path === "/config") {
      if (request.method === "GET") return json(this.config());
      if (request.method === "PUT") return this.handleConfig(request);
    }

    if (
      (path === "/proxy-candidates" || path === "/proxies/candidates") &&
      request.method === "GET"
    ) {
      return this.handleProxyCandidates(url);
    }

    if (path === "/exit-fill-candidates" && request.method === "GET") {
      return this.handleExitFillCandidates(url);
    }

    if (request.method !== "POST") return fail("method not allowed", 405);

    let body: unknown;
    try {
      body = await request.json();
    } catch {
      return fail("invalid json");
    }

    switch (path) {
      case "/register":
        return this.handleRegister(body);
      case "/heartbeat":
        return this.handleHeartbeat(body);
      case "/prune":
        return this.handlePrune(body);
      case "/unregister":
        return this.handleUnregister(body);
      case "/command":
        return this.handleCommand(request, body);
      case "/proxy-verdicts":
      case "/proxies/verdicts":
        return this.handleProxyVerdicts(body);
      default:
        return fail("not found", 404);
    }
  }

  // --- registry -----------------------------------------------------------

  /** A refresh of the same held proxy Exit by its owning slot may pass role checks. */
  private isProxyExitRefresh(record: ExitRecord): boolean {
    const existing = this.state.exits[recordKey(record)];
    if (
      existing === undefined ||
      existing.source !== record.source ||
      existing.slot !== record.slot ||
      existing.ip !== record.ip
    ) {
      return false;
    }
    if (record.source === "p2p-residential") {
      return (
        existing.port === record.port &&
        existing.host === record.host &&
        existing.protocol === record.protocol
      );
    }
    // A VPN Gate identity is its hostname, so a moved local tunnel port is still
    // the same node's refresh.
    if (record.source === "vpngate") return existing.host === record.host;
    return false;
  }

  private async handleRegister(body: unknown): Promise<Response> {
    const record = parseRecord((body as { record?: unknown } | null)?.record);
    if (record instanceof Response) return record;
    if (!this.slotAvailable(record.slot)) {
      return fail("register refused: slot is not configured");
    }
    // The boundary refuses before anything is stored: a country mismatch is a
    // fact about the slot's request, not a refresh of an existing exit.
    const refusal = countryRefusal(record, this.state.slots[record.slot]?.country ?? null);
    if (refusal !== null) return fail(`register refused: ${refusal}`);
    if (
      (record.source === "p2p-residential" || record.source === "vpngate") &&
      !this.isProxyExitRefresh(record)
    ) {
      const proxyKey = exitProxyKey(record);
      if (proxyKey !== null) {
        const exclusions = this.proxyRoleExclusions(Date.now());
        if (exclusions.runningEgress.has(proxyKey)) {
          return fail("register refused: proxy is in use as a running slot egress", 409);
        }
        if (exclusions.leased.has(proxyKey)) {
          return fail("register refused: proxy is under an active lease", 409);
        }
      }
    }
    const result = await this.register(record);
    return json(result);
  }

  async register(record: ExitRecord): Promise<RegisterResult> {
    const now = Date.now();
    const key = recordKey(record);
    const existing = this.state.exits[key];
    // A brand-new Tuxler root is one fresh-yield observation: duplicate when a
    // held Tuxler exit already carries its IP, or when this pool saw the IP
    // recently and it has since expired or been evicted (a recycled address
    // brings no fresh yield inside the window). Refreshes of a held exit are not
    // new roots, and a P2P residential Exit is never a Tuxler tree root.
    const tuxlerRoot =
      existing === undefined &&
      record.depth === 0 &&
      (record.source ?? "tuxler") === "tuxler";
    const seenRecently =
      tuxlerRoot &&
      this.state.recentRootIps.some(
        (seen) => seen.ip === record.ip && now - seen.at <= FRESH_YIELD_WINDOW_MS,
      );
    const rootObservation = tuxlerRoot
      ? {
          at: now,
          outcome:
            seenRecently ||
            Object.values(this.state.exits).some((other) => other.ip === record.ip)
              ? ("duplicate" as const)
              : ("fresh" as const),
        }
      : null;
    // A refresh must not make an old exit look new: `firstSeen` is what lets it
    // outrank a fresher copy of the same address.
    const stored: ExitRecord = applyLiveness(
      {
        ...record,
        firstSeen: existing?.firstSeen ?? record.firstSeen,
        lastSeen: now,
      },
      now,
    );
    this.state.exits[key] = stored;

    // A probe that has expired since the last write is no longer live, and an
    // expired exit must not win a duplicate just because its stored flag says so.
    for (const other of Object.values(this.state.exits)) applyLiveness(other, now);
    const { keep, evicted } = reconcile(Object.values(this.state.exits));
    const survived = keep.some((kept) => recordKey(kept) === key);
    // A shadowed newcomer was never held, so it records neither a birth nor a
    // zero-duration death; only a kept record is born and only a previously
    // existing loser dies.
    if (survived) this.noteExitBorn(stored, now);
    for (const loser of evicted) {
      const loserKey = recordKey(loser);
      const wasExisting = loserKey !== key || existing !== undefined;
      delete this.state.exits[loserKey];
      if (wasExisting) this.noteExitDied(loser, now);
      this.state.duplicatesRemoved += 1;
      this.loseExitLeases(loserKey, removalReason(loser));
    }
    if (rootObservation !== null) {
      this.state.rootYieldObservations = [
        ...this.state.rootYieldObservations.filter(
          (observation) => now - observation.at <= FRESH_YIELD_WINDOW_MS,
        ),
        rootObservation,
      ].slice(-500);
      this.state.recentRootIps = [
        ...this.state.recentRootIps.filter(
          (seen) => seen.ip !== record.ip && now - seen.at <= FRESH_YIELD_WINDOW_MS,
        ),
        { ip: record.ip, at: now },
      ].slice(-MAX_RECENT_ROOT_IPS);
    }
    await this.fulfillDemands();
    await this.persist();
    this.broadcast();
    return { status: survived ? "kept" : "shadowed", evicted };
  }

  private async handleHeartbeat(body: unknown): Promise<Response> {
    const slot = (body as { slot?: unknown } | null)?.slot;
    if (typeof slot !== "string" || slot === "") return fail("slot required");
    await this.heartbeat(slot);
    return json({ ok: true });
  }

  async heartbeat(slot: string): Promise<void> {
    const now = Date.now();
    for (const record of Object.values(this.state.exits)) {
      if (record.slot === slot) record.lastSeen = now;
      // A heartbeat says the runner is alive, not that its probe still passes.
      applyLiveness(record, now);
    }
    const view = this.state.slots[slot];
    if (view !== undefined) {
      view.lastSeen = now;
      view.connected = this.runnerSockets(slot).length > 0;
    }
    await this.persist();
    this.broadcast();
  }

  private async handlePrune(body: unknown): Promise<Response> {
    const raw = (body as { ttlMs?: unknown } | null)?.ttlMs;
    const ttlMs = typeof raw === "number" && Number.isFinite(raw) ? raw : DEFAULT_EXIT_TTL_MS;
    const dropped = await this.prune(ttlMs);
    return json(dropped);
  }

  async prune(ttlMs: number): Promise<ExitRecord[]> {
    const now = Date.now();
    const ttl = Math.min(Math.max(ttlMs, 10_000), MAX_EXIT_TTL_MS);
    const dropped: ExitRecord[] = [];
    let changed = false;
    for (const [key, record] of Object.entries(this.state.exits)) {
      if (now - record.lastSeen > ttl) {
        delete this.state.exits[key];
        this.noteExitDied(record, now);
        dropped.push(record);
        this.loseExitLeases(key, removalReason(record));
        changed = true;
      }
    }
    if (
      pruneProxyRecords(
        this.state.proxies,
        normalizeProxySettings(this.config().proxies),
        now,
      ).length > 0
    ) {
      changed = true;
    }
    const configured = new Set(this.config().slots);
    const retention = Math.max(ttl * 2, SLOT_TTL_MS);
    for (const [slot, view] of Object.entries(this.state.slots)) {
      if (isAutoSlotName(slot)) continue;
      if (now - view.lastSeen <= retention) continue;
      const intent = this.state.desired[slot]?.state ?? "running";
      const orphanRunning = intent === "running" && !configured.has(slot);
      // Intent outlives the runtime, but a configured running slot's runtime is
      // the fact we must keep: pruning a `lost` view would re-derive
      // `awaiting-supervisor` with no deadline and make a dead start look like a
      // fresh wait. A running intent the config does not own is a leftover from
      // an older inventory, not a start to protect.
      if (intent === "running" && !orphanRunning) continue;
      if (view.connected) continue;
      delete this.state.slots[slot];
      this.slotActors.delete(slot);
      this.state.spawnLedger = reconcileRunnerMinutes(this.state.spawnLedger, slot, now).ledger;
      this.loseSlotLeases(slot, "slot-gone");
      if (orphanRunning) delete this.state.desired[slot];
      // A deleted slot view changes the snapshot even when no exit went with
      // it, so it must be persisted and pushed like any other mutation.
      changed = true;
    }

    // An orphaned running intent can outlive its view. It would otherwise keep
    // showing as `awaiting-supervisor` forever, so drop it past the same window.
    for (const [slot, entry] of Object.entries(this.state.desired)) {
      if (configured.has(slot) || isAutoSlotName(slot)) continue;
      if (this.state.slots[slot] !== undefined) continue;
      if (entry.state !== "running") continue;
      if (now - entry.updatedAt <= retention) continue;
      delete this.state.desired[slot];
      this.slotActors.delete(slot);
      changed = true;
    }
    if (changed) {
      await this.fulfillDemands();
      await this.persist();
      this.broadcast();
    }
    return dropped;
  }

  async list(): Promise<ExitRecord[]> {
    const now = Date.now();
    return Object.values(this.state.exits).map((record) => ({
      ...record,
      live: isEffectivelyLive(record, now),
    }));
  }

  // --- config -------------------------------------------------------------

  /** The effective document: stored config, or the defaults when none exists. */
  config(): PoolConfig {
    const stored = this.state.config;
    if (stored === null) return defaultPoolConfig(0);
    return {
      slots: [...stored.slots],
      defaults: withSpawnDefaults(stored.defaults),
      proxies: normalizeProxySettings(stored.proxies),
      updatedAt: stored.updatedAt,
    };
  }

  /**
   * The effective auto-spawn, total-slot and tunnel-cap settings with their
   * source. Resolution reads the raw stored config so a legacy document that
   * never carried a field still reports the default source.
   */
  effectiveDefaults(): EffectivePoolDefaults {
    return resolveEffectiveDefaults(this.state.config, this.env);
  }

  /** Prioritized proxy records for the authenticated sweep, credentials included. */
  private handleProxyCandidates(_url: URL): Response {
    const now = Date.now();
    const settings = normalizeProxySettings(this.config().proxies);
    return json(
      proxyCandidatesForSweep(
        this.state.proxies,
        settings,
        now,
        this.activeLeasedProxyKeys(now),
      ),
    );
  }

  /** Proxy keys currently used as a running Slot's Tuxler egress. */
  private runningEgressProxyKeys(): Set<string> {
    const keys = new Set<string>();
    for (const view of Object.values(this.state.slots)) {
      if (view.egressProxyKey === null) continue;
      if (this.runnerSockets(view.slot).length === 0) continue;
      if (view.runtime === "stopped" || view.runtime === "lost") continue;
      const key = readEgressProxyKey(view.egressProxyKey);
      if (key !== null) keys.add(key);
    }
    return keys;
  }

  /** Credential-free proxy keys under an active P2P or VPN Gate consumer Lease. */
  private activeLeasedProxyKeys(now: number): Set<string> {
    const keys = new Set<string>();
    for (const lease of this.state.leases) {
      if (lease.expiresAt <= now) continue;
      const key = proxyKeyFromExitIdentity(lease.exit);
      if (key !== null) keys.add(key);
    }
    return keys;
  }

  /** Active role exclusions for one operation, each set computed once. */
  private proxyRoleExclusions(now: number): {
    runningEgress: Set<string>;
    leased: Set<string>;
  } {
    return {
      runningEgress: this.runningEgressProxyKeys(),
      leased: this.activeLeasedProxyKeys(now),
    };
  }

  /**
   * Authenticated exit-fill candidates: US consumer-ASN proxy memory only, with
   * credentials, excluding cooling records, running Slot egresses, the
   * requesting Runner's own egress and proxies under an active Lease.
   */
  private handleExitFillCandidates(url: URL): Response {
    const now = Date.now();
    const excludeKeys = new Set<string>();
    const egressParam = url.searchParams.get("egress");
    if (egressParam !== null && egressParam.trim() !== "") {
      const key = readEgressProxyKey(egressParam);
      if (key === null) return fail("egress must be a credential-free proxy key");
      excludeKeys.add(key);
    } else {
      const slotParam = url.searchParams.get("slot");
      if (slotParam !== null && slotParam.trim() !== "") {
        const view = this.state.slots[slotParam.trim()];
        const key = view === undefined ? null : readEgressProxyKey(view.egressProxyKey);
        if (key !== null) excludeKeys.add(key);
      }
    }
    const exclusions = this.proxyRoleExclusions(now);
    for (const key of exclusions.runningEgress) excludeKeys.add(key);
    for (const key of exclusions.leased) excludeKeys.add(key);
    const settings = normalizeProxySettings(this.config().proxies);
    return json({
      ...proxyCandidatesForExitFill(this.state.proxies, settings, now, excludeKeys),
      excluded: [...excludeKeys].sort(),
    });
  }

  /** Apply sweep or runner verdict reports to credential-free proxy memory. */
  private async handleProxyVerdicts(body: unknown): Promise<Response> {
    const verdicts = parseProxyVerdictBatch(body);
    if (verdicts === null) return fail("verdict required");
    const now = Date.now();
    const settings = normalizeProxySettings(this.config().proxies);
    for (const verdict of verdicts) {
      applyProxyVerdict(this.state.proxies, verdict, settings, now);
    }
    const pruned = pruneProxyRecords(this.state.proxies, settings, now).length;
    await this.persist();
    this.broadcast();
    return json({ ok: true, updated: verdicts.length, pruned });
  }

  private async handleConfig(request: Request): Promise<Response> {
    let body: unknown;
    try {
      body = await request.json();
    } catch {
      return fail("invalid json");
    }
    // Validate before mutating anything: a refused write changes nothing.
    const error = validatePoolConfig(body);
    if (error !== null) return fail(error);

    const input = body as PoolConfig;
    const now = Date.now();
    const current = this.config();
    const next: PoolConfig = {
      slots: [...input.slots],
      defaults: withSpawnDefaults({
        country: input.defaults.country,
        roots: input.defaults.roots,
        branch: input.defaults.branch,
        holdMinutes: input.defaults.holdMinutes,
        maxCycles: input.defaults.maxCycles,
        autoSpawnEnabled: input.defaults.autoSpawnEnabled,
        maxTotalSlots: input.defaults.maxTotalSlots,
        vpnTunnelCap: input.defaults.vpnTunnelCap,
        runnerMinutesCeilingMinutes: input.defaults.runnerMinutesCeilingMinutes,
        runnerMinutesReserveMinutes: input.defaults.runnerMinutesReserveMinutes,
        refillBudget: input.defaults.refillBudget,
        allowPartiallySpentBucket: input.defaults.allowPartiallySpentBucket,
        demandDrivenGrowth: input.defaults.demandDrivenGrowth,
        branchFloor: input.defaults.branchFloor,
      }),
      proxies: normalizeProxySettings(input.proxies),
      // The server owns the timestamp; a client cannot backdate a write.
      updatedAt: now,
    };

    await this.applyConfig(current, next, request, now);
    return json(next);
  }

  /**
   * Inventory diff. Adding a slot is intent only; removing one is a hard
   * delete of its config entry, intent, runtime view, exits, leases, spawn
   * ledger reservation and slot actor. An attached Runner still receives the
   * existing stop Command so Command history records the removal.
   */
  private async applyConfig(
    current: PoolConfig,
    next: PoolConfig,
    request: Request,
    now: number,
  ): Promise<void> {
    const before = new Set(current.slots);
    const after = new Set(next.slots);
    const issuedBy = request.headers.get("x-pool-role") === "runner" ? "runner" : "ui";

    for (const slot of next.slots) {
      if (before.has(slot)) continue;
      delete this.state.removedSlots[slot];
      // Adding a slot is intent only, and the runtime waits without a deadline
      // because nothing was dispatched.
      const accepted = this.applySlotTransition(slot, { type: "CONFIG_ADDED", at: now }, now);
      if (!accepted) {
        this.setDesired(slot, "running", now);
        this.ensureView(slot, now, {
          runtime: "awaiting-supervisor",
          runtimeSince: now,
          deadlineAt: null,
        });
      }
    }
    const previousEffective = this.effectiveDefaults();
    const nextEffective = resolveEffectiveDefaults(next, this.env);
    if (
      this.state.autoSpawnSuppression !== null &&
      (previousEffective.autoSpawnEnabled.value !== nextEffective.autoSpawnEnabled.value ||
        previousEffective.maxTotalSlots.value !== nextEffective.maxTotalSlots.value)
    ) {
      // Toggling auto-spawn or changing the ceiling is the operator's explicit
      // resume signal: clear the stop/drain suppression and reconcile again.
      this.state.autoSpawnSuppression = null;
    }
    this.state.config = next;

    for (const slot of current.slots) {
      if (after.has(slot)) continue;
      await this.removeSlotEverywhere(slot, issuedBy, now);
    }
    await this.cleanupStaleSlots(issuedBy, now);
    await this.reconcileAutoSlots(now);

    await this.persist();
    this.broadcast();
  }

  /** Every Slot name still referenced by Pool state outside the configured inventory. */
  private staleSlotNames(configured: ReadonlySet<string>): string[] {
    const names = new Set<string>();
    for (const slot of Object.keys(this.state.slots)) names.add(slot);
    for (const slot of Object.keys(this.state.desired)) names.add(slot);
    for (const record of Object.values(this.state.exits)) names.add(record.slot);
    for (const lease of this.state.leases) names.add(lease.slot);
    for (const reservation of this.state.spawnLedger.reservations) {
      names.add(reservation.slot);
    }
    for (const slot of this.slotActors.keys()) names.add(slot);
    return [...names].filter(
      (slot) => !configured.has(slot) && this.state.removedSlots[slot] === undefined,
    );
  }

  /**
   * Auto-clean stale Slot state whose name is absent from config.slots, using
   * the same hard-delete path as an operator removal. Configured stopped Slots
   * stay; Command history is never pruned.
   */
  private async cleanupStaleSlots(issuedBy: string, now: number): Promise<boolean> {
    // A pool with no stored config yet has only synthetic defaults and may hold
    // pre-config runtime slots; cleanup starts once a config is stored.
    if (this.state.config === null) return false;
    const configured = new Set(this.config().slots);
    const stale = this.staleSlotNames(configured).filter(
      (slot) =>
        !isAutoSlotName(slot) &&
        (issuedBy !== "alarm" || /^slot-[a-z0-9-]{1,24}$/.test(slot)),
    );
    for (const slot of stale) {
      await this.removeSlotEverywhere(slot, issuedBy, now);
    }
    return stale.length > 0;
  }

  /**
   * Hard-delete one Slot's entire Pool state. When a Runner socket is attached
   * the existing stop Command is delivered and recorded first; every Lease on
   * the Slot ends as `slot-gone`, and the Slot joins the removed-slot tombstone
   * set so a late Runner cannot recreate it.
   */
  private async removeSlotEverywhere(
    slot: string,
    issuedBy: string,
    now: number,
  ): Promise<StoredCommand | null> {
    const view = this.state.slots[slot];
    const runId = view?.runId ?? null;
    let stopCommand: StoredCommand | null = null;
    if (this.runnerSockets(slot).length > 0) {
      const command = this.newCommand("stop", slot, null, null, issuedBy, now);
      this.deliver(command, now);
      this.recordCommand(command);
      stopCommand = command;
    }
    await this.hardDeleteSlot(slot, runId, now);
    return stopCommand;
  }

  /**
   * Hard-delete one Slot's Pool state without creating a command. Callers that
   * need a stop delivered to an attached Runner do so before calling this.
   */
  private async hardDeleteSlot(
    slot: string,
    runId: string | null,
    now: number,
  ): Promise<void> {
    // Tombstone before awaiting the GitHub cancel so a late Runner cannot slip
    // in during the network wait and recreate the Slot.
    this.state.removedSlots[slot] = now;
    await this.cancelSlotWorkflowRun(slot, runId);
    this.loseSlotLeases(slot, "slot-gone");
    for (const [key, record] of Object.entries(this.state.exits)) {
      if (record.slot !== slot) continue;
      delete this.state.exits[key];
      this.noteExitDied(record, now);
    }
    delete this.state.slots[slot];
    delete this.state.desired[slot];
    this.slotActors.delete(slot);
    this.state.spawnLedger = releaseRunnerMinutes(this.state.spawnLedger, slot, now);
  }

  /**
   * Whether a Slot may attach, report or accept a command. A hard-deleted Slot
   * leaves a tombstone, so a late Runner cannot resurrect it; a Slot never
   * removed from inventory keeps the permissive pre-existing shape.
   */
  private slotAvailable(slot: string): boolean {
    return this.state.removedSlots[slot] === undefined;
  }

  private async handleUnregister(body: unknown): Promise<Response> {
    const input = (body ?? {}) as {
      ip?: unknown;
      port?: unknown;
      slot?: unknown;
      identity?: unknown;
      probeFailure?: unknown;
      probeOk?: unknown;
      lastProbeAt?: unknown;
      probeExpiresAt?: unknown;
    };
    if (typeof input.ip !== "string" || input.ip === "") return fail("ip required");
    if (typeof input.port !== "number" || !Number.isInteger(input.port)) {
      return fail("port required");
    }
    if (typeof input.slot !== "string" || input.slot === "") return fail("slot required");
    if (
      input.identity !== undefined &&
      (typeof input.identity !== "string" || input.identity === "")
    ) {
      return fail("identity must be a non-empty string");
    }
    let probe: UnregisterProbeState | undefined;
    if (
      input.probeFailure !== undefined ||
      input.probeOk !== undefined ||
      input.lastProbeAt !== undefined ||
      input.probeExpiresAt !== undefined
    ) {
      if (
        input.probeFailure !== undefined &&
        input.probeFailure !== null &&
        typeof input.probeFailure !== "string"
      ) {
        return fail("probeFailure must be a string or null");
      }
      if (input.probeOk !== undefined && typeof input.probeOk !== "boolean") {
        return fail("probeOk must be a boolean");
      }
      if (
        input.lastProbeAt !== undefined &&
        input.lastProbeAt !== null &&
        typeof input.lastProbeAt !== "number"
      ) {
        return fail("lastProbeAt must be a number or null");
      }
      if (
        input.probeExpiresAt !== undefined &&
        input.probeExpiresAt !== null &&
        typeof input.probeExpiresAt !== "number"
      ) {
        return fail("probeExpiresAt must be a number or null");
      }
      probe = {
        ...(input.probeFailure === undefined
          ? {}
          : { probeFailure: input.probeFailure as string | null }),
        ...(input.probeOk === undefined ? {} : { probeOk: input.probeOk as boolean }),
        ...(input.lastProbeAt === undefined
          ? {}
          : { lastProbeAt: input.lastProbeAt as number | null }),
        ...(input.probeExpiresAt === undefined
          ? {}
          : { probeExpiresAt: input.probeExpiresAt as number | null }),
      };
    }
    const request: UnregisterRequest = {
      ip: input.ip,
      port: input.port,
      slot: input.slot,
      ...(input.identity === undefined ? {} : { identity: input.identity as string }),
      ...(probe === undefined ? {} : { probe }),
    };
    const removed = await this.unregister(request);
    return json({ removed });
  }

  /** Only the slot holding the exit may remove it, so a loser cannot delete a win. */
  async unregister(request: UnregisterRequest): Promise<boolean> {
    const key = request.identity ?? `${request.ip}:${request.port}`;
    const record = this.state.exits[key];
    if (record === undefined || record.slot !== request.slot) return false;
    const probe = request.probe;
    if (probe !== undefined) {
      if (probe.probeFailure !== undefined) record.probeFailure = probe.probeFailure;
      if (probe.probeOk !== undefined) record.probeOk = probe.probeOk;
      if (probe.lastProbeAt !== undefined) record.lastProbeAt = probe.lastProbeAt;
      if (probe.probeExpiresAt !== undefined) record.probeExpiresAt = probe.probeExpiresAt;
      applyLiveness(record, Date.now());
    }
    delete this.state.exits[key];
    this.noteExitDied(record, Date.now());
    this.loseExitLeases(key, removalReason(record));
    await this.fulfillDemands();
    await this.persist();
    this.broadcast();
    return true;
  }

  // --- commands -----------------------------------------------------------

  private async handleCommand(request: Request, body: unknown): Promise<Response> {
    const input = (body ?? {}) as CommandRequest;
    const action = input.action;
    if (action !== "start" && action !== "stop" && action !== "rotate" && action !== "drain") {
      return fail("unknown action");
    }
    if (action !== "start" && (typeof input.slot !== "string" || input.slot === "")) {
      return fail("slot required");
    }
    // The worker forwards the verified role; a body field is never trusted.
    const issuedBy = request.headers.get("x-pool-role") === "runner" ? "runner" : "ui";
    const command = await this.command({
      action,
      ...(typeof input.slot === "string" ? { slot: input.slot } : {}),
      ...(typeof input.arg === "string" ? { arg: input.arg } : {}),
      ...(typeof input.params === "object" && input.params !== null
        ? { params: input.params }
        : {}),
    }, issuedBy);
    const status = command.status === "failed" ? 502 : 202;
    return json(command, status);
  }

  async command(request: CommandRequest, issuedBy = "ui"): Promise<CommandRecord> {
    const now = Date.now();
    const command = this.newCommand(
      request.action,
      request.slot ?? null,
      request.arg ?? null,
      request.params ?? null,
      issuedBy,
      now,
    );
    if (command.slot !== null && !this.slotAvailable(command.slot)) {
      this.failCommand(command, "slot is not configured");
      this.recordCommand(command);
      await this.persist();
      this.broadcast();
      return toWireCommand(command);
    }

    switch (request.action) {
      case "start": {
        // Country rides as `arg`; numeric parameters ride as `params`. Validate
        // both before asking the machine, so a bad value changes nothing and
        // dispatches nothing.
        const countryError =
          request.arg === undefined ? null : validateCountry(request.arg);
        const invalid = countryError ?? validateStartParams(request.params ?? {});
        if (invalid !== null) {
          this.failCommand(command, invalid);
          break;
        }
        const slot = command.slot;
        if (slot === null) {
          this.failCommand(command, "slot required");
          break;
        }
        const decision = this.actionFor(slot, "start", now);
        if (!decision.enabled) {
          this.failCommand(command, decision.reason ?? "start refused");
          break;
        }
        // Acceptance is the transition, and only then does the dispatch happen.
        if (!this.applySlotTransition(slot, { type: "START_ACCEPTED" }, now)) {
          this.failCommand(command, decision.reason ?? "start refused");
          break;
        }
        await this.dispatch(command);
        break;
      }
      case "stop": {
        const slot = command.slot;
        if (slot === null) {
          this.failCommand(command, "slot required");
          break;
        }
        const decision = this.actionFor(slot, "stop", now);
        if (!decision.enabled) {
          this.failCommand(command, decision.reason ?? "stop refused");
          break;
        }
        // A stop with no view and no runner leaves no runtime view: the intent
        // is the whole fact, and the snapshot derives `stopped` from it.
        if (
          !this.applySlotTransition(
            slot,
            { type: "STOP_ACCEPTED" },
            now,
            { materialise: this.state.slots[slot] !== undefined },
          )
        ) {
          this.failCommand(command, decision.reason ?? "stop refused");
          break;
        }
        const operatorAutoStop = isAutoSlotName(slot) && issuedBy !== "alarm";
        if (operatorAutoStop) {
          this.state.autoSpawnSuppression = {
            reason: "operator-stop",
            slot,
            at: now,
          };
        }
        if (this.runnerSockets(slot).length === 0) {
          // Nothing to deliver: durable intent already is the ack.
          command.status = "acked";
          command.result = "stopped; no runner connected";
          command.ackDeadlineAt = null;
        } else {
          this.deliver(command, now);
        }
        if (operatorAutoStop) {
          // Stopping an ephemeral auto slot removes it, unlike a declared
          // slot whose stopped intent must persist in inventory.
          const runId = this.state.slots[slot]?.runId ?? null;
          await this.hardDeleteSlot(slot, runId, now);
        }
        break;
      }
      default: {
        const slot = command.slot;
        if (slot === null) {
          this.failCommand(command, "slot required");
          break;
        }
        // Drain and rotate act on a live runner; intent is left alone.
        const decision = this.actionFor(slot, request.action, now);
        if (!decision.enabled) {
          this.failCommand(command, decision.reason ?? `${request.action} refused`);
          break;
        }
        this.deliver(command, now);
        if (
          request.action === "drain" &&
          command.status !== "failed" &&
          isAutoSlotName(slot) &&
          issuedBy !== "alarm"
        ) {
          // Operator drain of an auto slot retires it and pauses auto-spawn;
          // other live auto slots are not touched by the suppression.
          this.state.autoSpawnSuppression = {
            reason: "operator-drain",
            slot,
            at: now,
          };
          const reason = this.autoSpawnSuppressionReason() ?? "auto-spawn-suppressed-operator-drain";
          const view = this.ensureView(slot, now);
          view.autoRetireReason = reason;
          view.poolSpawnDecision = this.autoRetireDecision(reason, slot, now);
        }
      }
    }

    this.recordCommand(command);
    await this.persist();
    this.broadcast();
    return toWireCommand(command);
  }

  private newCommand(
    action: CommandAction,
    slot: string | null,
    arg: string | null,
    params: StartParams | null,
    issuedBy: string,
    now: number,
  ): StoredCommand {
    return {
      id: crypto.randomUUID(),
      action,
      slot,
      arg,
      params,
      issuedAt: now,
      issuedBy,
      status: "queued",
      result: null,
      ackDeadlineAt: null,
      landedRuntime: null,
      deliveredTo: null,
    };
  }

  private recordCommand(command: StoredCommand): void {
    this.state.commands = [...this.state.commands, command].slice(-MAX_COMMANDS);
  }

  private failCommand(command: StoredCommand, result: string): void {
    command.status = "failed";
    command.result = result;
    command.ackDeadlineAt = null;
  }

  /** Record durable intent; only an accepted intent transition calls this. */
  private setDesired(slot: string, state: DesiredEntry["state"], now: number): void {
    this.state.desired[slot] = { state, updatedAt: now };
  }

  /** The machine's current state for a slot, including an intent-only slot. */
  private slotStateFor(slot: string, now: number): SlotState {
    const entry = this.state.desired[slot];
    const intent = entry?.state ?? "running";
    const view = this.state.slots[slot];
    if (view === undefined) {
      return {
        intent,
        runtime: intent === "stopped" ? "stopped" : "awaiting-supervisor",
        runtimeSince: entry?.updatedAt ?? now,
        deadlineAt: null,
      };
    }
    return {
      intent,
      runtime: view.runtime,
      runtimeSince: view.runtimeSince,
      deadlineAt: view.deadlineAt,
    };
  }

  private ensureView(
    slot: string,
    now: number,
    seed: Partial<RuntimeSlotView> = {},
  ): RuntimeSlotView {
    const existing = this.state.slots[slot];
    if (existing !== undefined) return existing;
    const intent = this.state.desired[slot]?.state ?? "running";
    const view: RuntimeSlotView = {
      slot,
      bucket: null,
      egressProxyKey: null,
      country: null,
      connected: false,
      leasable: 0,
      uniqueIps: 0,
      changesSpent: 0,
      allowance: null,
      runId: null,
      gateway: null,
      channel: null,
      gatewayReason: null,
      holdUntil: null,
      supplyReason: null,
      cooldownEndsAt: null,
      cooldownsUsed: 0,
      spawnDecision: null,
      runnerMinutes: null,
      tunnelHealth: null,
      poolSpawnDecision: null,
      autoRetireReason: null,
      connectedAt: null,
      lastSeen: now,
      runtime: intent === "stopped" ? "stopped" : "awaiting-supervisor",
      runtimeSince: now,
      deadlineAt: null,
      ownerSocketId: null,
      ...seed,
    };
    this.state.slots[slot] = view;
    // A slot created from intent-only state must not keep an actor built from
    // that older context; the next transition rebuilds it from this view.
    this.slotActors.delete(slot);
    return view;
  }

  /** The live actor for a slot, built lazily from its persisted state. */
  private actorFor(slot: string, now: number): SlotActor {
    const existing = this.slotActors.get(slot);
    if (existing !== undefined) return existing;
    const actor = createSlotActor(this.slotStateFor(slot, now), {
      deadlineScale: this.deadlineScale,
      awaitingMs: this.awaitingMs,
    });
    this.slotActors.set(slot, actor);
    return actor;
  }

  /**
   * Drive the slot actor and write its result back. `touch` is false during
   * load reconciliation so an old view's `lastSeen` still expires normally;
   * `materialise` is false when acceptance must change no view (a stop with no
   * runner leaves intent as the whole fact).
   */
  private applySlotTransition(
    slot: string,
    event: Parameters<typeof sendSlotEvent>[1],
    now: number,
    options: { touch?: boolean; materialise?: boolean } = {},
  ): boolean {
    const touch = options.touch ?? true;
    const materialise = options.materialise ?? true;
    const before = this.slotStateFor(slot, now);
    const actor = this.actorFor(slot, now);
    if (!sendSlotEvent(actor, event, now)) return false;
    const after = slotState(actor.getSnapshot());

    if (after.intent !== before.intent) {
      this.setDesired(slot, after.intent, now);
    }
    const existing = this.state.slots[slot];
    if (existing === undefined && !materialise) return true;
    const view = existing ?? this.ensureView(slot, now);
    view.runtime = after.runtime;
    view.runtimeSince = after.runtimeSince;
    view.deadlineAt = after.deadlineAt;
    view.connected = this.runnerSockets(slot).length > 0;
    if (touch) view.lastSeen = now;
    return true;
  }

  /** Bring a stopped intent to rest after its runner has gone. */
  private settleStopped(slot: string, now: number): void {
    const runtime = this.slotStateFor(slot, now).runtime;
    if (runtime === "stopped") return;
    if (runtime === "stopping") {
      this.applySlotTransition(slot, { type: "COMMAND_ACKED", at: now }, now, { touch: false });
      return;
    }
    if (runtime === "building" || runtime === "holding" || runtime === "draining") {
      // Any attached runtime retires through stopping.
      this.applySlotTransition(slot, { type: "CONFIG_REMOVED", at: now }, now, { touch: false });
      this.applySlotTransition(slot, { type: "COMMAND_ACKED", at: now }, now, { touch: false });
      return;
    }
    if (runtime === "awaiting-supervisor" || runtime === "lost") {
      this.applySlotTransition(slot, { type: "CONFIG_REMOVED", at: now }, now, { touch: false });
    }
  }

  /** Every action the machine would decide, in its published order. */
  private actionsFor(slot: string, now: number): SlotActionView[] {
    const view = this.state.slots[slot];
    return slotActions(this.slotStateFor(slot, now), {
      connected: this.runnerSockets(slot).length > 0,
      allowance: view?.allowance ?? null,
    });
  }

  private actionFor(
    slot: string,
    action: CommandAction,
    now: number,
  ): SlotActionView {
    return (
      this.actionsFor(slot, now).find((entry) => entry.action === action) ?? {
        action,
        enabled: false,
        label: action,
        reason: "unknown action",
      }
    );
  }

  /** Send a command to the runner socket that owns the slot. */
  private deliver(command: StoredCommand, now: number): void {
    const slot = command.slot;
    if (slot === null) {
      this.failCommand(command, "slot required");
      return;
    }
    const entries = this.runnerSocketEntries(slot);
    if (entries.length === 0) {
      this.failCommand(command, "slot is not connected");
      return;
    }
    const view = this.state.slots[slot];
    const owner =
      entries.find((entry) => entry.attachment.socketId === view?.ownerSocketId) ?? entries[0];
    if (owner === undefined) {
      this.failCommand(command, "slot is not connected");
      return;
    }
    const runtime = this.slotStateFor(slot, now).runtime;
    const transition = applyCommandEvent(
      { status: "queued", deadlineAt: null, result: null },
      { type: "DELIVERED", runtime, at: now },
      now,
    );
    if (!transition.accepted) {
      this.failCommand(command, "command could not be delivered");
      return;
    }
    // Delivery is not confirmation: the slot moves only when the runner acks or
    // reports, so the cockpit never shows an optimistic state.
    command.status = transition.state.status;
    command.result = transition.state.result;
    // The command machine picks the window from the landed runtime; the test
    // scale applies to it exactly as it applies to the slot windows.
    command.ackDeadlineAt =
      transition.state.deadlineAt === null
        ? null
        : now + (transition.state.deadlineAt - now) * this.deadlineScale;
    command.landedRuntime = runtime;
    // Only the socket that received the command may settle it. The owner is
    // recorded on the slot so a reconnecting close cannot steal the claim.
    command.deliveredTo = owner.attachment.socketId;
    if (view !== undefined && view.ownerSocketId === null) {
      view.ownerSocketId = owner.attachment.socketId;
    }
    this.send(owner.ws, { type: "command", command: toWireCommand(command) });
  }

  /** `start` goes to GitHub, because a slot with no runner has no socket. */
  private async dispatch(command: StoredCommand): Promise<void> {
    const slot = command.slot;
    if (slot === null) {
      this.failCommand(command, "slot required");
      return;
    }
    // Refuse before touching the network: a second run would race the first.
    if (this.runnerSockets(slot).length > 0) {
      const failedAt = Date.now();
      this.applySlotTransition(slot, { type: "DISPATCH_FAILED", at: failedAt }, failedAt);
      this.failCommand(command, "slot is already connected");
      return;
    }
    const token = this.env.GITHUB_DISPATCH_TOKEN;
    const repo = this.env.GITHUB_REPO;
    if (token === undefined || token === "" || repo === undefined || repo === "") {
      const failedAt = Date.now();
      this.applySlotTransition(slot, { type: "DISPATCH_FAILED", at: failedAt }, failedAt);
      this.failCommand(command, "workflow dispatch is not configured");
      return;
    }

    // The pool is the sole dispatcher, so every spawn — a manual start, an
    // alarm replacement, a self-recycle — passes this one policy gate. The
    // decision is stored on the slot for the cockpit; only an approval
    // reserves runner-minutes and reaches GitHub.
    const now = Date.now();
    this.state.spawnLedger = rollRunnerMinutesLedger(this.state.spawnLedger, now);
    const effective = this.effectiveDefaults();
    const policy = spawnPolicyConfig(this.config().defaults, effective.maxTotalSlots.value);
    // The reserve derives from this dispatch's own hold (build window +
    // hold + setup, floored at the configured reserve), so a long hold
    // reserves what its cycle can burn instead of the fixed default.
    const dispatchHoldMinutes =
      command.params?.holdMinutes ?? this.config().defaults.holdMinutes;
    const reserveMinutes = effectiveRunnerMinutesReserve(
      dispatchHoldMinutes,
      this.config().defaults.runnerMinutesReserveMinutes,
    );
    // A previous cycle's reservation for this slot settles to its actual
    // elapsed minutes when this replacement dispatch is approved: projects
    // the decision against reconciled actuals first, and only an approval
    // applies the settlement (a refusal leaves the reservation standing
    // for a reconnecting runner or the deadline/prune paths).
    const priorSettlement = this.state.spawnLedger.reservations.some(
      (reservation) => reservation.slot === slot,
    )
      ? reconcileRunnerMinutes(this.state.spawnLedger, slot, now)
      : null;
    const ledgerForDecision = priorSettlement?.ledger ?? this.state.spawnLedger;
    const minutes = runnerMinutesView(
      ledgerForDecision,
      policy.runnerMinutesCeilingMinutes,
      now,
    );
    const decision = decideSpawn({
      concurrentRunners: this.concurrentRunnerCount(now, slot),
      inventory: this.snapshot().counts.leasable,
      demand: this.totalDemand(),
      freshYield: deriveFreshYield(
        this.state.rootYieldObservations,
        isSupplyHealthy(
          Object.entries(this.state.slots).map(([name, view]) => ({
            connected: this.runnerSockets(name).length > 0,
            allowance: view.allowance,
            supplyReason: view.supplyReason,
          })),
        ),
        now,
      ),
      consumedMinutes: minutes.consumedMinutes,
      reservedMinutes: minutes.reservedMinutes,
      config: policy,
      holdMinutes: dispatchHoldMinutes,
      reserveMinutes,
      ...(isAutoSlotName(slot) ? { autoCapacity: true } : {}),
    });
    this.ensureView(slot, now).poolSpawnDecision = decision;
    if (decision.outcome !== "approved") {
      this.applySlotTransition(slot, { type: "DISPATCH_FAILED", at: now }, now);
      this.failCommand(command, decision.reason);
      return;
    }
    this.state.spawnLedger = reserveRunnerMinutes(ledgerForDecision, slot, reserveMinutes, now);

    const workflow = this.env.SLOT_WORKFLOW ?? "slot.yml";
    // The cockpit's values win; anything it omitted comes from the pool config,
    // never from the workflow's own defaults, so an edited default is honoured.
    const inputs = buildDispatchInputs(
      slot,
      command.arg,
      command.params,
      this.config().defaults,
      effective,
    );
    const apiBase = (this.env.GITHUB_API_BASE ?? "https://api.github.com").replace(/\/+$/, "");
    try {
      const response = await this.githubFetch(
        `${apiBase}/repos/${repo}/actions/workflows/${workflow}/dispatches`,
        {
          method: "POST",
          headers: {
            authorization: `Bearer ${token}`,
            accept: "application/vnd.github+json",
            "x-github-api-version": "2022-11-28",
            "content-type": "application/json",
            "user-agent": "tuxpool-edge",
          },
          body: JSON.stringify({ ref: this.env.GITHUB_REF ?? "main", inputs }),
        },
      );
      if (!response.ok) {
        this.state.spawnLedger = releaseRunnerMinutes(this.state.spawnLedger, slot, Date.now());
        const failedAt = Date.now();
        this.applySlotTransition(slot, { type: "DISPATCH_FAILED", at: failedAt }, failedAt);
        this.failCommand(
          command,
          describeDispatchFailure(response.status, await readDispatchDetail(response)),
        );
        return;
      }
      // The dispatch is not a report: the slot stays awaiting a runner until one
      // connects. The command itself is delivered with no acknowledgement window.
      command.status = "delivered";
      command.result = "workflow dispatched";
      command.ackDeadlineAt = null;
    } catch (error) {
      this.state.spawnLedger = releaseRunnerMinutes(this.state.spawnLedger, slot, Date.now());
      const failedAt = Date.now();
      this.applySlotTransition(slot, { type: "DISPATCH_FAILED", at: failedAt }, failedAt);
      this.failCommand(
        command,
        isAbortError(error)
          ? `dispatch failed (timed out after ${DISPATCH_TIMEOUT_MS}ms)`
          : `dispatch failed (${(error as Error).message})`,
      );
    }
  }

  /** One GitHub call with a bound, so a hung request cannot stall a pass. */
  private async githubFetch(url: string, init: RequestInit): Promise<Response> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), DISPATCH_TIMEOUT_MS);
    try {
      return await fetch(url, { ...init, signal: controller.signal });
    } finally {
      clearTimeout(timer);
    }
  }

  /**
   * The slot workflow's recent runs as GitHub sees them now, or `null` when
   * that cannot be known (no transport, a refusal, a timeout, bad shape).
   * `null` is no evidence: the awaiting deadline decides on its own.
   */
  private async liveGitHubRuns(): Promise<LiveRun[] | null> {
    if (!this.canDispatch()) return null;
    const token = this.env.GITHUB_DISPATCH_TOKEN as string;
    const repo = this.env.GITHUB_REPO as string;
    const workflow = this.env.SLOT_WORKFLOW ?? "slot.yml";
    const apiBase = (this.env.GITHUB_API_BASE ?? "https://api.github.com").replace(/\/+$/, "");
    try {
      const response = await this.githubFetch(
        `${apiBase}/repos/${repo}/actions/workflows/${workflow}/runs?per_page=100`,
        {
          method: "GET",
          headers: {
            authorization: `Bearer ${token}`,
            accept: "application/vnd.github+json",
            "x-github-api-version": "2022-11-28",
            "user-agent": "tuxpool-edge",
          },
        },
      );
      if (!response.ok) return null;
      const parsed = (await response.json()) as { workflow_runs?: unknown };
      if (!Array.isArray(parsed.workflow_runs)) return null;
      return parsed.workflow_runs.flatMap((run): LiveRun[] => {
        if (run === null || typeof run !== "object") return [];
        const entry = run as Record<string, unknown>;
        if (typeof entry.name !== "string" || typeof entry.status !== "string") return [];
        return [{ displayTitle: entry.name, status: entry.status }];
      });
    } catch {
      return null;
    }
  }

  /**
   * Cancel the queued or in-progress workflow run correlated to a removed Slot.
   * A stored run id is cancelled directly; otherwise the workflow's live runs
   * are matched by their display title for this Slot only. Every failure is
   * logged without credentials and never blocks removal.
   */
  private async cancelSlotWorkflowRun(slot: string, runId: string | null): Promise<void> {
    const token = this.env.GITHUB_DISPATCH_TOKEN;
    const repo = this.env.GITHUB_REPO;
    if (token === undefined || token === "" || repo === undefined || repo === "") return;
    const workflow = this.env.SLOT_WORKFLOW ?? "slot.yml";
    const apiBase = (this.env.GITHUB_API_BASE ?? "https://api.github.com").replace(/\/+$/, "");
    const headers = {
      authorization: `Bearer ${token}`,
      accept: "application/vnd.github+json",
      "x-github-api-version": "2022-11-28",
      "user-agent": "tuxpool-edge",
    };
    const cancel = async (id: string): Promise<void> => {
      try {
        const response = await this.githubFetch(
          `${apiBase}/repos/${repo}/actions/runs/${encodeURIComponent(id)}/cancel`,
          { method: "POST", headers },
        );
        if (!response.ok) {
          console.error(`slot-cancel-failed slot=${slot} run=${id}: HTTP ${response.status}`);
        }
      } catch (error) {
        console.error(
          `slot-cancel-failed slot=${slot} run=${id}: ${
            isAbortError(error) ? "timed out" : "network error"
          }`,
        );
      }
    };

    const storedRunId = runId === null ? "" : runId.trim();
    if (storedRunId !== "") {
      await cancel(storedRunId);
      return;
    }

    try {
      const response = await this.githubFetch(
        `${apiBase}/repos/${repo}/actions/workflows/${workflow}/runs?per_page=100`,
        { method: "GET", headers },
      );
      if (!response.ok) {
        console.error(`slot-cancel-failed slot=${slot}: run lookup HTTP ${response.status}`);
        return;
      }
      const parsed = (await response.json()) as { workflow_runs?: unknown };
      if (!Array.isArray(parsed.workflow_runs)) {
        console.error(`slot-cancel-failed slot=${slot}: invalid run lookup body`);
        return;
      }
      const workflowSlot = workflowSlotName(slot);
      const matching: string[] = [];
      for (const raw of parsed.workflow_runs) {
        if (raw === null || typeof raw !== "object") continue;
        const entry = raw as Record<string, unknown>;
        const id =
          typeof entry.id === "number"
            ? String(entry.id)
            : typeof entry.id === "string"
              ? entry.id
              : null;
        const displayTitle =
          typeof entry.display_title === "string"
            ? entry.display_title
            : typeof entry.name === "string"
              ? entry.name
              : "";
        const status = typeof entry.status === "string" ? entry.status : "";
        if (
          id !== null &&
          isSlotRunAlive({ displayTitle, status }, workflowSlot)
        ) {
          matching.push(id);
        }
      }
      for (const id of matching) await cancel(id);
    } catch (error) {
      console.error(
        `slot-cancel-failed slot=${slot}: ${isAbortError(error) ? "timed out" : "network error"}`,
      );
    }
  }

  // --- sockets ------------------------------------------------------------

  private openSocket(request: Request): Response {
    if (request.headers.get("upgrade")?.toLowerCase() !== "websocket") {
      return fail("expected a websocket upgrade", 426);
    }
    const role =
      request.headers.get("x-pool-role") === "runner"
        ? "runner"
        : request.headers.get("x-pool-role") === "consumer"
          ? "consumer"
          : "ui";
    const slot = request.headers.get("x-pool-slot");
    const runId = request.headers.get("x-pool-run-id");
    const attachment: SocketAttachment = {
      socketId: crypto.randomUUID(),
      role,
      slot: role === "runner" ? slot : null,
      runId,
      consumer: role === "consumer" ? this.nextConsumerLabel() : null,
      demand: null,
    };

    // A removed or unconfigured slot cannot resurrect through a late Runner.
    if (role === "runner" && slot !== null && !this.slotAvailable(slot)) {
      return fail("slot is not configured", 409);
    }
    // A slot holds one runner. Refuse the second before accepting the upgrade so
    // the existing socket keeps ownership and the caller sees a clear 409.
    if (role === "runner" && slot !== null && this.runnerSocketEntries(slot).length > 0) {
      return fail("slot already has a runner", 409);
    }

    const { client, server } = this.runtime.createWebSocketPair();
    this.runtime.acceptWebSocket(server);
    server.serializeAttachment(attachment);

    if (role === "runner" && slot !== null) {
      const now = Date.now();
      const view = this.ensureView(slot, now);
      view.bucket = request.headers.get("x-pool-bucket") ?? view.bucket ?? null;
      view.country = request.headers.get("x-pool-country") ?? view.country ?? null;
      view.egressProxyKey = null;
      view.connected = true;
      view.ownerSocketId = attachment.socketId;
      view.runId = runId ?? view.runId ?? null;
      view.connectedAt = now;
      view.lastSeen = now;
      // A new incarnation owns the slot now (a second live runner is refused
      // above, so an accepted runner is never the predecessor): the stored
      // gateway and hold are the predecessor's facts and must not be issued
      // against until this incarnation's first report replaces both — every
      // runner publish carries both, so that report restores them together.
      // Clearing the view only stops new issuance; Leases already issued keep
      // their tokens.
      view.gateway = null;
      view.holdUntil = null;
      const intent = this.state.desired[slot]?.state ?? "running";
      if (intent === "running" && canAcceptRunnerConnection(view.runtime)) {
        this.applySlotTransition(slot, { type: "RUNNER_CONNECTED", at: now }, now);
      }
      void this.persist();
    }

    const hello: ServerMessage = {
      type: "hello",
      role,
      slot,
      snapshot: role === "consumer" ? this.consumerSnapshot() : this.snapshot(),
    };
    try {
      server.send(JSON.stringify(hello));
    } catch {
      /* the client will reconnect */
    }

    return this.runtime.webSocketResponse(client);
  }

  async webSocketMessage(ws: PoolSocket, message: string | ArrayBuffer): Promise<void> {
    if (typeof message !== "string") return;
    let parsed: ClientMessage;
    try {
      parsed = JSON.parse(message) as ClientMessage;
    } catch {
      return;
    }
    const attachment = this.attachmentFor(ws);

    switch (parsed.type) {
      case "ping":
        this.send(ws, { type: "pong", at: Date.now() });
        return;
      case "demand": {
        if (attachment?.role !== "consumer" || attachment.consumer === null) {
          this.send(ws, { type: "error", message: "demand is only for a consumer socket" });
          return;
        }
        if (typeof parsed.parallel !== "number" || !Number.isFinite(parsed.parallel)) {
          this.send(ws, { type: "error", message: "demand parallel must be a number" });
          return;
        }
        const country =
          typeof parsed.country === "string" && parsed.country.trim() !== ""
            ? parsed.country.trim()
            : null;
        const parallel = clampParallel(parsed.parallel, this.maxConsumerParallel);
        this.demands.set(attachment.socketId, {
          socketId: attachment.socketId,
          consumer: attachment.consumer,
          parallel,
          country,
        });
        // The demand rides the socket so a hibernated actor wakes knowing it.
        try {
          ws.serializeAttachment({ ...attachment, demand: { parallel, country } });
        } catch {
          /* a closed socket will release its Leases anyway */
        }
        // A lower demand ends the newest surplus, so the oldest identities
        // survive. The freed Exits then take part in this same allocation pass.
        for (const id of surplusLeaseIds({
          leases: this.state.leases,
          consumer: attachment.consumer,
          parallel,
          now: Date.now(),
        })) {
          const lease = this.state.leases.find((entry) => entry.id === id);
          if (lease !== undefined) this.loseLease(lease, "demand-reduced");
        }
        await this.fulfillDemands();
        await this.persist();
        this.broadcast();
        return;
      }
      case "release": {
        if (attachment?.role !== "consumer") {
          this.send(ws, { type: "error", message: "release is only for a consumer socket" });
          return;
        }
        const lease = this.state.leases.find((entry) => entry.id === parsed.id);
        if (lease === undefined) {
          this.send(ws, { type: "error", message: "lease not found" });
          return;
        }
        // One socket may only give back what it holds.
        if (lease.socketId !== attachment.socketId) {
          this.send(ws, { type: "error", message: "release does not belong to this socket" });
          return;
        }
        // Only this consumer-initiated path counts toward the rapid-release
        // backoff; demand-reduced/slot-gone/expiry losses travel `loseLease`.
        this.noteRapidRelease(lease, Date.now());
        this.state.leases = this.state.leases.filter((entry) => entry.id !== lease.id);
        this.state.leaseCounters.released += 1;
        await this.fulfillDemands();
        await this.persist();
        this.broadcast();
        return;
      }
      case "report": {
        if (attachment?.role !== "runner" || !isReport(parsed.report)) return;
        // A report is only about the socket's own slot; naming another one would
        // let any runner rewrite any slot's view.
        if (attachment.slot === null || parsed.report.slot !== attachment.slot) {
          this.send(ws, {
            type: "error",
            message: "report slot does not match the socket claim",
          });
          return;
        }
        if (!this.slotAvailable(parsed.report.slot)) {
          this.send(ws, {
            type: "error",
            message: "slot is not configured",
          });
          return;
        }
        const skipSlots = this.applyReport(parsed.report);
        await this.fulfillDemands(skipSlots);
        await this.persist();
        this.broadcast();
        return;
      }
      case "ack": {
        const command = this.state.commands.find((entry) => entry.id === parsed.id);
        if (command === undefined) {
          // A refusal is visible to the caller, exactly like the other guards.
          this.send(ws, { type: "error", message: "command not found" });
          return;
        }
        // Terminal commands never move; only a delivered command is settled by
        // the command machine.
        if (command.status !== "delivered") {
          this.send(ws, { type: "error", message: "command is already settled" });
          return;
        }
        // Only the socket the command was actually delivered to may settle it:
        // a UI socket or another slot's runner must not turn it into `acked`.
        if (attachment === null || attachment.socketId !== command.deliveredTo) {
          this.send(ws, { type: "error", message: "ack does not belong to this socket" });
          return;
        }
        const before: CommandState = {
          status: "delivered",
          deadlineAt: command.ackDeadlineAt,
          result: command.result,
        };
        const settled = applyCommandEvent(
          before,
          parsed.ok
            ? { type: "ACKED", result: parsed.result ?? undefined }
            : { type: "FAILED", result: parsed.result ?? undefined },
          Date.now(),
        );
        if (!settled.accepted) return;
        command.status = settled.state.status;
        command.result = settled.state.result;
        command.ackDeadlineAt = settled.state.deadlineAt;
        if (parsed.ok) {
          const now = Date.now();
          const slot = command.slot;
          if (slot !== null && this.slotAvailable(slot) && command.action === "stop") {
            this.applySlotTransition(slot, { type: "COMMAND_ACKED", at: now }, now);
          } else if (slot !== null && this.slotAvailable(slot) && command.action === "drain") {
            this.applySlotTransition(slot, { type: "DRAIN_ACKED", at: now }, now);
          }
          // Rotate leaves the runtime to the runner's own report.
        }
        await this.persist();
        this.broadcast();
        return;
      }
      default:
        return;
    }
  }

  async webSocketClose(ws: PoolSocket): Promise<void> {
    // A close handler can still see its socket in `getWebSockets`; exclude it so
    // the snapshot it broadcasts already reports the slot as disconnected.
    this.closingSockets.add(ws);
    try {
      const attachment = this.attachmentFor(ws);
      if (attachment?.role === "consumer") {
        // A consumer's demand and every Lease it holds end with its socket.
        this.demands.delete(attachment.socketId);
        const closed = this.state.leases.filter(
          (lease) => lease.socketId === attachment.socketId,
        );
        this.state.leases = this.state.leases.filter(
          (lease) => lease.socketId !== attachment.socketId,
        );
        this.state.leaseCounters.loss += closed.length;
        await this.fulfillDemands();
        await this.persist();
        this.broadcast();
      } else if (attachment?.role === "runner" && attachment.slot !== null) {
        const view = this.state.slots[attachment.slot];
        if (view !== undefined) {
          // A socket that does not own the slot must not zero it; only the owner
          // close ends the runtime.
          if (view.ownerSocketId !== null && view.ownerSocketId !== attachment.socketId) {
            return;
          }
          const now = Date.now();
          const runtimeBefore = view.runtime;
          const intentStopped =
            (this.state.desired[attachment.slot]?.state ?? "running") === "stopped";
          view.connected = false;
          view.ownerSocketId = null;
          // The tree is gone with the socket, so a stale report must not keep
          // advertising exits the pool no longer has. The gateway goes with
          // it: a gone slot advertises no endpoint for a successor to inherit.
          view.gateway = null;
          view.leasable = 0;
          view.uniqueIps = 0;
          view.egressProxyKey = null;
          view.lastSeen = now;
          // P2P and VPN Gate Exits are Slot-held: a lost Runner socket ends them
          // with the Slot, and their Leases are lost below as `slot-gone`.
          for (const [key, record] of Object.entries(this.state.exits)) {
            if (
              record.slot !== attachment.slot ||
              (record.source !== "p2p-residential" && record.source !== "vpngate")
            ) {
              continue;
            }
            delete this.state.exits[key];
            this.noteExitDied(record, now);
          }
          this.applySlotTransition(
            attachment.slot,
            { type: "RUNNER_DISCONNECTED", at: now },
            now,
            { touch: false },
          );
          // A stopped intent stays stopped even if a runner had connected after
          // the operator stopped the slot.
          if (intentStopped) {
            this.settleStopped(attachment.slot, now);
          }
          // Settle the reserve only when this close ends a cycle: the slot
          // was already leaving or terminal (draining, stopping, stopped,
          // lost) or the operator stopped it. A building or holding slot's
          // close is a transient channel drop: the same runner reconnects
          // and its cycle continues under the same reservation, which
          // settles later at a terminal close, an awaiting-deadline loss, a
          // prune, or the replacement dispatch that proves it finished.
          if (
            intentStopped ||
            runtimeBefore === "draining" ||
            runtimeBefore === "stopping" ||
            runtimeBefore === "stopped" ||
            runtimeBefore === "lost"
          ) {
            this.state.spawnLedger = reconcileRunnerMinutes(
              this.state.spawnLedger,
              attachment.slot,
              now,
            ).ledger;
          }
        }
        // The Leases went with the tree, whether or not a view survived.
        this.loseSlotLeases(attachment.slot, "slot-gone");
        await this.fulfillDemands();
        await this.persist();
        this.broadcast();
      }
    } finally {
      this.closingSockets.delete(ws);
    }
  }

  async webSocketError(ws: PoolSocket): Promise<void> {
    await this.webSocketClose(ws);
  }

  private send(ws: PoolSocket, message: ServerMessage): void {
    this.trySend(ws, message);
  }

  /**
   * A send can fail because the socket closed between the guard and the write.
   * Callers that must reconcile after a failure get a verdict instead of a guess.
   */
  private trySend(ws: PoolSocket, message: ServerMessage): boolean {
    try {
      ws.send(JSON.stringify(message));
      return true;
    } catch {
      return false;
    }
  }

  private runnerSocketEntries(
    slot: string,
  ): Array<{ ws: PoolSocket; attachment: SocketAttachment }> {
    const entries: Array<{ ws: PoolSocket; attachment: SocketAttachment }> = [];
    for (const socket of this.runtime.getWebSockets()) {
      if (this.closingSockets.has(socket)) continue;
      const attachment = this.attachmentFor(socket);
      if (attachment?.role === "runner" && attachment.slot === slot) {
        entries.push({ ws: socket, attachment });
      }
    }
    return entries;
  }

  private runnerSockets(slot: string): PoolSocket[] {
    return this.runnerSocketEntries(slot).map((entry) => entry.ws);
  }

  /**
   * The next readable consumer label. A reconnect gets a new socket and so a
   * new label; a hibernated socket keeps the label on its attachment.
   */
  private nextConsumerLabel(): string {
    let highest = 0;
    for (const socket of this.runtime.getWebSockets()) {
      if (this.closingSockets.has(socket)) continue;
      const attachment = this.attachmentFor(socket);
      if (attachment?.role !== "consumer" || attachment.consumer === null) continue;
      const match = /^consumer-(\d+)$/.exec(attachment.consumer);
      if (match !== null) highest = Math.max(highest, Number(match[1]));
    }
    return `consumer-${highest + 1}`;
  }

  private consumerSocket(socketId: string): PoolSocket | null {
    for (const socket of this.runtime.getWebSockets()) {
      if (this.closingSockets.has(socket)) continue;
      const attachment = this.attachmentFor(socket);
      if (attachment?.role === "consumer" && attachment.socketId === socketId) {
        return socket;
      }
    }
    return null;
  }

  /** Roll back an issued counter for a Lease that was never sent. */
  private unissueLeases(count: number): void {
    this.state.leaseCounters.issued = Math.max(0, this.state.leaseCounters.issued - count);
  }

  /**
   * End one Lease and tell the one socket that owns it. A lost Lease is removed
   * and never revived; its Exit may be offered again as a new Lease.
   */
  private loseLease(lease: StoredLease, reason: LeaseLostReason): void {
    const index = this.state.leases.findIndex((entry) => entry.id === lease.id);
    // A Lease that has already been ended is not ended again: the consumer must
    // receive exactly one terminal event for it, however many paths observe it.
    if (index === -1) return;
    this.state.leases.splice(index, 1);
    if (reason === "expired") this.state.leaseCounters.expiredWhileHeld += 1;
    else if (reason === "demand-reduced") this.state.leaseCounters.demandReduced += 1;
    else this.state.leaseCounters.loss += 1;
    const socket = this.consumerSocket(lease.socketId);
    if (socket !== null) this.send(socket, { type: "lease-lost", id: lease.id, reason });
  }

  /** End every Lease on a Slot; the reason is the Slot's, not the Exit's. */
  private loseSlotLeases(slot: string, reason: LeaseLostReason): void {
    for (const lease of this.state.leases.filter((entry) => entry.slot === slot)) {
      this.loseLease(lease, reason);
    }
  }

  /** End every Lease that points at one registry key. */
  private loseExitLeases(exit: string, reason: LeaseLostReason): void {
    for (const lease of this.state.leases.filter((entry) => entry.exit === exit)) {
      this.loseLease(lease, reason);
    }
  }

  /** Expire every Lease whose deadline arrived; the alarm and allocator share this. */
  private expireLeases(now: number): boolean {
    const expired = this.state.leases.filter((lease) => lease.expiresAt <= now);
    for (const lease of expired) this.loseLease(lease, "expired");
    return expired.length > 0;
  }

  /** The (consumer, Exit) tracking key; JSON so neither half can forge the other. */
  private rapidReleaseKey(consumer: string, exit: string): string {
    return JSON.stringify([consumer, exit]);
  }

  /**
   * Count one consumer release against the rapid-release backoff. A Lease
   * held at least the window never counts; three rapid releases inside the
   * rolling window suppress the Exit for that consumer only. Keying by
   * (consumer, Exit) means one broken pump cannot starve every other
   * consumer of the Exit — and the single-consumer pool still gets the full
   * benefit. Entries older than the window are pruned on access and the maps
   * are capped, so tracking cannot grow without bound.
   */
  private noteRapidRelease(lease: StoredLease, now: number): void {
    const age = now - lease.issuedAt;
    if (age < 0 || age >= RAPID_RELEASE_WINDOW_MS) return;
    const key = this.rapidReleaseKey(lease.consumer, lease.exit);
    const stamps = (this.rapidReleases.get(key) ?? []).filter(
      (at) => now - at < RAPID_RELEASE_WINDOW_MS,
    );
    stamps.push(now);
    if (stamps.length >= RAPID_RELEASE_THRESHOLD) {
      this.rapidReleases.delete(key);
      if (!this.suppressedExits.has(key) && this.suppressedExits.size >= MAX_RAPID_RELEASE_TRACKED) {
        const oldest = this.suppressedExits.keys().next().value;
        if (oldest !== undefined) this.suppressedExits.delete(oldest);
      }
      this.suppressedExits.set(key, now + RAPID_RELEASE_SUPPRESSION_MS);
      return;
    }
    if (!this.rapidReleases.has(key) && this.rapidReleases.size >= MAX_RAPID_RELEASE_TRACKED) {
      const oldest = this.rapidReleases.keys().next().value;
      if (oldest !== undefined) this.rapidReleases.delete(oldest);
    }
    this.rapidReleases.set(key, stamps);
  }

  /**
   * The suppressions in force at `now`, grouped by consumer for the
   * allocator. Expired suppressions and aged release stamps are pruned here,
   * on access, which is the same moment `fulfillDemands` reads them.
   */
  private activeSuppressedExits(now: number): ReadonlyMap<string, ReadonlySet<string>> {
    for (const [key, stamps] of this.rapidReleases) {
      const fresh = stamps.filter((at) => now - at < RAPID_RELEASE_WINDOW_MS);
      if (fresh.length === 0) this.rapidReleases.delete(key);
      else if (fresh.length !== stamps.length) this.rapidReleases.set(key, fresh);
    }
    const grouped = new Map<string, Set<string>>();
    for (const [key, until] of this.suppressedExits) {
      if (until <= now) {
        this.suppressedExits.delete(key);
        continue;
      }
      const [consumer, exit] = JSON.parse(key) as [string, string];
      const exits = grouped.get(consumer) ?? new Set<string>();
      exits.add(exit);
      grouped.set(consumer, exits);
    }
    return grouped;
  }

  /**
   * Turn the allocator's decision into signed Leases and push them. The
   * allocator never sees a token; this is the only place one is minted. A blank
   * `LEASE_SECRET` means no Leases, because the Gateway could not verify them;
   * the operator bearer is never a substitute.
   *
   * Allocation is synchronous and signing is not, so each chosen Exit is
   * reserved before the first await. Two overlapping calls therefore cannot
   * promise the same Exit, and a consumer that leaves mid-sign leaves no orphan.
   */
  private async fulfillDemands(skipSlots?: ReadonlySet<string>): Promise<boolean> {
    const secret = (this.env.LEASE_SECRET ?? "").trim();
    const now = Date.now();
    let changed = this.expireLeases(now);
    if (secret === "") {
      this.noteLeaseSecretMissing();
      return changed;
    }
    if (this.demands.size === 0) return changed;

    const demands = [...this.demands.values()];
    const assignments = allocateLeases({
      leases: this.state.leases,
      exits: Object.values(this.state.exits)
        .filter((record) => skipSlots === undefined || !skipSlots.has(record.slot))
        .map((record) => ({
          ...record,
          live: isEffectivelyLive(record, now),
        })),
      slots: Object.values(this.state.slots).map((view) => this.slotView(view.slot, now)),
      demands,
      reserved: [...this.reservedExits],
      suppressedExits: this.activeSuppressedExits(now),
      excludedProxyKeys: this.runningEgressProxyKeys(),
      leaseMaxMs: this.leaseMaxMs,
      maxParallel: this.maxConsumerParallel,
      now,
    });

    const reserved = assignments.map((assignment) => exitIdentity(assignment.exit));
    for (const key of reserved) this.reservedExits.add(key);

    const ready: Array<{ lease: Lease; stored: StoredLease; socket: PoolSocket }> = [];
    try {
      for (const assignment of assignments) {
        const demand = demands.find((entry) => entry.consumer === assignment.consumer);
        if (demand === undefined) continue;
        const id = crypto.randomUUID();
        const expiresAt = assignment.expiresAt;
        const exit = exitIdentity(assignment.exit);
        let password: string;
        try {
          password = await signLeaseToken(secret, {
            version: LEASE_TOKEN_VERSION,
            lease: id,
            slot: assignment.exit.slot,
            exit,
            expiresAt,
          });
        } catch (error) {
          // A Slot name long enough to overflow the SOCKS5 password field is a
          // real supply error: the Lease cannot be issued, so log it with the
          // Slot and the candidate id, count it, and skip the assignment.
          this.leaseErrors += 1;
          const detail = error instanceof Error ? error.message : String(error);
          console.error(
            `lease-token-refused slot=${assignment.exit.slot} lease=${id}: ${detail}`,
          );
          this.reservedExits.delete(exit);
          continue;
        }
        // Re-read the lease table, the Exit registry and the Slot connectivity
        // after the await: a race can remove the Exit or disconnect the Slot
        // while the token is signed, and the demand may have gone with it.
        const socket = this.consumerSocket(demand.socketId);
        if (
          socket === null ||
          this.demands.get(demand.socketId) === undefined ||
          !this.assignmentIsHeld(assignment, exit, now)
        ) {
          this.reservedExits.delete(exit);
          continue;
        }
        const source: ExitSource = assignment.exit.source ?? "tuxler";
        const feed = assignment.exit.feed ?? null;
        const lease: Lease = {
          id,
          slot: assignment.exit.slot,
          exitIp: assignment.exit.ip,
          gateway: assignment.gateway,
          username: id,
          password,
          country: assignment.exit.country,
          source,
          ...(feed === null ? {} : { feed }),
          issuedAt: now,
          expiresAt,
        };
        ready.push({
          lease,
          stored: {
            ...lease,
            exit,
            consumer: assignment.consumer,
            socketId: demand.socketId,
            issuedExpiresAt: expiresAt,
          },
          socket,
        });
      }

      if (ready.length === 0) return changed;

      // The Lease table is now the promise, so the Exit keys need no reservation
      // across the storage write. Releasing them first keeps a slow write from
      // holding supply against another allocation pass.
      for (const entry of ready) this.state.leases.push(entry.stored);
      this.state.leaseCounters.issued += ready.length;
      for (const key of reserved) this.reservedExits.delete(key);

      try {
        await this.persist();
      } catch (error) {
        // A failed persist must not send at all: the consumer never saw the
        // Lease and the Pool must not keep a credential it cannot remember.
        const ids = new Set(ready.map((entry) => entry.lease.id));
        this.state.leases = this.state.leases.filter((entry) => !ids.has(entry.id));
        this.unissueLeases(ids.size);
        const detail = error instanceof Error ? error.message : String(error);
        console.error(`lease-persist-failed count=${ids.size}: ${detail}`);
        return changed;
      }

      for (const { lease, socket } of ready) {
        // An eviction during the storage write may already have ended it. Never
        // send a credential the Pool has forgotten.
        if (!this.state.leases.some((entry) => entry.id === lease.id)) {
          this.unissueLeases(1);
          continue;
        }
        if (this.trySend(socket, { type: "lease", lease })) {
          changed = true;
          continue;
        }
        // The consumer never saw it, so release it and persist the release.
        this.state.leases = this.state.leases.filter((entry) => entry.id !== lease.id);
        this.unissueLeases(1);
        try {
          await this.persist();
        } catch (error) {
          const detail = error instanceof Error ? error.message : String(error);
          console.error(`lease-release-persist-failed lease=${lease.id}: ${detail}`);
        }
      }
      return changed;
    } finally {
      for (const key of reserved) this.reservedExits.delete(key);
    }
  }

  /**
   * Say once why no Lease can be issued. A missing signing key is a deployment
   * error, not an empty pool, so it must be visible in the Worker log and must
   * not turn into a retry storm on every consumer demand.
   */
  private noteLeaseSecretMissing(): void {
    if (this.leaseSecretMissingLogged) return;
    this.leaseSecretMissingLogged = true;
    console.error(
      "lease-secret-missing: LEASE_SECRET is not set; the Pool issues no Leases",
    );
  }

  /**
   * Whether a signed assignment is still leasable: the Exit is held, live, on
   * the same Slot; that Slot still has a connected runner and a Gateway; and no
   * active Lease took the Exit while the token was signed.
   */
  private assignmentIsHeld(
    assignment: LeaseAssignment,
    exit: string,
    now: number,
  ): boolean {
    const record = this.state.exits[exit];
    if (record === undefined || record.slot !== assignment.exit.slot) return false;
    if (!isEffectivelyLive(record, now)) return false;
    const view = this.state.slots[record.slot];
    if (view === undefined || view.gateway === null) return false;
    if (view.autoRetireReason !== null) return false;
    if (this.runnerSockets(record.slot).length === 0) return false;
    const proxyKey = exitProxyKey(record);
    if (proxyKey !== null && this.runningEgressProxyKeys().has(proxyKey)) return false;
    return !this.state.leases.some(
      (lease) => lease.exit === exit && lease.expiresAt > now,
    );
  }

  /**
   * Apply one runner report. A report can end Leases (a moved or missing
   * endpoint, or a shorter hold), and the caller must not re-offer the Exits of
   * a Slot that just moved or vanished in the same allocation pass. The returned
   * set is exactly that one-pass fence.
   */
  private applyReport(report: RunnerReport): ReadonlySet<string> {
    const now = Date.now();
    const view = this.ensureView(report.slot, now);
    const previousGateway = view.gateway;
    const nextGateway = readGateway(report.gateway);
    view.bucket = report.bucket;
    // Every report supersedes the stored egress key: the new key replaces the
    // previous one, and an explicit or legacy null clears it.
    view.egressProxyKey = readEgressProxyKey(
      report.egressProxyKey !== undefined ? report.egressProxyKey : report.proxyKey,
    );
    view.country = report.country;
    view.leasable = report.leasable;
    view.uniqueIps = report.uniqueIps;
    view.changesSpent = report.changesSpent;
    view.allowance = report.allowance;
    view.runId = report.runId ?? view.runId ?? null;
    view.gateway = nextGateway;
    // Channel health and the gateway-null reason are the runner's to name.
    // A report that omits them (a runner predating ticket 03) leaves the
    // last known values in place rather than blanking them, and a malformed
    // view is ignored at this boundary, never stored.
    const channel = readChannelHealth(report.channel);
    if (channel !== null) view.channel = channel;
    if (nextGateway !== null) {
      view.gatewayReason = null;
    } else {
      const gatewayReason = readGatewayReason(report.gatewayReason);
      if (gatewayReason !== null) view.gatewayReason = gatewayReason;
    }
    view.holdUntil = typeof report.holdUntil === "number" ? report.holdUntil : null;
    // Ticket 02: the supply/cooldown/spawn/quota reasons a report carries are
    // stored, not dropped. Every report supersedes the last for those fields,
    // so an absent field clears that reason. Channel health and the
    // gateway-null reason above keep ticket 03 retention instead: an omitted
    // or malformed view leaves the last known values in place.
    view.supplyReason = readSupplyReason(report.supplyReason);
    view.cooldownEndsAt =
      typeof report.cooldownEndsAt === "number" && Number.isFinite(report.cooldownEndsAt)
        ? report.cooldownEndsAt
        : null;
    view.cooldownsUsed =
      typeof report.cooldownsUsed === "number" && Number.isFinite(report.cooldownsUsed)
        ? Math.max(0, Math.floor(report.cooldownsUsed))
        : 0;
    view.spawnDecision = readSpawnDecision(report.spawnDecision);
    view.runnerMinutes = readRunnerMinutes(report.runnerMinutes);
    // Tunnel health supersedes on every report; an older runner omitting it
    // clears any previous inventory so it cannot be mistaken for fresh.
    view.tunnelHealth = readTunnelHealth(report.tunnelHealth);
    // A Runner's selected-proxy outcome is additive: older reports omit it and
    // malformed keys or unknown outcomes are ignored without failing the report.
    if (typeof report.proxyKey === "string" && typeof report.proxyOutcome === "string") {
      const settings = normalizeProxySettings(this.config().proxies);
      if (
        applyRunnerProxyOutcome(
          this.state.proxies,
          report.proxyKey,
          report.proxyOutcome,
          report.changesSpent,
          settings,
          now,
        )
      ) {
        pruneProxyRecords(this.state.proxies, settings, now);
      }
    }
    view.connected = true;
    view.connectedAt = view.connectedAt ?? now;
    view.lastSeen = now;

    // Every Lease names the endpoint it was issued on. A different endpoint
    // moves it; a missing one leaves nothing to dial. Either way the Lease ends
    // now, and its Exit is not offered again in this pass.
    const skipSlots = new Set<string>();
    if (nextGateway === null) {
      this.loseSlotLeases(report.slot, "slot-gone");
      skipSlots.add(report.slot);
    } else if (previousGateway !== null && !sameGateway(previousGateway, nextGateway)) {
      this.loseSlotLeases(report.slot, "gateway-changed");
      skipSlots.add(report.slot);
    } else {
      // A shorter hold shortens every Lease on the Slot to the same deadline.
      this.shrinkLeases(report.slot, view.holdUntil, now);
    }

    // A report is an input, never a write: a stopped intent leaves the runtime
    // alone, and a non-holding report only refreshes the facts.
    const intent = this.state.desired[report.slot]?.state ?? "running";
    if (intent !== "running") return skipSlots;
    if (canAcceptRunnerConnection(view.runtime)) {
      this.applySlotTransition(report.slot, { type: "RUNNER_CONNECTED", at: now }, now, { touch: false });
    }
    if (
      report.phase === "building" ||
      report.phase === "holding" ||
      report.phase === "draining"
    ) {
      this.applySlotTransition(
        report.slot,
        { type: "RUNNER_REPORTED", phase: report.phase, at: now },
        now,
        { touch: false },
      );
    }
    return skipSlots;
  }

  /**
   * Recompute each Lease's effective expiry from its issued expiry and the new
   * hold deadline. A shorter hold moves it earlier; a later, longer hold restores
   * it, but never past what the token was signed with. The signed token keeps its
   * own expiry; the consumer hears `expired` at the Pool's deadline, and the Slot
   * drops the Exit at the same moment.
   */
  private shrinkLeases(slot: string, holdUntil: number | null, now: number): void {
    for (const lease of this.state.leases.filter((entry) => entry.slot === slot)) {
      lease.expiresAt =
        holdUntil === null
          ? lease.issuedExpiresAt
          : Math.min(lease.issuedExpiresAt, holdUntil);
      if (lease.expiresAt <= now) this.loseLease(lease, "expired");
    }
  }

  /** Total consumer demand currently declared across connected consumers. */
  private totalDemand(): number {
    let total = 0;
    for (const entry of this.demands.values()) total += entry.parallel;
    return total;
  }

  // --- snapshot -----------------------------------------------------------

  snapshot(): PoolSnapshot {
    const now = Date.now();
    const exits = Object.values(this.state.exits)
      .map((record) => ({ ...record, live: isEffectivelyLive(record, now) }))
      .sort((a, b) => a.firstSeen - b.firstSeen || a.ip.localeCompare(b.ip));
    // Intent outlives the runtime view, so a slot the operator stopped still shows
    // up after its runner is gone and after a prune. Configured inventory is a
    // slot too: a fresh pool's default config must publish its action list.
    const names = new Set([
      ...Object.keys(this.state.slots),
      ...Object.keys(this.state.desired),
      ...this.config().slots,
    ]);
    const autoDecision = this.autoSpawnDecision(now);
    const slots = [...names]
      .map((slot) => this.slotView(slot, now, autoDecision))
      .sort((a, b) => a.slot.localeCompare(b.slot));
    const connected = slots.filter((slot) => slot.connected);
    const leases = this.state.leases
      .filter((lease) => lease.expiresAt > now)
      .sort((a, b) => a.issuedAt - b.issuedAt || a.id.localeCompare(b.id))
      .map(toLeaseView);

    return {
      version: PROTOCOL_VERSION,
      schema: SNAPSHOT_SCHEMA,
      now,
      exits,
      slots,
      leases,
      counts: {
        exits: exits.length,
        uniqueIps: new Set(exits.map((exit) => exit.ip)).size,
        // The allocator's own supply, not a sum of runner arithmetic: "is the
        // Pool empty?" must be answered by the same rule that hands out Leases.
        leasable: countLeasable({
          leases: this.state.leases,
          exits,
          slots,
          excludedProxyKeys: this.runningEgressProxyKeys(),
          now,
        }),
        demand: this.totalDemand(),
        slots: slots.length,
        connectedSlots: connected.length,
        leased: leases.length,
        leaseErrors: this.leaseErrors,
        duplicatesRemoved: this.state.duplicatesRemoved,
        leasesIssued: this.state.leaseCounters.issued,
        leasesExpiredWhileHeld: this.state.leaseCounters.expiredWhileHeld,
        leasesEndedByDemandReduction: this.state.leaseCounters.demandReduced,
        leasesEndedByLoss: this.state.leaseCounters.loss,
        leasesReleased: this.state.leaseCounters.released,
      },
      commands: this.state.commands.map(toWireCommand),
      config: this.config(),
      effectiveDefaults: this.effectiveDefaults(),
      proxyHealth: proxyHealthSummary(
        this.state.proxies,
        normalizeProxySettings(this.config().proxies),
        now,
        exitSourceSummaries(this.state.exitLifetimes, exits),
      ),
      repo: this.env.GITHUB_REPO ?? "",
    };
  }

  /**
   * The snapshot a consumer may see. A relay port is a bearer credential while
   * the Exit lives, so it never rides on a consumer socket; the consumer reads
   * its Lease, the Gateway address and `counts.leasable` instead.
   */
  private consumerSnapshot(): PoolSnapshot {
    return { ...this.snapshot(), exits: [], leases: [] };
  }

  /**
   * The runner-minutes view the snapshot always shows. Once the pool's own
   * ledger has settled or reserved anything it is authoritative. Before
   * that, a runner-reported view (the ticket 01 contract) stands in; with
   * neither, the configured ceiling still yields a real zero view
   * (0 consumed, 0 reserved, the full ceiling as headroom) so a fresh day
   * reads as numbers in the cockpit, never a blank.
   */
  private poolRunnerMinutesView(
    now: number,
    fallback: RunnerMinutesQuotaView | null = null,
  ): RunnerMinutesQuotaView {
    const ledger = rollRunnerMinutesLedger(this.state.spawnLedger, now);
    const ceiling = spawnPolicyConfig(this.config().defaults).runnerMinutesCeilingMinutes;
    if (ledger.consumedMinutes === 0 && ledger.reservations.length === 0) {
      return fallback ?? runnerMinutesView(ledger, ceiling, now);
    }
    return runnerMinutesView(ledger, ceiling, now);
  }

  /** A runtime view, or an intent-only slot when no runner has reported yet. */
  private slotView(
    slot: string,
    now: number,
    autoSpawnDecision: AutoSpawnDecisionView | null = null,
  ): SlotView {
    const intent = this.state.desired[slot];
    const desired = intent?.state ?? "running";
    const view = this.state.slots[slot];
    if (view === undefined) {
      const runtime: RuntimeState =
        desired === "stopped" ? "stopped" : "awaiting-supervisor";
      const presentation = runtimePresentation(runtime);
      return {
        slot,
        auto: isAutoSlotName(slot),
        retiring: false,
        autoSpawnDecision,
        desired,
        bucket: null,
        egressProxyKey: null,
        country: null,
        connected: false,
        leasable: 0,
        uniqueIps: 0,
        changesSpent: 0,
        allowance: null,
        runId: null,
        gateway: null,
        channel: null,
        gatewayReason: "channel-disconnected",
        holdUntil: null,
        supplyReason: null,
        cooldownEndsAt: null,
        cooldownsUsed: 0,
        spawnDecision: null,
        runnerMinutes: this.poolRunnerMinutesView(now),
        tunnelHealth: tunnelHealthView(
          null,
          0,
          now,
          this.effectiveTunnelCap(),
        ),
        connectedAt: null,
        lastSeen: intent?.updatedAt ?? now,
        runtime,
        runtimeLabel: presentation.label,
        runtimeTone: presentation.tone,
        runtimeSince: intent?.updatedAt ?? now,
        runtimeDeadlineMs: null,
        runtimeDeadlineAt: null,
        actions: this.actionsFor(slot, now),
      };
    }
    // A stored `connected` flag can outlive the socket after a worker restart.
    // The live socket set is the truth; the phase follows the intent when there
    // is no runner left to report one.
    const connected = this.runnerSockets(slot).length > 0;
    // A null gateway always carries its reason: a published gateway has none,
    // a missing socket is the channel, and a connected runner that reported no
    // reason (a legacy report, or one still building) has not published yet.
    const gatewayReason: GatewayNullReason | null =
      view.gateway !== null
        ? null
        : !connected
          ? "channel-disconnected"
          : (view.gatewayReason ?? "tunnel-not-published");
    const presentation = runtimePresentation(view.runtime);
    // Last known channel health, with the live socket set as truth: a stored
    // `connected` with no socket reads disconnected, attempts and last
    // error retained as the reason.
    const channel: ChannelHealthView | null =
      view.channel === null || connected || view.channel.status !== "connected"
        ? view.channel
        : { ...view.channel, status: "disconnected", retrying: false, nextRetryAt: null };
    return {
      slot: view.slot,
      auto: isAutoSlotName(view.slot),
      retiring: view.autoRetireReason !== null,
      autoSpawnDecision,
      desired,
      bucket: view.bucket,
      egressProxyKey: view.egressProxyKey,
      country: view.country,
      connected,
      leasable: view.leasable,
      uniqueIps: view.uniqueIps,
      changesSpent: view.changesSpent,
      allowance: view.allowance,
      runId: view.runId,
      gateway: view.gateway,
      channel,
      gatewayReason,
      holdUntil: view.holdUntil,
      supplyReason: view.supplyReason,
      cooldownEndsAt: view.cooldownEndsAt,
      cooldownsUsed: view.cooldownsUsed,
      spawnDecision: view.poolSpawnDecision ?? view.spawnDecision,
      runnerMinutes: this.poolRunnerMinutesView(now, view.runnerMinutes),
      tunnelHealth: tunnelHealthView(
        view.tunnelHealth,
        view.lastSeen,
        now,
        this.effectiveTunnelCap(),
      ),
      connectedAt: view.connectedAt,
      lastSeen: view.lastSeen,
      runtime: view.runtime,
      runtimeLabel: presentation.label,
      runtimeTone: presentation.tone,
      runtimeSince: view.runtimeSince,
      // A state can have a table window and still be waiting without one: an
      // added slot is awaiting-supervisor with no expected runner.
      runtimeDeadlineMs:
        view.deadlineAt === null
          ? null
          : runtimeDeadlineMs(view.runtime, this.deadlineScale, this.awaitingMs),
      runtimeDeadlineAt: view.deadlineAt,
      actions: this.actionsFor(slot, now),
    };
  }

  private broadcast(): void {
    const sockets = this.runtime.getWebSockets();
    if (sockets.length === 0) return;
    let full: string | null = null;
    let consumer: string | null = null;
    for (const socket of sockets) {
      const attachment = socket.deserializeAttachment() as SocketAttachment | null;
      const role = attachment?.role;
      if (role !== "ui" && role !== "consumer" && role !== "runner") continue;
      if (role === "consumer") {
        consumer ??= JSON.stringify({
          type: "snapshot",
          snapshot: this.consumerSnapshot(),
        } satisfies ServerMessage);
        try {
          socket.send(consumer);
        } catch {
          /* ignore */
        }
        continue;
      }
      full ??= JSON.stringify({
        type: "snapshot",
        snapshot: this.snapshot(),
      } satisfies ServerMessage);
      try {
        socket.send(full);
      } catch {
        /* ignore */
      }
    }
  }

  // --- reconcile ----------------------------------------------------------

  /** A pool with no dispatch transport cannot replace a slot. */
  private canDispatch(): boolean {
    const token = this.env.GITHUB_DISPATCH_TOKEN;
    const repo = this.env.GITHUB_REPO;
    return token !== undefined && token !== "" && repo !== undefined && repo !== "";
  }

  /**
   * Runners already concurrent, excluding the candidate slot itself: an
   * attached runner counts, and so does a dispatch still inside its awaiting
   * window (the loop that dispatches several slots counts each approval
   * before deciding the next).
   */
  private concurrentRunnerCount(now: number, excludeSlot: string): number {
    let count = 0;
    for (const [slot, view] of Object.entries(this.state.slots)) {
      if (slot === excludeSlot) continue;
      if (this.runnerSockets(slot).length > 0) {
        count += 1;
      } else if (
        view.runtime === "awaiting-supervisor" &&
        view.deadlineAt !== null &&
        view.deadlineAt > now
      ) {
        count += 1;
      }
    }
    return count;
  }

  /**
   * The planner's view of live runs, from facts the pool already holds: a slot
   * with an attached runner is alive, and so is one whose dispatch window has
   * not closed yet. Without the second case the alarm would race the runner it
   * just asked for and dispatch twice.
   */
  private liveRuns(now: number, slots: readonly string[]): LiveRun[] {
    const runs: LiveRun[] = [];
    for (const slot of slots) {
      if (this.runnerSockets(slot).length > 0) {
        runs.push(aliveRun(slot));
        continue;
      }
      const view = this.state.slots[slot];
      if (
        view !== undefined &&
        view.runtime === "awaiting-supervisor" &&
        view.deadlineAt !== null &&
        view.deadlineAt > now
      ) {
        runs.push(aliveRun(slot, "queued"));
      }
    }
    return runs;
  }

  /**
   * Replace every slot that is meant to be running and has no runner.
   *
   * The decision is the supervisor's pure planner fed the pool's own facts, so
   * the alarm and the manual script cannot disagree about intent or liveness.
   * Dispatch reuses the operator's start path, which is the one I/O shell.
   */
  private async reconcileDeadSlots(
    now: number,
    justLost: ReadonlySet<string>,
  ): Promise<void> {
    // The operator's own start names the misconfiguration; reconciling without a
    // transport would only record a failed command every tick.
    if (!this.canDispatch()) return;
    const config = this.config();
    const snapshot: SupervisorSnapshot = {
      config,
      slots: config.slots.map((slot) => ({
        slot,
        desired: this.state.desired[slot]?.state ?? "running",
      })),
    };
    const { dispatches } = planSupervisor(snapshot, this.liveRuns(now, config.slots));
    for (const job of dispatches) {
      // A slot whose window closed in this pass is reported lost first and
      // retried on the next tick, so a loss is never silently reverted.
      if (justLost.has(job.slot)) continue;
      await this.command({ action: "start", slot: job.slot }, "alarm");
    }
  }

  // --- auto slots ---------------------------------------------------------

  /** The named suppression reason in force, or null when auto-spawn is not paused. */
  private autoSpawnSuppressionReason(): string | null {
    const suppression = this.state.autoSpawnSuppression;
    if (suppression === null) return null;
    if (!this.effectiveDefaults().autoSpawnEnabled.value) return null;
    return `auto-spawn-suppressed-${suppression.reason}`;
  }

  /** Every auto slot name currently held in runtime or intent state. */
  private autoSlotNames(): string[] {
    const names = new Set<string>();
    for (const slot of Object.keys(this.state.slots)) {
      if (isAutoSlotName(slot)) names.add(slot);
    }
    for (const slot of Object.keys(this.state.desired)) {
      if (isAutoSlotName(slot)) names.add(slot);
    }
    for (const slot of this.slotActors.keys()) {
      if (isAutoSlotName(slot)) names.add(slot);
    }
    return [...names].sort((left, right) => {
      const leftIndex = Number(left.slice("auto-".length));
      const rightIndex = Number(right.slice("auto-".length));
      return leftIndex - rightIndex || left.localeCompare(right);
    });
  }

  /** The next free auto slot name, reusing a removed index's clear name. */
  private nextAutoSlotName(): string {
    const used = new Set(this.autoSlotNames());
    for (let index = 0; ; index += 1) {
      const name = autoSlotName(index);
      if (!used.has(name)) return name;
    }
  }

  /** Whether an auto slot has a live runner or an outstanding dispatch window. */
  private autoSlotAlive(slot: string, now: number): boolean {
    if (this.runnerSockets(slot).length > 0) return true;
    const view = this.state.slots[slot];
    return (
      view !== undefined &&
      view.runtime === "awaiting-supervisor" &&
      view.deadlineAt !== null &&
      view.deadlineAt > now
    );
  }

  private effectiveTunnelCap(): number {
    return this.effectiveDefaults().vpnTunnelCap.value;
  }

  /** The seed facts for one declared slot's fresh inventory report. */
  private seedFacts(declaredSlots: readonly string[], now: number): AutoSeedSlotFact[] {
    const fallbackCap = this.effectiveTunnelCap();
    return declaredSlots.map((slot) => {
      const view = this.state.slots[slot];
      const intent = this.state.desired[slot]?.state ?? "running";
      return {
        declared: true,
        desiredRunning: intent === "running",
        connected: view?.connected === true && this.runnerSockets(slot).length > 0,
        tunnelHealth:
          view === undefined || view.tunnelHealth === null
            ? null
            : tunnelHealthView(view.tunnelHealth, view.lastSeen, now, fallbackCap),
        lastSeen: view?.lastSeen ?? 0,
      };
    });
  }

  /**
   * The one auto-spawn plan read by both the published decision and the
   * reconciler, so the two cannot drift.
   */
  private autoSpawnPlan(now: number): {
    config: PoolConfig;
    effective: ReturnType<PoolCore["effectiveDefaults"]>;
    seed: ReturnType<typeof evaluateAutoSeed>;
    demand: ReturnType<typeof desiredAutoSlots>;
  } {
    const config = this.config();
    const effective = this.effectiveDefaults();
    const seed = evaluateAutoSeed(this.seedFacts(config.slots, now));
    const demand = desiredAutoSlots({
      autoSpawnEnabled: effective.autoSpawnEnabled.value,
      seedFresh: seed.status === "fresh",
      seedReason:
        seed.status === "missing" || seed.status === "stale" || seed.status === "stopped"
          ? seed.status
          : undefined,
      declaredSlotCount: config.slots.length,
      onlineUsNodes: seed.onlineUsNodes,
      vpnTunnelCap: effective.vpnTunnelCap.value,
      maxTotalSlots: effective.maxTotalSlots.value,
    });
    return { config, effective, seed, demand };
  }

  private autoSpawnDecision(now: number): AutoSpawnDecisionView {
    const { config, effective, seed, demand } = this.autoSpawnPlan(now);
    return {
      reason: this.autoSpawnSuppressionReason() ?? demand.reason,
      desiredAutoSlots: demand.desiredAutoSlots,
      liveAutoSlots: this.autoSlotNames().length,
      declaredSlots: config.slots.length,
      onlineUsNodes: seed.onlineUsNodes,
      maxTotalSlots: effective.maxTotalSlots.value,
      tunnelCap: effective.vpnTunnelCap.value,
    };
  }

  /** The spawn-decision shape recorded on an auto slot drained for removal. */
  private autoRetireDecision(
    reason: string,
    slot: string,
    now: number,
  ): SpawnDecisionView {
    const config = this.config();
    const effective = this.effectiveDefaults();
    const policy = spawnPolicyConfig(config.defaults, effective.maxTotalSlots.value);
    return {
      outcome: "refused",
      reason,
      concurrentRunners: this.concurrentRunnerCount(now, slot),
      baselineConcurrentRunners: policy.baselineConcurrentRunners,
      maxConcurrentRunners: policy.maxConcurrentRunners,
      inventory: this.snapshot().counts.leasable,
      demand: this.totalDemand(),
    };
  }

  /**
   * Reconcile ephemeral auto slots from the fresh seed inventory: create and
   * dispatch up to the desired count through the same workflow path as declared
   * slots, and gracefully drain surplus slots (stop new leases, keep existing
   * leases and the hold, remove after the runner and leases finish). Declared
   * slots are never touched here.
   */
  private async reconcileAutoSlots(
    now: number,
    justLost: ReadonlySet<string> = new Set(),
  ): Promise<boolean> {
    const { config, effective, demand } = this.autoSpawnPlan(now);

    const allNames = this.autoSlotNames();
    const retiring: string[] = [];
    const serving: string[] = [];
    for (const slot of allNames) {
      const view = this.state.slots[slot];
      if (view?.autoRetireReason != null) retiring.push(slot);
      else serving.push(slot);
    }
    const wanted = new Set(serving.slice(0, demand.desiredAutoSlots));
    const scaleDownReason =
      demand.desiredAutoSlots === 0 ? demand.reason : "auto-spawn-surplus";
    let changed = false;

    for (const slot of serving) {
      if (wanted.has(slot)) continue;
      const view = this.ensureView(slot, now);
      if (
        view.autoRetireReason !== scaleDownReason ||
        view.poolSpawnDecision?.reason !== scaleDownReason ||
        view.poolSpawnDecision?.outcome !== "refused"
      ) {
        view.autoRetireReason = scaleDownReason;
        view.poolSpawnDecision = this.autoRetireDecision(scaleDownReason, slot, now);
        changed = true;
      }
    }
    if (demand.desiredAutoSlots === 0) {
      for (const slot of retiring) {
        const view = this.state.slots[slot];
        if (view === undefined) continue;
        if (
          view.autoRetireReason !== demand.reason ||
          view.poolSpawnDecision?.reason !== demand.reason ||
          view.poolSpawnDecision?.outcome !== "refused"
        ) {
          view.autoRetireReason = demand.reason;
          view.poolSpawnDecision = this.autoRetireDecision(demand.reason, slot, now);
          changed = true;
        }
      }
    }

    const retiringNow = allNames.filter((slot) => {
      const view = this.state.slots[slot];
      return !wanted.has(slot) || view?.autoRetireReason != null;
    });
    for (const slot of retiringNow) {
      const view = this.state.slots[slot];
      if (view === undefined) {
        if (this.state.desired[slot] !== undefined) {
          await this.removeSlotEverywhere(slot, "alarm", now);
          changed = true;
        }
        continue;
      }
      if (this.runnerSockets(slot).length > 0) {
        const runtime = this.slotStateFor(slot, now).runtime;
        const pendingDrain = this.state.commands.some(
          (command) =>
            command.slot === slot &&
            command.action === "drain" &&
            (command.status === "queued" || command.status === "delivered"),
        );
        if ((runtime === "building" || runtime === "holding") && !pendingDrain) {
          const command = await this.command({ action: "drain", slot }, "alarm");
          if (command.status !== "failed") changed = true;
        }
        continue;
      }
      const activeLease = this.state.leases.some(
        (lease) => lease.slot === slot && lease.expiresAt > now,
      );
      if (activeLease) continue;
      await this.removeSlotEverywhere(slot, "alarm", now);
      changed = true;
    }

    const suppressed = this.autoSpawnSuppressionReason() !== null;
    const wantedNow = allNames.filter((slot) => {
      const view = this.state.slots[slot];
      return wanted.has(slot) && view?.autoRetireReason == null;
    });
    for (const slot of wantedNow) {
      if (suppressed) continue;
      const intent = this.state.desired[slot]?.state ?? "running";
      if (intent !== "running") continue;
      if (this.autoSlotAlive(slot, now)) continue;
      if (justLost.has(slot)) continue;
      if (!this.canDispatch()) continue;
      await this.command({ action: "start", slot }, "alarm");
    }

    if (this.canDispatch() && !suppressed) {
      const totalAutoNow = this.autoSlotNames().length;
      const wantedCount = allNames.filter((slot) => wanted.has(slot)).length;
      const createCount = Math.min(
        Math.max(0, demand.desiredAutoSlots - wantedCount),
        Math.max(0, effective.maxTotalSlots.value - config.slots.length - totalAutoNow),
      );
      for (let index = 0; index < createCount; index += 1) {
        const slot = this.nextAutoSlotName();
        delete this.state.removedSlots[slot];
        this.setDesired(slot, "running", now);
        this.ensureView(slot, now, {
          runtime: "awaiting-supervisor",
          runtimeSince: now,
          deadlineAt: null,
          autoRetireReason: null,
          lastSeen: now,
        });
        changed = true;
        await this.command({ action: "start", slot }, "alarm");
      }
    }

    if (changed) {
      await this.persist();
      this.broadcast();
    }
    return changed;
  }

  // --- alarm --------------------------------------------------------------

  async alarm(): Promise<void> {
    await this.prune(DEFAULT_EXIT_TTL_MS);
    const now = Date.now();
    let changed = await this.cleanupStaleSlots("alarm", now);
    if (this.expireLeases(now)) changed = true;
    const justLost = new Set<string>();

    // One evidence read serves every awaiting slot that needs it in this pass.
    let evidenceRead = false;
    let evidence: LiveRun[] | null = null;
    for (const slot of Object.keys(this.state.slots)) {
      const view = this.state.slots[slot];
      if (view === undefined || view.deadlineAt === null) continue;
      const expired = now >= view.deadlineAt;
      const desiredRunning = (this.state.desired[slot]?.state ?? "running") === "running";
      const awaiting =
        view.runtime === "awaiting-supervisor" &&
        desiredRunning &&
        !view.connected &&
        this.runnerSockets(slot).length === 0;
      if (
        awaiting &&
        (expired || now - view.runtimeSince >= AWAITING_EVIDENCE_GRACE_MS)
      ) {
        if (!evidenceRead) {
          evidence = await this.liveGitHubRuns();
          evidenceRead = true;
        }
        const workflowSlot = workflowSlotName(slot);
        const liveRun = evidence?.some((run) => isSlotRunAlive(run, workflowSlot));
        if (liveRun) {
          // A live GitHub run proves provisioning, however slow: at the
          // deadline roll the window forward instead of flipping a queued run
          // to lost and dispatching a duplicate behind it.
          if (expired) {
            if (this.applySlotTransition(slot, { type: "RUN_OBSERVED", at: now }, now)) {
              changed = true;
            }
          }
          continue;
        }
        if (!expired) {
          // Before the deadline, a successful evidence read with no live run
          // means the dispatched run already finished (for example, a failed
          // proxy sweep). Drop the slot now instead of waiting out the full
          // awaiting window. A failed read (`null`) stays on the deadline.
          if (evidence !== null) {
            if (this.applySlotTransition(slot, { type: "DISPATCH_FAILED", at: now }, now)) {
              changed = true;
              justLost.add(slot);
              this.state.spawnLedger = reconcileRunnerMinutes(
                this.state.spawnLedger,
                slot,
                now,
              ).ledger;
            }
          }
          continue;
        }
      }
      if (!expired) continue;
      if (this.applySlotTransition(slot, { type: "DEADLINE_ELAPSED", at: now }, now)) {
        changed = true;
        justLost.add(slot);
        // The dispatched run never arrived; its reserve settles to the
        // elapsed window instead of holding headroom hostage.
        this.state.spawnLedger = reconcileRunnerMinutes(this.state.spawnLedger, slot, now).ledger;
      }
    }

    for (const command of this.state.commands) {
      if (
        command.status !== "delivered" ||
        command.ackDeadlineAt === null ||
        now < command.ackDeadlineAt
      ) {
        continue;
      }
      const settled = applyCommandEvent(
        { status: "delivered", deadlineAt: command.ackDeadlineAt, result: command.result },
        { type: "DEADLINE_ELAPSED", at: now },
        now,
      );
      if (!settled.accepted) continue;
      command.status = settled.state.status;
      command.result = settled.state.result;
      command.ackDeadlineAt = settled.state.deadlineAt;
      changed = true;
    }

    // A freed Exit is offered again in this same pass, under a new Lease id.
    const filled = await this.fulfillDemands();
    if (changed || filled) {
      await this.persist();
      this.broadcast();
    }
    // Replace dead slots last: a loss that just landed is visible in the
    // snapshot above before a retry takes the slot back to awaiting-supervisor.
    await this.reconcileDeadSlots(now, justLost);
    await this.reconcileAutoSlots(now, justLost);
    // Persist already re-arms; this covers the no-change case too.
    await this.armAlarm();
  }
}

/**
 * A runner may attach only to a runtime that is waiting for one. Building,
 * holding, draining and stopping already have a runner.
 */
function canAcceptRunnerConnection(runtime: RuntimeState): boolean {
  return runtime === "lost" || runtime === "awaiting-supervisor";
}

function readDeadlineScale(value: string | undefined): number {
  if (value === undefined || value === "") return 1;
  return normaliseDeadlineScale(Number(value));
}

/** The configured awaiting window, clamped; invalid means the table value. */
function readAwaitingMs(value: string | undefined): number | undefined {
  if (value === undefined || value === "") return undefined;
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed <= 0) return undefined;
  return Math.min(Math.max(Math.round(parsed), MIN_AWAITING_MS), MAX_AWAITING_MS);
}

function isAbortError(error: unknown): boolean {
  return (
    error !== null &&
    typeof error === "object" &&
    "name" in error &&
    (error as { name?: unknown }).name === "AbortError"
  );
}

/** Keep the wire `CommandRecord` shape and order; drop pool bookkeeping. */
function toWireCommand(command: StoredCommand): CommandRecord {
  return {
    id: command.id,
    action: command.action,
    slot: command.slot,
    arg: command.arg,
    params: command.params,
    issuedAt: command.issuedAt,
    issuedBy: command.issuedBy,
    status: command.status,
    result: command.result,
  };
}

/**
 * Why an Exit left the pool. A probe that failed before the Exit was removed
 * is the one cause a consumer must hear as `dead`; every other removal is
 * `unregistered`.
 */
function removalReason(record: ExitRecord): LeaseLostReason {
  return record.probeFailure !== null && record.probeFailure !== undefined
    ? "dead"
    : "unregistered";
}

/** A Lease as the snapshot publishes it: no token, no socket, plus its consumer. */
function toLeaseView(lease: StoredLease): LeaseView {
  return {
    id: lease.id,
    slot: lease.slot,
    exit: lease.exit,
    exitIp: lease.exitIp,
    gateway: lease.gateway,
    username: lease.username,
    country: lease.country,
    source: lease.source ?? "tuxler",
    ...(lease.feed === undefined || lease.feed === null ? {} : { feed: lease.feed }),
    issuedAt: lease.issuedAt,
    expiresAt: lease.expiresAt,
    consumer: lease.consumer,
  };
}

/** A stored Lease is usable only when every field the feed needs survived. */
function readStoredLease(value: unknown): StoredLease | null {
  if (value === null || typeof value !== "object") return null;
  const record = value as Record<string, unknown>;
  const gateway = readGateway(record.gateway);
  if (gateway === null) return null;
  const id = record.id;
  const slot = record.slot;
  const exit = record.exit;
  const exitIp = record.exitIp;
  const password = record.password;
  const consumer = record.consumer;
  const socketId = record.socketId;
  if (typeof id !== "string" || id === "") return null;
  if (typeof slot !== "string" || slot === "") return null;
  if (typeof exit !== "string" || exit === "") return null;
  if (typeof exitIp !== "string" || exitIp === "") return null;
  if (typeof password !== "string" || password === "") return null;
  if (typeof consumer !== "string" || consumer === "") return null;
  if (typeof socketId !== "string" || socketId === "") return null;
  // The SOCKS5 username is the Lease id. A record written before schema 6 names
  // the constant and is dropped rather than served under a username the Gateway
  // would refuse.
  if (record.username !== id) return null;
  if (typeof record.issuedAt !== "number" || !Number.isFinite(record.issuedAt)) return null;
  if (typeof record.expiresAt !== "number" || !Number.isFinite(record.expiresAt)) return null;
  // A record written before `issuedExpiresAt` existed can only be treated as
  // issued at its current expiry: it never restores past what it already has.
  const issuedExpiresAt =
    typeof record.issuedExpiresAt === "number" && Number.isFinite(record.issuedExpiresAt)
      ? record.issuedExpiresAt
      : record.expiresAt;
  const country = typeof record.country === "string" ? record.country : null;
  const source: ExitSource = isExitSource(record.source) ? record.source : "tuxler";
  const feed = typeof record.feed === "string" && record.feed !== "" ? record.feed : null;
  return {
    id,
    slot,
    exit,
    exitIp,
    gateway,
    username: id,
    password,
    country,
    source,
    ...(feed === null ? {} : { feed }),
    issuedAt: record.issuedAt,
    expiresAt: record.expiresAt,
    issuedExpiresAt,
    consumer,
    socketId,
  };
}

function readStoredLeases(value: unknown): StoredLease[] {
  if (!Array.isArray(value)) return [];
  const leases: StoredLease[] = [];
  for (const raw of value) {
    const lease = readStoredLease(raw);
    if (lease !== null) leases.push(lease);
  }
  return leases;
}

/** Stored Lease counters; a pre-counter document seeds issued from its active Leases. */
function readLeaseCounters(value: unknown, existingLeases: number): LeaseCounters {
  if (value === null || typeof value !== "object") {
    return { ...emptyLeaseCounters(), issued: existingLeases };
  }
  const record = value as Record<string, unknown>;
  return {
    issued: readCount(record.issued) ?? 0,
    expiredWhileHeld: readCount(record.expiredWhileHeld) ?? 0,
    demandReduced: readCount(record.demandReduced) ?? 0,
    loss: readCount(record.loss) ?? 0,
    released: readCount(record.released) ?? 0,
  };
}

/** An attachment demand survives only when both fields still parse. */
function readAttachmentDemand(
  value: unknown,
  maxParallel: number = MAX_CONSUMER_PARALLEL,
): SocketAttachment["demand"] {
  if (value === null || typeof value !== "object") return null;
  const record = value as Record<string, unknown>;
  if (typeof record.parallel !== "number" || !Number.isFinite(record.parallel)) return null;
  const country = typeof record.country === "string" ? record.country : null;
  return { parallel: clampParallel(record.parallel, maxParallel), country };
}

/** Stored removed-slot tombstones; older documents have none. */
function readRemovedSlots(value: unknown): Record<string, number> {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return {};
  const out: Record<string, number> = {};
  for (const [slot, at] of Object.entries(value as Record<string, unknown>)) {
    if (typeof at === "number" && Number.isFinite(at)) out[slot] = at;
  }
  return out;
}

/** Stored auto-spawn suppression; older documents have none. */
function readAutoSpawnSuppression(value: unknown): AutoSpawnSuppression | null {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  if (record.reason !== "operator-stop" && record.reason !== "operator-drain") return null;
  if (typeof record.slot !== "string" || record.slot === "") return null;
  if (typeof record.at !== "number" || !Number.isFinite(record.at)) return null;
  return { reason: record.reason, slot: record.slot, at: record.at };
}

/**
 * A v1 slot has `phase` and no runtime. The operator's intent decides whether it
 * is lost (running) or stopped (stopped); every runner fact is preserved.
 */
function migrateSlot(
  slot: string,
  value: unknown,
  intent: DesiredEntry["state"],
  now: number,
): RuntimeSlotView {
  const record = (value ?? {}) as Record<string, unknown>;
  const runtime = isRuntimeState(record.runtime)
    ? record.runtime
    : intent === "stopped"
      ? "stopped"
      : "lost";
  return {
    slot,
    bucket: typeof record.bucket === "string" ? record.bucket : null,
    egressProxyKey: readEgressProxyKey(record.egressProxyKey),
    country: typeof record.country === "string" ? record.country : null,
    connected: record.connected === true,
    leasable: typeof record.leasable === "number" ? record.leasable : 0,
    uniqueIps: typeof record.uniqueIps === "number" ? record.uniqueIps : 0,
    changesSpent: typeof record.changesSpent === "number" ? record.changesSpent : 0,
    allowance: typeof record.allowance === "number" ? record.allowance : null,
    runId: typeof record.runId === "string" ? record.runId : null,
    gateway: readGateway(record.gateway),
    channel: readChannelHealth(record.channel),
    gatewayReason: readGatewayReason(record.gatewayReason),
    holdUntil: typeof record.holdUntil === "number" ? record.holdUntil : null,
    supplyReason: readSupplyReason(record.supplyReason),
    cooldownEndsAt:
      typeof record.cooldownEndsAt === "number" && Number.isFinite(record.cooldownEndsAt)
        ? record.cooldownEndsAt
        : null,
    cooldownsUsed:
      typeof record.cooldownsUsed === "number" && Number.isFinite(record.cooldownsUsed)
        ? Math.max(0, Math.floor(record.cooldownsUsed))
        : 0,
    spawnDecision: readSpawnDecision(record.spawnDecision),
    runnerMinutes: readRunnerMinutes(record.runnerMinutes),
    tunnelHealth: readTunnelHealth(record.tunnelHealth),
    poolSpawnDecision: readSpawnDecision(record.poolSpawnDecision),
    autoRetireReason:
      typeof record.autoRetireReason === "string" && record.autoRetireReason !== ""
        ? record.autoRetireReason
        : null,
    connectedAt: typeof record.connectedAt === "number" ? record.connectedAt : null,
    lastSeen: typeof record.lastSeen === "number" ? record.lastSeen : now,
    runtime,
    runtimeSince: typeof record.runtimeSince === "number" ? record.runtimeSince : now,
    deadlineAt: typeof record.deadlineAt === "number" ? record.deadlineAt : null,
    ownerSocketId: typeof record.ownerSocketId === "string" ? record.ownerSocketId : null,
  };
}

function migrateCommand(value: unknown, now: number): StoredCommand {
  const record = (value ?? {}) as Record<string, unknown>;
  const action: CommandAction =
    record.action === "start" ||
    record.action === "stop" ||
    record.action === "rotate" ||
    record.action === "drain"
      ? record.action
      : "stop";
  const status: CommandRecord["status"] =
    record.status === "queued" ||
    record.status === "delivered" ||
    record.status === "acked" ||
    record.status === "failed"
      ? record.status
      : "failed";
  return {
    id: typeof record.id === "string" ? record.id : crypto.randomUUID(),
    action,
    slot: typeof record.slot === "string" ? record.slot : null,
    arg: typeof record.arg === "string" ? record.arg : null,
    params: (record.params ?? null) as StartParams | null,
    issuedAt: typeof record.issuedAt === "number" ? record.issuedAt : now,
    issuedBy: typeof record.issuedBy === "string" ? record.issuedBy : "ui",
    status,
    result: typeof record.result === "string" ? record.result : null,
    ackDeadlineAt: typeof record.ackDeadlineAt === "number" ? record.ackDeadlineAt : null,
    landedRuntime: isRuntimeState(record.landedRuntime) ? record.landedRuntime : null,
    deliveredTo: typeof record.deliveredTo === "string" ? record.deliveredTo : null,
  };
}

function isReport(value: unknown): value is RunnerReport {
  if (value === null || typeof value !== "object") return false;
  const report = value as Record<string, unknown>;
  return (
    typeof report.slot === "string" &&
    typeof report.phase === "string" &&
    typeof report.leasable === "number" &&
    typeof report.uniqueIps === "number" &&
    typeof report.changesSpent === "number"
  );
}

/** A failed dispatch is an operator-facing fact, not just a status code. */
function describeDispatchFailure(status: number, detail: string | null): string {
  const reason =
    status === 401
      ? "the dispatch token was rejected"
      : status === 403
        ? "GitHub refused access; the account may be suspended or the token lacks repository access"
        : status === 404
          ? "repository or workflow not found; check GITHUB_REPO and SLOT_WORKFLOW, and that the account is active"
          : "GitHub rejected the dispatch";
  const suffix = detail === null ? "" : ` — ${detail}`;
  return `dispatch failed (${status}): ${reason}${suffix}`;
}

/** GitHub's own refusal text, bounded so a command stays a one-line status. */
async function readDispatchDetail(response: Response): Promise<string | null> {
  let text: string;
  try {
    text = (await response.text()).trim();
  } catch {
    return null;
  }
  if (text === "") return null;
  try {
    const parsed: unknown = JSON.parse(text);
    if (parsed !== null && typeof parsed === "object" && !Array.isArray(parsed)) {
      const message = (parsed as { message?: unknown }).message;
      if (typeof message === "string" && message.trim() !== "") {
        return message.replace(/\s+/g, " ").trim().slice(0, 160);
      }
    }
  } catch {
    // Not JSON; fall through to the raw text.
  }
  return text.replace(/\s+/g, " ").slice(0, 160);
}

/** Storage outlives code: a config that fails today's validation reverts to defaults. */
function readStoredConfig(value: unknown): PoolConfig | null {
  if (value === null || typeof value !== "object") return null;
  if (validatePoolConfig(value) !== null) return null;
  const config = value as PoolConfig;
  if (typeof config.updatedAt !== "number") return null;
  // A stored legacy default document (one slot, original defaults, no
  // spawn-cap marker) raises to the two-slot baseline on load; the
  // constructor's persist then stores it, so the raise happens once.
  const migrated = migrateLegacyDefaultPoolConfig(config);
  // Keep raw defaults in storage so a field a legacy document never carried
  // still resolves with the default source; config() fills the outward copy.
  return withProxyDefaults({
    ...migrated,
    slots: [...migrated.slots],
    defaults: { ...migrated.defaults },
  });
}

/** A feed or host token that is safe to publish: no credentials, whitespace or URL shape. */
function credentialFreeToken(value: unknown, max = 120): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (trimmed === "" || trimmed.length > max) return null;
  if (/[\s/@\\]/.test(trimmed)) return null;
  return trimmed;
}

/** Validate a record at the boundary; storage must never hold a malformed exit. */
function parseRecord(value: unknown): ExitRecord | Response {
  if (value === null || typeof value !== "object") return fail("record required");
  const record = value as Record<string, unknown>;
  const ip = record.ip;
  const port = record.port;
  const slot = record.slot;
  if (typeof ip !== "string" || ip === "") return fail("record.ip required");
  if (typeof port !== "number" || !Number.isInteger(port) || port <= 0) {
    return fail("record.port must be a positive integer");
  }
  if (typeof slot !== "string" || slot === "") return fail("record.slot required");
  if (record.source !== undefined && !isExitSource(record.source)) {
    return fail("record.source must be tuxler, p2p-residential or vpngate");
  }
  const source: ExitSource = record.source === undefined ? "tuxler" : record.source;
  const firstSeen = typeof record.firstSeen === "number" ? record.firstSeen : Date.now();
  const base = {
    ip,
    port,
    country: typeof record.country === "string" ? record.country : null,
    city: typeof record.city === "string" ? record.city : null,
    slot,
    bucket: typeof record.bucket === "string" ? record.bucket : null,
    live: record.live === true,
    requestedCountry:
      typeof record.requestedCountry === "string" ? record.requestedCountry : null,
    relayCountryIso:
      typeof record.relayCountryIso === "string" ? record.relayCountryIso : null,
    registryCountry:
      typeof record.registryCountry === "string" ? record.registryCountry : null,
    probedCountry: typeof record.probedCountry === "string" ? record.probedCountry : null,
    probedIp: typeof record.probedIp === "string" ? record.probedIp : null,
    probeOk: record.probeOk === true,
    lastProbeAt: typeof record.lastProbeAt === "number" ? record.lastProbeAt : null,
    probeExpiresAt:
      typeof record.probeExpiresAt === "number" ? record.probeExpiresAt : null,
    probeFailure: typeof record.probeFailure === "string" ? record.probeFailure : null,
    firstSeen,
    lastSeen: typeof record.lastSeen === "number" ? record.lastSeen : firstSeen,
  };
  if (source === "vpngate") {
    if (record.protocol !== "socks5") {
      return fail("record.protocol must be socks5 for a vpngate exit");
    }
    const host = credentialFreeToken(record.host, 255);
    if (host === null || !isValidVpngateHost(host)) {
      return fail("record.host must be a VPN Gate hostname for a vpngate exit");
    }
    return {
      ...base,
      source,
      protocol: "socks5",
      host,
    };
  }
  if (source === "p2p-residential") {
    const protocol = record.protocol;
    if (!isProxyProtocol(protocol)) {
      return fail("record.protocol must be socks5 or http for a p2p-residential exit");
    }
    const host = credentialFreeToken(record.host);
    if (host === null) {
      return fail("record.host must be a credential-free host for a p2p-residential exit");
    }
    let feed: string | null = null;
    if (record.feed !== undefined && record.feed !== null) {
      feed = credentialFreeToken(record.feed, 64);
      if (feed === null) return fail("record.feed must be a credential-free name");
    }
    const depth =
      record.depth === undefined || record.depth === null
        ? null
        : typeof record.depth === "number" && Number.isInteger(record.depth) && record.depth >= 0
          ? record.depth
          : null;
    if (record.depth !== undefined && record.depth !== null && depth === null) {
      return fail("record.depth must be a non-negative integer");
    }
    const relayHost = credentialFreeToken(record.relayHost, 255);
    // A P2P Exit is dialled through its own upstream proxy, never through a
    // Tuxler hop chain; an empty chain is the normal shape, not malformed.
    let via: RelayHop[] = [];
    if (record.via !== undefined && record.via !== null) {
      if (!Array.isArray(record.via)) {
        return fail("record.via malformed for a p2p-residential exit");
      }
      if (record.via.length > 0) {
        const hops = readVia(record.via);
        if (hops === null) return fail("record.via malformed for a p2p-residential exit");
        via = hops;
      }
    }
    return {
      ...base,
      source,
      feed,
      protocol,
      host,
      relayHost,
      depth,
      via,
    };
  }
  // A consumer dials `(relayHost, port)`; `ip` is only the egress identity, so a
  // record without a host could never be leased and must be refused, not stored.
  const relayHost = record.relayHost;
  if (typeof relayHost !== "string" || relayHost.trim() === "") {
    return fail("record.relayHost required");
  }
  const depth = record.depth;
  if (typeof depth !== "number" || !Number.isInteger(depth) || depth < 0) {
    return fail("record.depth must be a non-negative integer");
  }
  // A root is dialled directly; a child is only reachable through its parent, so
  // its record must carry the chain. Without it the address is not dialable.
  const via = depth === 0 ? [] : readVia(record.via);
  if (via === null) return fail("record.via required for a child exit");
  return {
    ...base,
    source,
    relayHost,
    depth,
    via,
  };
}

/** Fill the addressing and probe fields an older stored record never had. */
function normaliseStoredRecord(record: Partial<ExitRecord>): ExitRecord {
  const source: ExitSource = isExitSource(record.source) ? record.source : "tuxler";
  const relayHost = storedRelayHost(record.relayHost);
  const depth = storedDepth(record.depth);
  const via = storedVia(record.via);
  const port = record.port ?? 0;
  const proxy =
    source === "p2p-residential" || source === "vpngate"
      ? {
          feed:
            source === "p2p-residential" &&
            typeof record.feed === "string" &&
            credentialFreeToken(record.feed, 64) !== null
              ? credentialFreeToken(record.feed, 64)
              : null,
          protocol:
            source === "vpngate"
              ? ("socks5" as const)
              : isProxyProtocol(record.protocol)
                ? record.protocol
                : undefined,
          host:
            source === "vpngate"
              ? typeof record.host === "string" && isValidVpngateHost(record.host.trim())
                ? record.host.trim()
                : null
              : credentialFreeToken(record.host, 255),
        }
      : null;
  return {
    ip: record.ip ?? "",
    relayHost,
    port,
    depth,
    via,
    country: record.country ?? null,
    city: record.city ?? null,
    slot: record.slot ?? "",
    source,
    ...(proxy === null
      ? {}
      : {
          feed: proxy.feed,
          ...(proxy.protocol === undefined ? {} : { protocol: proxy.protocol as ProxyProtocol }),
          host: proxy.host,
        }),
    bucket: record.bucket ?? null,
    live: record.live === true,
    requestedCountry: record.requestedCountry ?? null,
    relayCountryIso: record.relayCountryIso ?? null,
    registryCountry: record.registryCountry ?? null,
    probedCountry: record.probedCountry ?? null,
    probedIp: record.probedIp ?? null,
    // A record written before the relay host existed cannot be dialled, so its
    // probe evidence is stale by construction: it loads unverified and stays
    // out of the live list until it is registered again with addressing. A P2P
    // Exit is dialable from its own protocol and host instead.
    probeOk:
      isDialable({
        source,
        relayHost,
        depth,
        via,
        port,
        protocol: proxy?.protocol,
        host: proxy?.host,
      }) && record.probeOk === true,
    lastProbeAt: typeof record.lastProbeAt === "number" ? record.lastProbeAt : null,
    probeExpiresAt:
      typeof record.probeExpiresAt === "number" ? record.probeExpiresAt : null,
    probeFailure: record.probeFailure ?? null,
    firstSeen: record.firstSeen ?? 0,
    lastSeen: record.lastSeen ?? 0,
  };
}

/** A stored host is the one a consumer dials; blank or absent is no host at all. */
function storedRelayHost(value: string | null | undefined): string | null {
  return typeof value === "string" && value.trim() !== "" ? value : null;
}

/** A stored depth is the record's role: 0 for a root, 1 for a child. */
function storedDepth(value: number | null | undefined): number | null {
  return typeof value === "number" && Number.isInteger(value) && value >= 0 ? value : null;
}

/** A published Gateway is kept only when its address is dialable. */
function readGateway(value: unknown): GatewayAddress | null {
  if (value === null || typeof value !== "object") return null;
  const address = value as Record<string, unknown>;
  if (typeof address.host !== "string" || address.host.trim() === "") return null;
  if (
    typeof address.port !== "number" ||
    !Number.isInteger(address.port) ||
    address.port <= 0
  ) {
    return null;
  }
  return { host: address.host, port: address.port };
}

/** A finite stored/report number, floored for counts; null when not one. */
function readCount(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value)
    ? Math.max(0, Math.floor(value))
    : null;
}

/** The named supply reason a report carried, or null when it carried none. */
function readSupplyReason(value: unknown): SupplyReason | null {
  return value === "filling" || value === "saturated" || value === "exhausted" || value === "cooling-down"
    ? value
    : null;
}

/** The fresh-yield signal inside a spawn decision, or null when malformed. */
function readFreshYield(value: unknown): SpawnDecisionView["freshYield"] | undefined {
  if (value === null || typeof value !== "object") return undefined;
  const yield_ = value as Record<string, unknown>;
  const recentRoots = readCount(yield_.recentRoots);
  const freshIps = readCount(yield_.freshIps);
  const duplicateIps = readCount(yield_.duplicateIps);
  if (recentRoots === null || freshIps === null || duplicateIps === null) return undefined;
  const lastFreshAt =
    typeof yield_.lastFreshAt === "number" && Number.isFinite(yield_.lastFreshAt)
      ? yield_.lastFreshAt
      : null;
  return {
    recentRoots,
    freshIps,
    duplicateIps,
    healthy: yield_.healthy === true,
    ...(yield_.lastFreshAt === undefined ? {} : { lastFreshAt }),
  };
}

/** A spawn decision from a report, kept only with a known outcome and a reason. */
function readSpawnDecision(value: unknown): SpawnDecisionView | null {
  if (value === null || typeof value !== "object") return null;
  const decision = value as Record<string, unknown>;
  if (
    decision.outcome !== "approved" &&
    decision.outcome !== "refused" &&
    decision.outcome !== "paced"
  ) {
    return null;
  }
  if (typeof decision.reason !== "string" || decision.reason.trim() === "") return null;
  const baseline = readCount(decision.baselineConcurrentRunners);
  const max = readCount(decision.maxConcurrentRunners);
  const freshYield = readFreshYield(decision.freshYield);
  return {
    outcome: decision.outcome,
    reason: decision.reason,
    concurrentRunners: readCount(decision.concurrentRunners) ?? 0,
    ...(baseline === null ? {} : { baselineConcurrentRunners: baseline }),
    ...(max === null ? {} : { maxConcurrentRunners: max }),
    inventory: readCount(decision.inventory) ?? 0,
    demand: readCount(decision.demand) ?? 0,
    ...(freshYield === undefined ? {} : { freshYield }),
  };
}

/** VPN Gate tunnel status summary from a report; malformed input is ignored. */
function readTunnelStatus(value: unknown): SlotTunnelStatusSummary | null {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  const active = readCount(record.active);
  const usExits = readCount(record.usExits);
  const cleanupRecord =
    record.cleanup !== null &&
    typeof record.cleanup === "object" &&
    !Array.isArray(record.cleanup)
      ? (record.cleanup as Record<string, unknown>)
      : null;
  const cleanupState = cleanupRecord?.state;
  if (
    active === null ||
    usExits === null ||
    typeof record.stopped !== "boolean" ||
    cleanupRecord === null ||
    (cleanupState !== "idle" &&
      cleanupState !== "running" &&
      cleanupState !== "done" &&
      cleanupState !== "failed")
  ) {
    return null;
  }
  const cleanupAt =
    typeof cleanupRecord.at === "number" && Number.isFinite(cleanupRecord.at)
      ? cleanupRecord.at
      : null;
  const cleanupDetail =
    typeof cleanupRecord.detail === "string" && cleanupRecord.detail.trim() !== ""
      ? cleanupRecord.detail.trim()
      : null;
  let egress: SlotTunnelStatusSummary["egress"] = null;
  if (record.egress !== null && record.egress !== undefined) {
    if (typeof record.egress !== "object" || Array.isArray(record.egress)) return null;
    const rawEgress = record.egress as Record<string, unknown>;
    if (
      typeof rawEgress.identity !== "string" ||
      rawEgress.identity.trim() === "" ||
      typeof rawEgress.state !== "string" ||
      rawEgress.state.trim() === ""
    ) {
      return null;
    }
    egress = {
      identity: rawEgress.identity.trim(),
      state: rawEgress.state.trim(),
      detail:
        typeof rawEgress.detail === "string" && rawEgress.detail.trim() !== ""
          ? rawEgress.detail.trim()
          : null,
    };
  }
  return {
    active,
    usExits,
    stopped: record.stopped,
    egress,
    cleanup: { state: cleanupState, at: cleanupAt, detail: cleanupDetail },
  };
}

function readTunnelSkip(value: unknown): SlotTunnelSkip | null {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  if (typeof record.reason !== "string" || record.reason.trim() === "") return null;
  if (typeof record.detail !== "string") return null;
  return { reason: record.reason.trim(), detail: record.detail.trim() };
}

function readTunnelFailure(value: unknown): SlotTunnelFailure | null {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  if (
    typeof record.identity !== "string" ||
    record.identity.trim() === "" ||
    typeof record.reason !== "string" ||
    record.reason.trim() === "" ||
    typeof record.detail !== "string" ||
    typeof record.at !== "number" ||
    !Number.isFinite(record.at)
  ) {
    return null;
  }
  return {
    identity: record.identity.trim(),
    reason: record.reason.trim(),
    detail: record.detail.trim(),
    at: record.at,
  };
}

/** VPN Gate tunnel health and inventory from a report; malformed input is ignored. */
function readTunnelHealth(value: unknown): SlotTunnelHealth | null {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  const activeUsExitTunnels = readCount(record.activeUsExitTunnels);
  const onlineUsNodes = readCount(record.onlineUsNodes);
  if (activeUsExitTunnels === null || onlineUsNodes === null) return null;
  const egressNode =
    typeof record.egressNode === "string" && record.egressNode.trim() !== ""
      ? record.egressNode.trim()
      : null;
  const lastRefreshAt =
    typeof record.lastRefreshAt === "number" && Number.isFinite(record.lastRefreshAt)
      ? record.lastRefreshAt
      : null;
  const health: SlotTunnelHealth = {
    egressNode,
    activeUsExitTunnels,
    lastRefreshAt,
    onlineUsNodes,
  };
  if (
    typeof record.cap === "number" &&
    Number.isInteger(record.cap) &&
    record.cap >= VPN_TUNNEL_CAP_MIN &&
    record.cap <= VPN_TUNNEL_CAP_MAX
  ) {
    health.cap = record.cap;
  }
  const usExitCapacity = readCount(record.usExitCapacity);
  if (usExitCapacity !== null) health.usExitCapacity = usExitCapacity;
  const status = readTunnelStatus(record.status);
  if (status !== null) health.status = status;
  const skip = readTunnelSkip(record.skip);
  if (skip !== null) health.skip = skip;
  const lastFailure = readTunnelFailure(record.lastFailure);
  if (lastFailure !== null) health.lastFailure = lastFailure;
  return health;
}

/** Publish tunnel health with defaults for legacy views and server staleness. */
function tunnelHealthView(
  health: SlotTunnelHealth | null,
  lastSeen: number,
  now: number,
  fallbackCap: number = DEFAULT_VPN_TUNNEL_CAP,
): SlotTunnelHealthView {
  const base: SlotTunnelHealth =
    health ?? {
      egressNode: null,
      activeUsExitTunnels: 0,
      lastRefreshAt: null,
      onlineUsNodes: 0,
    };
  const cap = health?.cap ?? fallbackCap;
  const lastRefreshAt = health?.lastRefreshAt ?? null;
  const stale =
    health === null ||
    lastRefreshAt === null ||
    now - lastSeen > VPN_GATE_INVENTORY_STALE_MS ||
    now - lastRefreshAt > VPN_GATE_INVENTORY_STALE_MS;
  return {
    ...base,
    cap,
    usExitCapacity: health?.usExitCapacity ?? Math.max(1, cap - 1),
    status: health?.status ?? null,
    skip: health?.skip ?? null,
    lastFailure: health?.lastFailure ?? null,
    stale,
  };
}

/** Runner-minutes quota state from a report, kept only when all figures are. */
function readRunnerMinutes(value: unknown): RunnerMinutesQuotaView | null {
  if (value === null || typeof value !== "object") return null;
  const minutes = value as Record<string, unknown>;
  const consumed = readCount(minutes.consumedMinutes);
  const reserved = readCount(minutes.reservedMinutes);
  const ceiling = readCount(minutes.ceilingMinutes);
  const headroom = readCount(minutes.headroomMinutes);
  if (consumed === null || reserved === null || ceiling === null || headroom === null) {
    return null;
  }
  return {
    consumedMinutes: consumed,
    reservedMinutes: reserved,
    ceilingMinutes: ceiling,
    headroomMinutes: headroom,
  };
}

/** A stored backstop ledger, or a fresh one when the document predates it. */
function readSpawnLedger(value: unknown, now: number): RunnerMinutesLedger {
  if (value === null || typeof value !== "object") return emptyRunnerMinutesLedger(now);
  const ledger = value as Record<string, unknown>;
  const reservations = Array.isArray(ledger.reservations)
    ? ledger.reservations.flatMap((entry) => {
        if (entry === null || typeof entry !== "object") return [];
        const reservation = entry as Record<string, unknown>;
        if (typeof reservation.slot !== "string" || reservation.slot === "") return [];
        const reservedMinutes = readCount(reservation.reservedMinutes);
        if (reservedMinutes === null) return [];
        if (typeof reservation.dispatchedAt !== "number" || !Number.isFinite(reservation.dispatchedAt)) {
          return [];
        }
        return [
          {
            slot: reservation.slot,
            reservedMinutes,
            dispatchedAt: reservation.dispatchedAt,
          },
        ];
      })
    : [];
  return {
    day: typeof ledger.day === "string" && ledger.day !== "" ? ledger.day : new Date(now).toISOString().slice(0, 10),
    consumedMinutes: readCount(ledger.consumedMinutes) ?? 0,
    reservations,
  };
}

/** Stored recent root IPs inside the window, well-formed entries only. */
function readRecentRootIps(value: unknown, now: number): Array<{ ip: string; at: number }> {
  if (!Array.isArray(value)) return [];
  return value
    .flatMap((entry) => {
      if (entry === null || typeof entry !== "object") return [];
      const seen = entry as Record<string, unknown>;
      if (typeof seen.ip !== "string" || seen.ip === "") return [];
      if (typeof seen.at !== "number" || !Number.isFinite(seen.at)) return [];
      if (now - seen.at > FRESH_YIELD_WINDOW_MS) return [];
      return [{ ip: seen.ip, at: seen.at }];
    })
    .slice(-MAX_RECENT_ROOT_IPS);
}

/** Stored root-yield observations, well-formed entries only, newest last. */
function readRootYieldObservations(value: unknown): RootYieldObservation[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((entry) => {
    if (entry === null || typeof entry !== "object") return [];
    const observation = entry as Record<string, unknown>;
    if (typeof observation.at !== "number" || !Number.isFinite(observation.at)) return [];
    if (observation.outcome !== "fresh" && observation.outcome !== "duplicate") return [];
    return [{ at: observation.at, outcome: observation.outcome }];
  });
}

const CHANNEL_STATUSES = ["connected", "connecting", "retrying", "disconnected"] as const;
const GATEWAY_NULL_REASONS = [
  "channel-disconnected",
  "tunnel-not-published",
  "tunnel-failed",
  "lease-credential-missing",
] as const;

/**
 * A runner's channel-health view, kept only when every field is well-typed.
 * Anything else (a runner predating the field, or a malformed view) reads
 * as unknown, never as a guessed status.
 */
function readChannelHealth(value: unknown): ChannelHealthView | null {
  if (value === null || typeof value !== "object") return null;
  const record = value as Record<string, unknown>;
  const status = record.status;
  if (typeof status !== "string" || !(CHANNEL_STATUSES as readonly string[]).includes(status)) {
    return null;
  }
  if (typeof record.firstDialFailed !== "boolean" || typeof record.retrying !== "boolean") {
    return null;
  }
  if (typeof record.attempts !== "number" || !Number.isInteger(record.attempts) || record.attempts < 0) {
    return null;
  }
  if (record.lastError !== null && typeof record.lastError !== "string") return null;
  if (
    record.nextRetryAt !== undefined &&
    record.nextRetryAt !== null &&
    typeof record.nextRetryAt !== "number"
  ) {
    return null;
  }
  return {
    status: status as ChannelHealthView["status"],
    firstDialFailed: record.firstDialFailed,
    attempts: record.attempts,
    retrying: record.retrying,
    lastError: record.lastError as string | null,
    ...(record.nextRetryAt === undefined ? {} : { nextRetryAt: record.nextRetryAt as number | null }),
  };
}

/** A named gateway-null reason, kept only when it is one of the known four. */
function readGatewayReason(value: unknown): GatewayNullReason | null {
  return typeof value === "string" && (GATEWAY_NULL_REASONS as readonly string[]).includes(value)
    ? (value as GatewayNullReason)
    : null;
}

/** Two reports name the same endpoint; a different loopback port is a move. */
function sameGateway(left: GatewayAddress, right: GatewayAddress): boolean {
  return left.host === right.host && left.port === right.port;
}

/** One hop of a child's parent chain, or null when any hop is not dialable. */
function readVia(value: unknown): RelayHop[] | null {
  if (!Array.isArray(value) || value.length === 0) return null;
  const hops: RelayHop[] = [];
  for (const raw of value) {
    if (raw === null || typeof raw !== "object") return null;
    const hop = raw as Record<string, unknown>;
    if (typeof hop.relayHost !== "string" || hop.relayHost.trim() === "") return null;
    if (typeof hop.port !== "number" || !Number.isInteger(hop.port) || hop.port <= 0) return null;
    if (typeof hop.ip !== "string" || hop.ip === "") return null;
    hops.push({ relayHost: hop.relayHost, port: hop.port, ip: hop.ip });
  }
  return hops;
}

/** A stored chain is evidence only when every hop is still dialable. */
function storedVia(value: RelayHop[] | null | undefined): RelayHop[] | null {
  if (!Array.isArray(value) || value.length === 0) return null;
  return readVia(value);
}

/**
 * Whether a consumer could dial this record from the record alone. `ip` is the
 * residential egress identity; `(relayHost, port)` is the address, `depth` says
 * whether it is a root or a child, and a child also needs its parent chain.
 */
function isDialable(
  record: Pick<
    ExitRecord,
    "source" | "relayHost" | "depth" | "via" | "port" | "protocol" | "host"
  >,
): boolean {
  if (record.source === "p2p-residential" || record.source === "vpngate") {
    const host = typeof record.host === "string" ? record.host.trim() : "";
    const validHost =
      record.source === "vpngate"
        ? isValidVpngateHost(host)
        : credentialFreeToken(record.host, 255) !== null;
    return (
      isProxyProtocol(record.protocol) &&
      (record.source !== "vpngate" || record.protocol === "socks5") &&
      validHost &&
      typeof record.port === "number" &&
      record.port > 0
    );
  }
  const host = storedRelayHost(record.relayHost);
  const depth = storedDepth(record.depth);
  if (host === null || depth === null) return false;
  if (depth === 0) return true;
  return storedVia(record.via) !== null;
}

/**
 * The pool's single liveness rule. A writer's `live` flag is never trusted: an
 * exit is live only while it is dialable, its last probe passed and the probe
 * has not expired.
 */
function isEffectivelyLive(
  record: Pick<
    ExitRecord,
    | "source"
    | "probeOk"
    | "probeExpiresAt"
    | "relayHost"
    | "depth"
    | "via"
    | "port"
    | "protocol"
    | "host"
  >,
  now: number,
): boolean {
  return (
    isDialable(record) &&
    record.probeOk === true &&
    typeof record.probeExpiresAt === "number" &&
    record.probeExpiresAt > now
  );
}

/** Write the computed liveness back onto a record in place. */
function applyLiveness(record: ExitRecord, now: number): ExitRecord {
  record.live = isEffectivelyLive(record, now);
  return record;
}

/** A credential-free proxy key from a report or stored view, or null when absent/malformed. */
function readEgressProxyKey(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (trimmed === "") return null;
  const parts = parseProxyKey(trimmed);
  if (parts !== null) return `${parts.protocol}:${parts.host}:${parts.port}`;
  return proxyKeyFromExitIdentity(trimmed);
}

/** Upper-case a country claim; absent or blank is no claim at all. */
function countryCode(value: string | null | undefined): string | null {
  if (typeof value !== "string") return null;
  const upper = value.trim().toUpperCase();
  return upper === "" ? null : upper;
}

/** Why a record may not enter the pool for its slot, or `null` when it may. */
function countryRefusal(record: ExitRecord, slotCountry: string | null): string | null {
  // The record wins; a slot view is the fallback for an older writer.
  const requested = countryCode(record.requestedCountry ?? slotCountry ?? null);
  // `any` and anything unknown (not a two-letter code) accepts every country.
  if (requested === null || !/^[A-Z]{2}$/.test(requested) || requested === "ANY") {
    return null;
  }
  const relayIso = countryCode(record.relayCountryIso);
  // An old writer has no ISO, so a two-letter `country` is its only claim. A
  // full display name (e.g. "United States") is never a refusal by itself.
  const relayName = countryCode(record.country);
  const relay =
    relayIso ?? (relayName !== null && /^[A-Z]{2}$/.test(relayName) ? relayName : null);
  if (relay !== null && relay !== requested) {
    return `relay country ${relay} does not match requested ${requested} for ${record.slot}`;
  }
  const registry = countryCode(record.registryCountry);
  if (registry !== null && registry !== requested) {
    return `registry country ${registry} does not match requested ${requested} for ${record.slot}`;
  }
  if (record.probeOk === true) {
    const probed = countryCode(record.probedCountry);
    if (probed === null) {
      return `probe country is missing for a passing probe, requested ${requested} for ${record.slot}`;
    }
    if (probed !== requested) {
      return `probe country ${probed} does not match requested ${requested} for ${record.slot}`;
    }
  }
  return null;
}
