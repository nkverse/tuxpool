/**
 * One runner slot.
 *
 * A slot is one Runner with one egress IP (a local Docker container by default,
 * or an optional GitHub Actions runner). It buys `roots` root exits from that
 * bucket (each costs one change), fans each into `branch` children, holds the
 * whole forest, then reports that it should be replaced. Replacement is the
 * slot launcher's job, not the process's: a process cannot give itself a new IP.
 *
 * Why depth 1: it is the only depth measured to fill reliably. Depth 2 is refused
 * most of the time by the relay (docs/measurements.md §10). Depth 1 turns a
 * 10-change bucket into roughly `roots × branch` leasable exits.
 */
import {
  emptyBucketState,
  isSpent,
  readBucket,
  type BucketOptions,
  type BucketState,
} from "./bucket.ts";
import { TuxlerSessionError } from "./tuxler/control.ts";
import { IpLedger } from "./ip-ledger.ts";
import type { CommandInbox } from "./pool/command-inbox.ts";
import {
  DEFAULT_PROXY_SETTINGS,
  DEFAULT_VPN_TUNNEL_CAP,
  exitIdentity,
  type BucketDayCounter,
  type ExitRecord,
  type GatewayNullReason,
  type RunnerReport,
} from "./pool/protocol.ts";
import { startPublisher, type Publisher, type RelayPublishOptions } from "./tunnel-publish.ts";
import type { TunnelConfig } from "./tunnel.ts";
import type { PoolRegistry, UnregisterRequest } from "./pool/registry.ts";
import type { EndpointResolver } from "./tuxler/transport.ts";
import {
  connectViaProxy,
  formatProxyKey,
  type ProxyConfig,
} from "./tuxler/proxy.ts";
import { startGateway } from "./tuxler/gateway.ts";
import type { SocksServer, TunnelDialer } from "./tuxler/socks.ts";
import {
  ChangeLedger,
  TreeBuilder,
  parseProbeEndpoint,
  type ProbeFn,
  type TreeEvent,
  type TreeReport,
} from "./tree.ts";
import {
  EXIT_FILL_COUNTRY,
  EXIT_FILL_DEFAULT_ECHO_URL,
  P2P_PROBE_TIMEOUT_MS,
  buildExitFillRecord,
  buildVpnGateExitRecord,
  defaultExitFillEcho,
  initialExitFillFeedWindowOffset,
  probeP2pExit,
  runExitFillPass,
  type ExitFillCandidateClient,
  type ExitFillEchoFn,
  type ExitFillFeedWindowState,
  type ExitFillQualified,
} from "./tuxler/exit-fill.ts";
import {
  SWEEP_DEFAULT_MAX_PROBE_MS,
  fetchOwnEgressIp,
  type ProxyVerdictReport,
  type SweepFeed,
} from "./tuxler/sweep.ts";
import {
  cymruLookup,
  type AsnLookup,
} from "./tuxler/validate.ts";
import { HOME_SUPPLY_KEY, SupplyTracker } from "./supply.ts";
import { MAX_BRANCH, MAX_ROOTS } from "./limits.ts";
import { decideRotation, rotateBelowFor } from "./rotation.ts";
import {
  resolveDirectEgressIp,
  selectRunnerEgress,
  type EgressSelection,
  type RunnerEgressOptions,
} from "./vpngate/egress-selection.ts";
import { rankUsVpnGateNodes, type VpnGateListResult, type VpnGateNode } from "./vpngate/provider.ts";
import type { VpnTunnel } from "./vpngate/tunnel-supervisor.ts";
import type { VpnGateExitSource } from "./vpngate/us-exits.ts";

type RecycleReason =
  | "egress-ip-reused"
  | "hold-complete"
  | "build-failed"
  | "budget-exhausted"
  | "bucket-unreadable"
  | "egress-selection-failed"
  /** The selected VPN Gate egress tunnel died; a fresh Slot takes over. */
  | "egress-tunnel-lost"
  | "login-rejected"
  /** The relay blocks exit traffic from this hosting/datacenter egress. */
  | "hosting-banned"
  /** The cockpit stopped this slot; the workflow must not re-dispatch it. */
  | "stop-requested"
  /** The cockpit drained it: stop buying, finish the hold, then recycle. */
  | "drained";

/** Current pool demand and supply, read from the latest pool snapshot. */
export interface PoolState {
  /** Total consumer demand currently declared at the pool edge. */
  demand: number;
  /** Pool-wide leasable exits, from the edge allocator's snapshot. */
  leasable: number;
  /**
   * Exits currently held under active Leases. Snapshot `leasable` excludes
   * these, so together `leasable + leased` is the pool's total usable supply.
   */
  leased: number;
}

interface PoolDemandView extends PoolState {
  demandExceedsLeasable: boolean;
}

const countOrZero = (value: number | undefined): number =>
  typeof value === "number" && Number.isFinite(value) ? Math.max(0, value) : 0;

function poolDemandView(state: PoolState | undefined): PoolDemandView {
  const demand = countOrZero(state?.demand);
  const leasable = countOrZero(state?.leasable);
  const leased = countOrZero(state?.leased);
  // A leased exit is already supply for a waiting consumer; only demand beyond
  // both leasable and leased exits is unmet. Equivalently max(0, demand - leased) > leasable.
  return { demand, leasable, leased, demandExceedsLeasable: demand > leasable + leased };
}

export interface SlotOptions {
  email: string;
  password: string;
  relayHost?: string;
  /** Child sessions per root. Five matches the relay's measured concurrent tunnels. */
  branch?: number;
  /**
   * Root trees to build at the start. A floor and initial shape, not a ceiling:
   * a productive home Bucket keeps growing the forest up to `MAX_ROOTS`.
   */
  roots?: number;
  country?: string;
  holdMinutes?: number;
  pacingMs?: number;
  /** How often held exits are probed; defaults to 60 s. */
  probeIntervalMs?: number;
  /**
   * The hold loop's backstop tick; defaults to 5 s. Tree ready/dead events and
   * inbox commands wake the loop immediately, so this only bounds how long a
   * missed event can hide. It is a test/ops knob: tests shrink it so a
   * two-sweep death is quick, production keeps the cadence that makes `stop`
   * feel immediate even if a wake is lost.
   */
  tickMs?: number;
  /** The commands and registry heartbeat cadence; defaults to 30 s. */
  heartbeatMs?: number;
  /** The shared registry that settles duplicate exits across runners. */
  registry?: PoolRegistry;
  /** This runner's identity in the registry; defaults to `local`. */
  slot?: string;
  /**
   * The Lease HMAC key (`TUXPOOL_LEASE_SECRET`), separate from the Pool token.
   * Blank means no Gateway: the Slot still holds its Exits but publishes no
   * address. It is never read from the Pool token.
   */
  leaseSecret?: string;
  /**
   * How often the Gateway re-checks open leased sockets for expiry, a lost Exit
   * and the per-Lease cap; defaults to 3 s. `TUXPOOL_GATEWAY_SWEEP_MS` overrides
   * it in the script.
   */
  gatewaySweepMs?: number;
  /**
   * Concurrent sockets the Gateway serves for one Lease id; defaults to 512 and
   * must be from 1 to 1024. `TUXPOOL_GATEWAY_LEASE_SOCKET_CAP` overrides it.
   */
  gatewayLeaseSocketCap?: number;
  /**
   * The outbound tunnel that publishes the Gateway on the relay host. A blank
   * host or user means no tunnel: the Gateway may still listen, but the Slot
   * publishes no address.
   */
  tunnel?: TunnelConfig;
  /**
   * Publish through the Gateway relay: register the allocated loopback port and
   * report the stable endpoint. Absent means local mode, which reports the
   * tunnel's own loopback port and registers nothing.
   */
  relay?: RelayPublishOptions;
  /** A record not refreshed within this window is pruned. Defaults to 180 s. */
  registryTtlMs?: number;
  /** Commands from the cockpit arrive here and are applied at loop boundaries. */
  inbox?: CommandInbox;
  /** Publish the slot's state for the cockpit; best-effort. */
  report?: (report: RunnerReport) => void;
  /**
   * Current consumer demand and pool supply (leasable plus leased exits) from
   * the latest pool snapshot. The slot channel updates this object on every
   * broadcast; tests inject a change by mutating it. Absent means zeros.
   */
  poolState?: PoolState;
  /** GitHub Actions run id, so the cockpit can cancel a stuck slot. */
  runId?: string | null;
  /** Where `serverN.ipsharkk.com` resolves; identity in production, loopback in tests. */
  resolveEndpoint?: EndpointResolver;
  /** Dial every direct Tuxler socket through this proxy. */
  proxy?: ProxyConfig;
  /**
   * Runner-owned egress selection before Tuxler login. When present and no
   * explicit `proxy` pin is supplied, the runner tries non-US VPN Gate, then US
   * VPN Gate, then the injected sweep selector, and cleans up the VPN tunnel
   * supervisor when the cycle ends.
   */
  egress?: RunnerEgressOptions;
  /** The live exit probe, injected so tests never touch the network. */
  probe?: ProbeFn;
  /**
   * Consecutive metered-empty purchases that saturate a Bucket. Defaults to the
   * tracker's `K = 3`; `TUXPOOL_SATURATION_STRIKES` overrides it in the script.
   */
  saturationStrikes?: number;
  /**
   * How long a saturated Bucket stops spending. Defaults to the tracker's five
   * minutes; `TUXPOOL_SATURATION_COOLDOWN_MS` overrides it in the script and tests
   * pass milliseconds.
   */
  saturationCooldownMs?: number;
  /** Read this slot's bucket; injected so tests never log in to the real relay. */
  bucketReader?: (options: BucketOptions) => Promise<BucketState>;
  /**
   * Allow a slot to start on a partially spent metered bucket when its remaining
   * allowance is known positive. Defaults off: the gate requires an untouched
   * bucket. `TUXPOOL_ALLOW_PARTIALLY_SPENT_BUCKET` overrides it in the script.
   */
  allowPartiallySpentBucket?: boolean;
  /**
   * Demand-driven acquisition: startup builds one Root with `branchFloor`
   * Children, and growth buys one exit at a time only while demand exceeds
   * leasable exits. Defaults off, which builds the previous proactive full shape
   * and grows without a demand check. `TUXPOOL_DEMAND_DRIVEN_GROWTH` overrides it
   * in the script.
   */
  demandDrivenGrowth?: boolean;
  /**
   * Children built with the minimal startup Root when `demandDrivenGrowth` is on.
   * Clamped to `0..1`; the configured `branch` remains the growth target and
   * ceiling behavior. Defaults to 0. `TUXPOOL_BRANCH_FLOOR` overrides it.
   */
  branchFloor?: number;
  /**
   * The leasable pool size below which a dry own Bucket ends the Cycle. Defaults
   * to seven Roots, capped by the configured `roots` when the operator asked for
   * fewer than seven; an explicit value is clamped to `0..1000`. `0` disables
   * early rotation, `1` rotates only on an empty pool, and `TUXPOOL_ROTATE_BELOW`
   * overrides it in the script. See `src/rotation.ts`.
   */
  rotateBelow?: number;
  /**
   * Trees one refill pass may buy before yielding to the next sweep.
   * Defaults to the raised pass budget of ten; the pool config's
   * `refillBudget` overrides it through `TUXPOOL_REFILL_BUDGET`.
   */
  refillBudget?: number;
  /**
   * Effective per-slot VPN tunnel cap from the Pool config, environment override
   * or default (32). The tunnel supervisor enforces it with one tunnel reserved
   * for VPN Gate egress; `TUXPOOL_VPN_TUNNEL_CAP` supplies it in the script.
   */
  vpnTunnelCap?: number;
  /**
   * Pool proxy-memory client for the background exit-fill pass. The script
   * injects the authenticated HTTP client; tests inject a fake. Absent means
   * this Slot runs no exit fill unless a VPN Gate exit source is configured.
   */
  exitFillPool?: ExitFillCandidateClient | null;
  /**
   * VPN Gate US exit source used by the background exit-fill pass: the shared
   * provider client and Slot tunnel supervisor. Defaults to the egress VPN Gate
   * source when that supervisor can open US exit tunnels.
   */
  vpnGateExits?: VpnGateExitSource | null;
  /**
   * Feed list for the lazy feed fallback. Absent resolves the sweep operator
   * overrides and the five built-in feeds; an empty list disables fallback.
   */
  exitFillFeeds?: readonly SweepFeed[];
  /** The CONNECT echo through a candidate proxy; defaults to the IP echo endpoint. */
  exitFillEcho?: ExitFillEchoFn;
  /** Optional liveness echo for held P2P Exits; defaults to exitFillEcho. */
  exitFillProbe?: ExitFillEchoFn;
  /** The routing registry/ASN lookup; defaults to Team Cymru. */
  exitFillLookup?: AsnLookup;
  /**
   * The Runner's own public egress IP, or a resolver for it, so an echoed
   * candidate IP equal to it is rejected. Defaults to this Slot's bucket IP.
   */
  ownEgressIp?: string | (() => string | Promise<string>);
  /**
   * How often the runner refreshes the VPN Gate list while holding; defaults
   * to five minutes. Tests shrink it to prove the refresh cadence.
   */
  vpnGateRefreshMs?: number;
  /** Exit-fill time box in ms; defaults to five minutes. */
  exitFillTimeBoxMs?: number;
  /** Exit-fill probe concurrency; defaults to 8. */
  exitFillConcurrency?: number;
  /** Exit-fill free-feed candidate window cap per pass; defaults to 500. */
  exitFillFeedCap?: number;
  /** Exit-fill verdict batch size per Pool report request; defaults to 50. */
  exitFillVerdictBatchSize?: number;
  /** Optional IP echo URL override; defaults to EXIT_PROBE_URL or ipwho.is. */
  exitFillEchoUrl?: string;
  log?: (line: string) => void;
}

interface HeldP2pExit {
  identity: string;
  /** The held record carries the published probe evidence and expiry. */
  record: ExitRecord;
  proxy: ProxyConfig;
  /** Last failure detail, held locally until a second failure retires the Exit. */
  probeFailure: string | null;
  probeFailures: number;
  settledProbeAt: number | null;
}

interface HeldVpnGateExit {
  identity: string;
  record: ExitRecord;
  tunnel: VpnTunnel;
  node: VpnGateNode;
  settledProbeAt: number | null;
  probeFailure: string | null;
  probeFailures: number;
}

interface RunSlotState {
  /** The credential-free identity selected for this cycle, once known. */
  egressIdentity: string | null;
  detachEgressListener?: () => void;
  detachVpnGateExitListener?: () => void;
}

/** Run an async mapper with at most `limit` probes in flight. */
async function mapLimit<T, R>(
  items: readonly T[],
  limit: number,
  fn: (item: T) => Promise<R>,
): Promise<R[]> {
  if (items.length === 0) return [];
  const results = new Array<R>(items.length);
  let next = 0;
  const workers = Array.from(
    { length: Math.min(Math.max(1, limit), items.length) },
    async () => {
      for (;;) {
        const index = next;
        next += 1;
        if (index >= items.length) return;
        results[index] = await fn(items[index]!);
      }
    },
  );
  await Promise.all(workers);
  return results;
}

export interface SlotResult {
  recycle: boolean;
  reason: RecycleReason;
  bucket: BucketState;
  reports: TreeReport[];
  uniqueIps: number;
  leasable: number;
  changesSpent: number;
  /** Changes spent and exits acquired per bucket-day in this Cycle. */
  bucketDays: BucketDayCounter[];
}

/** Default cadence for the hold-time live probe. */
const EXIT_PROBE_INTERVAL_MS = 60_000;

/** Default cadence for refreshing the VPN Gate list while holding. */
const VPN_GATE_REFRESH_MS = 5 * 60_000;

/** Default hold-loop tick: command latency and the floor between probe sweeps. */
const HOLD_TICK_MS = 5_000;

/** A refill pass buys at most this many trees by default; growth continues on later passes. */
const REFILL_PASS_BUDGET = 10;

/** The Root and Child caps live in `limits.ts`; re-exported here for `runner.ts` importers. */
export { MAX_BRANCH, MAX_ROOTS };

/** The named proxy outcome for the Cycle ending with this result. */
function proxyOutcomeForResult(result: SlotResult): string {
  switch (result.reason) {
    case "hosting-banned":
    case "login-rejected":
    case "bucket-unreadable":
    case "egress-ip-reused":
    case "egress-tunnel-lost":
    case "egress-selection-failed":
      return result.reason;
    case "build-failed": {
      const repeatedLoginFailures = result.reports.reduce(
        (total, report) => total + (report.failures.login ?? 0),
        0,
      );
      return result.changesSpent === 0 && repeatedLoginFailures >= 2
        ? "root-login-failed"
        : "build-failed";
    }
    case "stop-requested":
      return "stop-requested";
    case "drained":
      return "drained";
    case "hold-complete":
    case "budget-exhausted":
      return result.leasable > 0 ? "success" : "build-failed";
  }
}

/**
 * Run one Slot Cycle and report the selected proxy's credential-free key and
 * outcome in the existing report payload when the Cycle ends or its build fails.
 */
export async function runSlot(options: SlotOptions): Promise<SlotResult> {
  const reportSink = options.report;
  const log = options.log ?? ((line: string) => console.log(line));
  let lastReport: RunnerReport | null = null;
  const state: RunSlotState = { egressIdentity: null };
  const coreOptions: SlotOptions =
    reportSink === undefined
      ? options
      : {
          ...options,
          report: (report) => {
            lastReport = report;
            reportSink(report);
          },
        };
  try {
    const result = await runSlotCore(coreOptions, state);
    const proxyKey = state.egressIdentity;
    if (reportSink !== undefined && proxyKey !== null) {
      const poolDemand = poolDemandView(options.poolState);
      const base: RunnerReport = lastReport ?? {
        slot: options.slot ?? "local",
        bucket: result.bucket.clientIp,
        country: options.country ?? "US",
        phase: "building",
        leasable: result.leasable,
        uniqueIps: result.uniqueIps,
        changesSpent: result.changesSpent,
        bucketDays: result.bucketDays,
        allowance: null,
        runId: options.runId ?? null,
        demand: poolDemand.demand,
        poolLeasable: poolDemand.leasable,
        demandExceedsLeasable: poolDemand.demandExceedsLeasable,
      };
      try {
        reportSink({
          ...base,
          leasable: result.leasable,
          uniqueIps: result.uniqueIps,
          changesSpent: result.changesSpent,
          bucketDays: result.bucketDays,
          gateway: null,
          holdUntil: null,
          proxyKey,
          egressProxyKey: null,
          proxyOutcome: proxyOutcomeForResult(result),
        });
      } catch (error) {
        log(`report failed (${(error as Error).message})`);
      }
    }
    return result;
  } finally {
    try {
      state.detachEgressListener?.();
    } catch {
      // The listener detach is best-effort cleanup.
    }
    try {
      state.detachVpnGateExitListener?.();
    } catch {
      // The listener detach is best-effort cleanup.
    }
    const supervisors = new Set<{ cleanup?: () => Promise<void> }>();
    const egressSupervisor = options.egress?.vpnGate?.supervisor;
    if (egressSupervisor !== undefined) supervisors.add(egressSupervisor);
    const exitSupervisor = options.vpnGateExits?.supervisor;
    if (exitSupervisor !== undefined) supervisors.add(exitSupervisor);
    for (const supervisor of supervisors) {
      if (supervisor.cleanup === undefined) continue;
      try {
        await supervisor.cleanup();
      } catch (error) {
        log(`vpngate: supervisor cleanup failed (${(error as Error).message})`);
      }
    }
  }
}

async function runSlotCore(
  options: SlotOptions,
  state: RunSlotState,
): Promise<SlotResult> {
  const log = options.log ?? ((line: string) => console.log(line));
  const currentPoolDemand = (): PoolDemandView => poolDemandView(options.poolState);
  const demandExceedsLeasable = (): boolean => currentPoolDemand().demandExceedsLeasable;
  const demandDrivenGrowth = options.demandDrivenGrowth === true;
  const demandAllowsGrowth = (): boolean =>
    !demandDrivenGrowth || demandExceedsLeasable();
  const rawBranchFloor = options.branchFloor;
  const branchFloor =
    typeof rawBranchFloor === "number" && Number.isFinite(rawBranchFloor)
      ? Math.max(0, Math.min(1, Math.trunc(rawBranchFloor)))
      : 0;
  // `roots` is the starting floor and initial shape. Clamping it to the same
  // maximum growth enforces means an oversized config cannot outgrow the cap.
  const roots = Math.max(1, Math.min(options.roots ?? 10, MAX_ROOTS));
  // `branch` is the starting floor and initial fan-out. Clamping it to the same
  // maximum growth enforces means an oversized config cannot outgrow the cap.
  const branch = Math.max(1, Math.min(options.branch ?? 10, MAX_BRANCH));
  // Minimal-floor startup ignores the proactive root count and builds one root.
  const startingRoots = demandDrivenGrowth ? 1 : roots;
  const probeInterval = options.probeIntervalMs ?? EXIT_PROBE_INTERVAL_MS;
  // Early rotation ends the Cycle when the runner's own Bucket can no longer buy
  // a Root and the pool is under the shape the operator asked for.
  const rotateBelow = rotateBelowFor(options.rotateBelow, roots);
  const passBudget = Math.max(
    1,
    Math.floor(
      options.refillBudget !== undefined && Number.isFinite(options.refillBudget)
        ? options.refillBudget
        : REFILL_PASS_BUDGET,
    ),
  );

  // ---- Event-driven reactions (ticket 04) ----
  //
  // Exit-ready and exit-dead events from the trees, and commands landing in
  // the inbox, wake the hold loop at once instead of waiting for the tick.
  // The tick, probe sweep, and heartbeat remain only as backstop sweeps that
  // reconcile anything an event missed. Reactions themselves run on one
  // serialized chain (settle/unregister/publish only); refill passes stay on
  // the slot-loop thread, requested via `pendingRefill`.
  let wakeGeneration = 0;
  let wakeWaiters: Array<() => void> = [];
  const signalWake = (): void => {
    wakeGeneration += 1;
    const waiters = wakeWaiters;
    wakeWaiters = [];
    for (const resolve of waiters) resolve();
  };
  const waitForWakeOrTick = (ms: number): Promise<void> =>
    new Promise((resolve) => {
      let timer: ReturnType<typeof setTimeout> | undefined;
      const waiter = (): void => {
        if (timer !== undefined) clearTimeout(timer);
        resolve();
      };
      timer = setTimeout(() => {
        wakeWaiters = wakeWaiters.filter((candidate) => candidate !== waiter);
        resolve();
      }, ms);
      wakeWaiters.push(waiter);
    });
  if (options.inbox !== undefined) options.inbox.setPushListener(signalWake);

  /** VPN Gate inventory from the latest successful provider fetch. */
  let vpnGateOnlineUsNodes = 0;
  let vpnGateLastRefreshAt: number | null = null;
  /** Cycle-start list captured during egress selection, reused by exit-fill. */
  const vpnGateCycleStartLists: VpnGateListResult[] = [];

  // ---- Egress selection (ticket 05) ----
  //
  // Selection happens before any Tuxler login and is fixed for the whole Cycle.
  // An explicit `proxy` pin (manual TUXLER_PROXY selection) keeps its previous
  // behaviour; otherwise the runner tries non-US VPN Gate, then US VPN Gate,
  // then its sweep selector, and never switches egress after this point.
  let egressSelection: EgressSelection =
    options.proxy === undefined
      ? {
          kind: "direct",
          identity: null,
          rejections: [],
          vpnGateFallbackReason: null,
        }
      : {
          kind: "sweep",
          proxy: options.proxy,
          identity: formatProxyKey(options.proxy),
          rejections: [],
          vpnGateFallbackReason: null,
        };
  if (
    options.proxy === undefined &&
    options.egress !== undefined &&
    (options.egress.vpnGate !== undefined ||
      options.egress.sweep !== undefined ||
      options.egress.directEgressIp !== undefined ||
      options.egress.loadExclusions !== undefined)
  ) {
    let directIp: string;
    try {
      directIp = await resolveDirectEgressIp(options.egress.directEgressIp);
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      log(`egress selection failed: ${detail}`);
      return {
        recycle: true,
        reason: "egress-selection-failed",
        bucket: emptyBucketState(),
        reports: [],
        uniqueIps: 0,
        leasable: 0,
        changesSpent: 0,
        bucketDays: [],
      };
    }
    let excludeIps: ReadonlySet<string> = new Set<string>();
    let excludeKeys: ReadonlySet<string> = new Set<string>();
    if (options.egress.loadExclusions !== undefined) {
      try {
        const exclusions = await options.egress.loadExclusions();
        excludeIps = exclusions.excludeIps;
        excludeKeys = exclusions.excludeKeys;
      } catch (error) {
        log(
          `egress: snapshot exclusions unavailable (${(error as Error).message})`,
        );
      }
    }
    egressSelection = await selectRunnerEgress({
      email: options.email,
      password: options.password,
      ownIp: directIp,
      excludeIps,
      excludeKeys,
      log,
      ...(options.egress.vpnGate === undefined ? {} : { vpnGate: options.egress.vpnGate }),
      ...(options.egress.sweep === undefined ? {} : { sweep: options.egress.sweep }),
      onList: (list) => {
        vpnGateCycleStartLists.push(list);
      },
    });
  }
  const initialList = vpnGateCycleStartLists.at(-1) ?? null;
  if (initialList !== null) {
    const rankedUs = rankUsVpnGateNodes(initialList.nodes);
    if (initialList.outcome === "fresh" || initialList.lastGoodAt !== null) {
      vpnGateLastRefreshAt = initialList.lastGoodAt ?? Date.now();
      vpnGateOnlineUsNodes = rankedUs.length;
    }
    log(
      `vpngate: cycle-start list ${initialList.outcome} online-us=${rankedUs.length} ` +
        `last=${vpnGateLastRefreshAt ?? "never"}`,
    );
  }
  const proxy: ProxyConfig | undefined = egressSelection.proxy;
  const egressIdentity = egressSelection.identity;
  const tunnelEgressNode = (): string | null => {
    if (egressSelection.kind === "vpngate" || egressSelection.kind === "sweep") {
      return egressSelection.identity;
    }
    return "direct";
  };
  state.egressIdentity = egressIdentity;
  let egressLost: string | null = null;
  let egressLoginRejected = false;
  const vpnGateSupervisor = options.egress?.vpnGate?.supervisor;
  const vpnGateExitSource: VpnGateExitSource | null = (() => {
    let source: VpnGateExitSource | null = null;
    if (options.vpnGateExits !== undefined && options.vpnGateExits !== null) {
      source = options.vpnGateExits;
    } else {
      const egressVpnGate = options.proxy === undefined ? options.egress?.vpnGate : undefined;
      if (egressVpnGate === undefined || egressVpnGate === null) return null;
      if (typeof egressVpnGate.supervisor.acquireUsExit !== "function") return null;
      source = {
        provider: egressVpnGate.provider,
        supervisor: egressVpnGate.supervisor,
      };
    }
    const provider = source.provider;
    return {
      ...source,
      provider: {
        async fetchList(): Promise<VpnGateListResult> {
          const initial = vpnGateCycleStartLists.shift();
          if (initial !== undefined) return initial;
          return provider.fetchList();
        },
      },
    };
  })();
  const tunnelSupervisor = vpnGateExitSource?.supervisor ?? vpnGateSupervisor;
  const readTunnelSupervisorStatus = () => {
    const status = tunnelSupervisor?.status;
    return typeof status === "function" ? status.call(tunnelSupervisor) : null;
  };
  if (
    egressSelection.kind === "vpngate" &&
    egressSelection.tunnel !== undefined &&
    egressIdentity !== null &&
    vpnGateSupervisor !== undefined &&
    vpnGateSupervisor.addTunnelDownListener !== undefined
  ) {
    const identity = egressIdentity;
    state.detachEgressListener = vpnGateSupervisor.addTunnelDownListener((health, detail) => {
      if (health.role !== "egress" || health.identity !== identity) return;
      if (egressLost !== null) return;
      egressLost = detail === "" ? "the egress tunnel dropped" : detail;
      log(
        `egress: selected tunnel ${identity} lost (${detail}); ending cycle without switching egress`,
      );
      signalWake();
    });
  }

  let reactionChain: Promise<void> = Promise.resolve();
  let pendingRefill = false;
  /** Builders mid-`build()`: reactions settle silently, Roots probe-only. */
  const buildingBuilders = new Set<TreeBuilder>();
  /** `ip:port` keys whose unregister the exit-dead reaction owns. */
  const reactorUnregisterKeys = new Set<string>();
  /** Root exit ids a mid-build probe settle found shadowed, per builder. */
  const shadowedRootExitIds = new Map<TreeBuilder, Set<string>>();
  /** The probe instant each exit was last settled at, per builder. */
  const settledProbeMarkers = new Map<TreeBuilder, Map<string, number>>();
  let treeEventReactor: ((builder: TreeBuilder, event: TreeEvent) => void) | null = null;

  const enqueueReaction = (task: () => Promise<void>): void => {
    signalWake();
    reactionChain = reactionChain.then(task, task).then(
      () => undefined,
      (error: unknown) => {
        log(`event reaction failed (${(error as Error).message})`);
      },
    );
  };
  const flushReactions = async (): Promise<void> => {
    await reactionChain;
  };

  let bucket: BucketState;
  try {
    const read = options.bucketReader ?? readBucket;
    bucket = await read({
      email: options.email,
      password: options.password,
      ...(options.relayHost === undefined ? {} : { relayHost: options.relayHost }),
      ...(proxy === undefined ? {} : { proxy }),
    });
  } catch (error) {
    if (egressLost !== null) {
      log(`egress: tunnel lost during bucket read (${egressLost})`);
      return {
        recycle: true,
        reason: "egress-tunnel-lost",
        bucket: emptyBucketState(),
        reports: [],
        uniqueIps: 0,
        leasable: 0,
        changesSpent: 0,
        bucketDays: [],
      };
    }
    // Never spend against a bucket we could not read. A bad credential is
    // terminal — a new runner would be refused the same way — so it must not
    // recycle; anything else may be this address or this path, so try a new VM.
    const message = error instanceof Error ? error.message : String(error);
    const hostingBanned =
      error instanceof TuxlerSessionError && error.reason === "hosting-banned";
    const terminal =
      hostingBanned ||
      (error instanceof TuxlerSessionError &&
        (error.reason === "credential-missing" || error.reason === "login-rejected"));
    log(`bucket read failed: ${message}`);
    return {
      recycle: !terminal,
      reason: hostingBanned
        ? "hosting-banned"
        : terminal
          ? "login-rejected"
          : "bucket-unreadable",
      bucket: emptyBucketState(),
      reports: [],
      uniqueIps: 0,
      leasable: 0,
      changesSpent: 0,
      bucketDays: [],
    };
  }

  log(
    `egress ip ${bucket.clientIp ?? "?"} · tier ${bucket.tier} · used ${bucket.changesUsed ?? "?"}/${bucket.changesLimit ?? "?"} · reset ${bucket.resetAt ?? "?"}`,
  );

  if (egressLost !== null) {
    log(`egress: tunnel lost before the build (${egressLost})`);
    return {
      recycle: true,
      reason: "egress-tunnel-lost",
      bucket,
      reports: [],
      uniqueIps: 0,
      leasable: 0,
      changesSpent: 0,
      bucketDays: [],
    };
  }

  if (isSpent(bucket, options.allowPartiallySpentBucket ?? false)) {
    // This address already produced its IPs today. Another forest here would inherit
    // a spent bucket, so the only useful move is a new runner.
    log("this egress IP has already spent its changes — recycling");
    return {
      recycle: true,
      reason: "egress-ip-reused",
      bucket,
      reports: [],
      uniqueIps: 0,
      leasable: 0,
      changesSpent: 0,
      bucketDays: [],
    };
  }

  const slotName = options.slot ?? "local";
  if (options.registry !== undefined) {
    try {
      const dropped = await options.registry.prune(options.registryTtlMs ?? 180_000);
      if (dropped.length > 0) log(`registry: pruned ${dropped.length} stale exit(s)`);
    } catch (error) {
      // Shared state is best-effort: a registry outage must not stop the pool.
      log(`registry: prune failed (${(error as Error).message})`);
    }
  }

  const builders: TreeBuilder[] = [];
  const reports: TreeReport[] = [];
  let budgetHit = false;
  let hostingBanned = false;
  const heldP2pExits = new Map<string, HeldP2pExit>();
  const heldVpnGateExits = new Map<string, HeldVpnGateExit>();
  /** When the last VPN Gate refresh pass started, for the hold cadence. */
  let vpnGateRefreshAttemptAt = Date.now();
  /** Node identities cooled after death so a refill moves to the next node. */
  const vpnGateCooledUntil = new Map<string, number>();
  const vpnGateCooledIdentities = (): Set<string> => {
    const now = Date.now();
    const cooled = new Set<string>();
    for (const [identity, until] of vpnGateCooledUntil) {
      if (until <= now) vpnGateCooledUntil.delete(identity);
      else cooled.add(identity);
    }
    return cooled;
  };
  const exitFill = {
    abort: null as AbortController | null,
    task: null as Promise<void> | null,
    stopped: false,
    wanted: false,
    /**
     * Rotation cursor for the free-feed candidate window across passes. The
     * initial offset is deterministic from the Slot and persistent run id so
     * successive Runner processes start at different feed windows.
     */
    feedWindow: {
      offset: initialExitFillFeedWindowOffset(slotName, options.runId),
    } as ExitFillFeedWindowState,
  };
  const resolveExitFillEndpoint = () =>
    parseProbeEndpoint(
      options.exitFillEchoUrl ?? process.env.EXIT_PROBE_URL ?? EXIT_FILL_DEFAULT_ECHO_URL,
    );
  /** Shared registry unregister with a named best-effort failure log. */
  const unregisterExit = async (
    request: UnregisterRequest,
    label: string = request.identity ?? `${request.ip}:${request.port}`,
  ): Promise<boolean> => {
    if (options.registry === undefined) return false;
    try {
      return await options.registry.unregister(request);
    } catch (error) {
      log(`registry: unregister ${label} failed (${(error as Error).message})`);
      return false;
    }
  };
  /**
   * Exits the registry has already kept. A heartbeat re-settles every held exit,
   * and only the first keep may reset the Bucket's empty streak — otherwise the
   * heartbeat would quietly erase strikes earned after the last purchase.
   */
  const confirmedProductive = new Map<TreeBuilder, Set<string>>();

  // One ledger for every root this runner builds: roots are separate builders, so
  // without a shared one they can each hand out the same live address.
  const ledger = new IpLedger();

  // The home bucket pays for roots only. Every root exit meters its own children
  // on its own address (docs/measurements.md §2), which is what makes
  // `roots × branch` leasable exits cost `roots` home changes, not `roots × branch`.
  // A null limit is the relay's "unmetered"; anything else caps the home spend.
  const remaining =
    bucket.changesLimit !== null && bucket.changesLimit >= 0
      ? Math.max(0, bucket.changesLimit - (bucket.changesUsed ?? 0))
      : null;
  const changes = new ChangeLedger(remaining, {
    bucket: bucket.clientIp,
    resetAt: bucket.resetAt,
  });
  log(`bucket allowance: ${remaining === null ? "unmetered" : `${remaining} change(s)`}`);
  const emitBucketDays = (): void => {
    for (const counter of changes.counters()) {
      log(`bucket-day: ${JSON.stringify(counter)}`);
    }
  };

  // One supply tracker for the whole slot: every builder and every refill shares
  // it, so two Children under one Root share one streak and one quiet clock.
  const supply = new SupplyTracker({
    ...(options.saturationStrikes === undefined
      ? {}
      : { strikes: options.saturationStrikes }),
    ...(options.saturationCooldownMs === undefined
      ? {}
      : { cooldownMs: options.saturationCooldownMs }),
  });
  // The home Bucket is the only Bucket whose relay reset this Slot can read, so
  // its exhaustion clears then; a Root Bucket keeps the tracker's infinite default.
  const homeResetAt = Date.parse(bucket.resetAt ?? "");
  if (Number.isFinite(homeResetAt)) supply.noteResetAt(HOME_SUPPLY_KEY, homeResetAt);

  let stopRequested = false;
  let draining = false;
  let holding = false;
  let holdUntil: number | null = null;
  let gateway: SocksServer | null = null;
  let publisher: Publisher | null = null;
  // Why no Gateway address is published, for the reports that carry none. A
  // blank lease secret outranks it in `publish`; a tunnel that never opened is
  // not yet published, one that opened and died (or could not start) failed.
  let gatewayNullReason: GatewayNullReason = "tunnel-not-published";
  let tunnelPublished = false;

  /** P2P and VPN Gate Exits this Slot holds that still count as leasable supply. */
  const heldLiveExitFillExits = (): ExitRecord[] => [
    ...[...heldP2pExits.values()]
      .filter((held) => held.record.live === true)
      .map((held) => held.record),
    ...[...heldVpnGateExits.values()]
      .filter((held) => held.record.live === true)
      .map((held) => held.record),
  ];

  const totals = () => {
    const snapshots = builders.map((builder) => builder.snapshot());
    const exitFillHeld = heldLiveExitFillExits();
    return {
      leasable:
        snapshots.reduce((total, snap) => total + snap.leasable, 0) + exitFillHeld.length,
      uniqueIps: new Set([
        ...snapshots.flatMap((snap) => snap.exits.map((exit) => exit.ip)),
        ...exitFillHeld.map((exit) => exit.ip),
      ]).size,
      changesSpent: snapshots.reduce((total, snap) => total + snap.changesSpent, 0),
    };
  };

  /** Final report totals frozen before P2P Exits are unregistered at teardown. */
  let reportTotalsOverride: ReturnType<typeof totals> | null = null;

  /**
   * The Buckets the slot can still reach for a new purchase: home, plus the Bucket
   * of every live Root that still has allowance. A Bucket whose Root was dropped
   * is unreachable and must not hide a saturated home Bucket in the report.
   */
  const reachableSupplyKeys = (): string[] => {
    const keys = new Set<string>([HOME_SUPPLY_KEY]);
    for (const builder of builders) {
      for (const exit of builder.snapshot().exits) {
        if (exit.depth !== 0) continue;
        const own = builder.ownSupplyKey(exit.id);
        if (own === null) continue;
        const left = changes.remainingFor(own);
        if (left !== null && left <= 0) continue;
        keys.add(own);
      }
    }
    return [...keys];
  };

  const publish = async (): Promise<void> => {
    if (options.report === undefined) return;
    // A long stretch of runner work (a refill buying trees back-to-back, each
    // purchase settling and publishing) can starve the heartbeat block that
    // held the only refreshTunnel() call: the route then aged past its
    // deadline while still perfectly refreshable, and the post-purchase
    // publish reported gateway:null, which the Pool treats as slot-gone and
    // drops every Lease at once. Refresh a stale route here, before the
    // snapshot reads gateway(), so no publish site can report that false
    // null. A genuinely failed refresh still reports null exactly as before.
    const livePublisher = publisher;
    if (livePublisher !== null) {
      try {
        await livePublisher.refreshIfStale();
      } catch (error) {
        log(`tunnel: refresh before publish failed (${(error as Error).message})`);
      }
    }
    const now = Date.now();
    const health = supply.summary(now, reachableSupplyKeys());
    // The named reason follows the home Bucket, which pays for every new Root:
    // a saturated home Bucket is cooling down even while a live Root Bucket can
    // still buy Children, so the aggregated `supply` alone would hide why no
    // new Root is spawning.
    const homeState = supply.state(HOME_SUPPLY_KEY, now);
    const supplyReason =
      homeState === "exhausted" || health.state === "exhausted"
        ? "exhausted"
        : homeState === "saturated"
          ? "cooling-down"
          : health.state === "saturated"
            ? "saturated"
            : "filling";
    const homeCooldownEnd = supply.cooldownEnd(HOME_SUPPLY_KEY, now);
    const publishedGateway = publisher?.gateway() ?? null;
    const leaseSecretBlank = (options.leaseSecret ?? "").trim() === "";
    const currentTotals = reportTotalsOverride ?? totals();
    const poolDemand = currentPoolDemand();
    const proxyOutcome = stopRequested
      ? "stop-requested"
      : draining
        ? "drained"
        : currentTotals.leasable > 0
          ? "success"
          : undefined;
    try {
      options.report({
        slot: slotName,
        bucket: bucket.clientIp,
        country: options.country ?? "US",
        phase: stopRequested ? "stopped" : draining ? "draining" : holding ? "holding" : "building",
        ...currentTotals,
        bucketDays: changes.counters(),
        ...(egressIdentity === null ? {} : { proxyKey: egressIdentity }),
        egressProxyKey: egressIdentity,
        ...(proxyOutcome === undefined ? {} : { proxyOutcome }),
        // The live remainder across home and every exit bucket, not the home
        // bucket's opening allowance: the cockpit shows this next to
        // `changesSpent`, so the two must add up.
        allowance: changes.remaining,
        // Whether supply is still filling, stopped by the measured empty streak,
        // or refused by the relay, plus the cost of the empty purchases.
        supply: health.state,
        supplyReason,
        cooldownEndsAt: homeCooldownEnd > 0 ? homeCooldownEnd : null,
        cooldownsUsed: supply.cooldownsUsed(HOME_SUPPLY_KEY),
        emptyPurchases: health.meteredEmpty,
        emptyChanges: health.emptyChanges,
        lastProductiveAt: health.lastProductiveAt,
        runId: options.runId ?? null,
        // The endpoint the Slot's publisher reports; null until the tunnel is
        // open and, in Gateway relay mode, its route is registered.
        gateway: publishedGateway,
        gatewayReason:
          publishedGateway !== null
            ? null
            : leaseSecretBlank
              ? "lease-credential-missing"
              : gatewayNullReason,
        // The same deadline the hold loop uses; a Lease must not outlive it.
        holdUntil,
        // VPN Gate inventory and tunnel health for the cockpit and scale-up.
        tunnelHealth: (() => {
          const supervisorStatus = readTunnelSupervisorStatus();
          const tunnelCap =
            supervisorStatus?.cap ?? options.vpnTunnelCap ?? DEFAULT_VPN_TUNNEL_CAP;
          return {
            egressNode: tunnelEgressNode(),
            activeUsExitTunnels: supervisorStatus?.usExits ?? heldVpnGateExits.size,
            lastRefreshAt: vpnGateLastRefreshAt,
            onlineUsNodes: vpnGateOnlineUsNodes,
            cap: tunnelCap,
            usExitCapacity:
              supervisorStatus?.usExitCapacity ?? Math.max(1, tunnelCap - 1),
            status:
              supervisorStatus === null
                ? null
                : {
                    active: supervisorStatus.active,
                    usExits: supervisorStatus.usExits,
                    stopped: supervisorStatus.stopped,
                    egress:
                      supervisorStatus.egress === null
                        ? null
                        : {
                            identity: supervisorStatus.egress.identity,
                            state: supervisorStatus.egress.state,
                            detail: supervisorStatus.egress.detail,
                          },
                    cleanup: supervisorStatus.cleanup,
                  },
            skip: supervisorStatus?.skip ?? null,
            lastFailure: supervisorStatus?.lastFailure ?? null,
          };
        })(),
        demand: poolDemand.demand,
        poolLeasable: poolDemand.leasable,
        demandExceedsLeasable: poolDemand.demandExceedsLeasable,
      });
    } catch (error) {
      log(`report failed (${(error as Error).message})`);
    }
  };

  /** Every held Exit in the Slot, dialled the way its own session was opened. */
  const heldDials = (): Map<string, TunnelDialer> => {
    const dials = new Map<string, TunnelDialer>();
    for (const builder of builders) {
      for (const [key, dial] of builder.gatewayDials()) dials.set(key, dial);
    }
    for (const held of heldP2pExits.values()) {
      const proxy = held.proxy;
      // A P2P Exit is its own upstream proxy: no Tuxler xor framing, just a
      // fresh CONNECT with the server-side credentials the Slot validated.
      dials.set(held.identity, (target) => connectViaProxy(proxy, target));
    }
    for (const held of heldVpnGateExits.values()) {
      const proxy = held.tunnel.proxy;
      // A VPN Gate Exit dials through its node-local loopback SOCKS endpoint,
      // keyed by the credential-free vpngate:<HostName> identity.
      dials.set(held.identity, (target) => connectViaProxy(proxy, target));
    }
    return dials;
  };

  /** Every Tuxler Exit IP currently held by this Slot, for duplicate refusal. */
  const heldTuxlerIps = (): Set<string> => {
    const ips = new Set<string>();
    for (const builder of builders) {
      for (const exit of builder.snapshot().exits) ips.add(exit.ip);
    }
    return ips;
  };

  /** P2P and VPN Gate Exit IPs held in this Slot, for duplicate refusal. */
  const heldExitFillIps = (): Set<string> => {
    const ips = new Set<string>();
    for (const held of heldP2pExits.values()) ips.add(held.record.ip);
    for (const held of heldVpnGateExits.values()) ips.add(held.record.ip);
    return ips;
  };

  /**
   * Start the Slot's one Gateway once it holds an Exit. A blank secret leaves the
   * lease key unset, so the Slot serves no address rather than an open door.
   */
  const startSlotGateway = async (): Promise<void> => {
    const secret = (options.leaseSecret ?? "").trim();
    if (gateway !== null) return;
    if (secret === "") {
      log("gateway: TUXPOOL_LEASE_SECRET is blank; serving nothing");
      return;
    }
    try {
      gateway = await startGateway({
        secret,
        slot: slotName,
        dials: heldDials,
        log,
        ...(options.gatewaySweepMs === undefined
          ? {}
          : { sweepIntervalMs: options.gatewaySweepMs }),
        ...(options.gatewayLeaseSocketCap === undefined
          ? {}
          : { maxSocketsPerLease: options.gatewayLeaseSocketCap }),
      });
      log(`gateway: listening on ${gateway.host}:${gateway.port}`);
    } catch (error) {
      log(`gateway: failed to start (${(error as Error).message})`);
    }
  };

  const stopSlotGateway = async (): Promise<void> => {
    const running = gateway;
    gateway = null;
    if (running === null) return;
    try {
      await running.close();
      log("gateway: stopped");
    } catch (error) {
      log(`gateway: stop failed (${(error as Error).message})`);
    }
  };

  /**
   * Publish the local Gateway through the relay. Missing config is no supply,
   * not an error: the Slot keeps holding and reports no address. The publisher
   * reconnects on its own, re-registers every open and refreshes the route on
   * each heartbeat; an exit clears the address at once, so the Pool can drop
   * the Leases it can no longer route.
   */
  const startSlotTunnel = async (): Promise<void> => {
    const running = gateway;
    const config = options.tunnel;
    if (running === null || publisher !== null || config === undefined) return;
    if (config.host.trim() === "" || config.user.trim() === "") return;
    try {
      publisher = await startPublisher({
        tunnel: config,
        gatewayPort: running.port,
        slot: slotName,
        ...(options.relay === undefined ? {} : options.relay),
        onChange: (address) => {
          // A change after teardown is stale: the final report must stay clear.
          if (publisher === null) return;
          log(
            address === null
              ? "tunnel: publishing no gateway"
              : `tunnel: published ${address.host}:${address.port}`,
          );
          if (address !== null) {
            tunnelPublished = true;
            gatewayNullReason = "tunnel-not-published";
          } else {
            gatewayNullReason = tunnelPublished ? "tunnel-failed" : "tunnel-not-published";
          }
          // publish() is async (it may refresh a stale route first); the
          // publisher calls this synchronously from notify(), so it cannot
          // be awaited here. publish() never rejects from the refresh or
          // the report itself, and refreshIfStale just joins the refresh
          // pass that triggered this change when one is in flight.
          void publish();
        },
        log,
      });
      const address = publisher.gateway();
      if (address !== null) {
        tunnelPublished = true;
        log(`tunnel: published ${address.host}:${address.port}`);
      }
    } catch (error) {
      gatewayNullReason = "tunnel-failed";
      log(`tunnel: unavailable (${(error as Error).message})`);
    }
  };

  const stopSlotTunnel = async (): Promise<void> => {
    const running = publisher;
    publisher = null;
    if (running === null) return;
    try {
      await running.stop();
      log("tunnel: stopped");
    } catch (error) {
      log(`tunnel: stop failed (${(error as Error).message})`);
    }
  };

  /** Refresh whatever publisher is live at this heartbeat, if any. */
  const refreshTunnel = async (): Promise<void> => {
    const running = publisher;
    if (running !== null) await running.refresh();
  };

  /** Replace one held exit with a fresh one; used by the cockpit's `rotate`. */
  const rotate = async (ip: string | null): Promise<string> => {
    for (const builder of builders) {
      const exits = builder.snapshot().exits;
      // With no ip, rotate a leaf: a bare rotate must not select the root, whose
      // children make it non-rotatable.
      const target =
        ip === null
          ? (exits.find((exit) => exit.children === 0) ?? exits[0])
          : exits.find((exit) => exit.ip === ip);
      if (target === undefined) continue;
      // Replacing a parent would either strand its children or silently drop the
      // whole subtree behind a live root, so a productive root is refused by name.
      if (target.children > 0) {
        return `cannot rotate an exit that carries ${target.children} child(ren); rotate a child or drain`;
      }
      // Rotating buys a change from the bucket that pays for this exit: its
      // parent's, or home when it is a root. Its siblings' bucket, not home.
      const allowance = builder.changeAllowance(target.id);
      if (allowance !== null && allowance <= 0) {
        return "no change allowance left on this bucket";
      }
      const replacement = await builder.replace(target.id);
      if (replacement === null) return `could not replace ${target.ip}`;
      // The pool must forget the old exit now, not in three minutes: a stale
      // record would show a dead address and could shadow another runner.
      if (options.registry !== undefined && replacement.ip !== target.ip) {
        await unregisterExit({ ip: target.ip, port: target.port, slot: slotName });
      }
      // And the replacement must be visible now, not at the next heartbeat, or
      // the cockpit shows an empty slot for half a minute after every rotate.
      const fresh = builder.snapshot().exits.find((exit) => exit.id === replacement.id);
      if (fresh !== undefined) await settleOne(builder, fresh);
      return `replaced ${target.ip}`;
    }
    return ip === null ? "no leasable exit to rotate" : `no held exit ${ip}`;
  };

  /**
   * Apply every command that arrived since the last boundary. Acks settle only
   * here, after the change is real, so "acked" in the cockpit means it happened.
   */
  const applyCommands = async (): Promise<void> => {
    if (options.inbox === undefined) return;
    for (const pending of options.inbox.take()) {
      const { action } = pending.command;
      try {
        if (action === "stop") {
          stopRequested = true;
          pending.settle("stopped");
        } else if (action === "drain") {
          draining = true;
          // Graceful drain stops new tunnel and exit acquisition immediately;
          // held exits, their Leases and the hold continue to completion.
          await stopExitFill();
          pending.settle("draining");
        } else if (action === "rotate") {
          pending.settle(await rotate(pending.command.arg));
        } else {
          pending.settle("unsupported on a connected runner");
        }
      } catch (error) {
        pending.settle(`failed: ${(error as Error).message}`);
      }
    }
  };

  /**
   * One depth-1 tree: a root exit and its `branch` children. Every builder in a
   * slot shares the duplicate-IP ledger and the change ledger, so a refilled tree
   * cannot re-hand an address or spend a bucket another tree already spent.
   */
  const createBuilder = (treeBranch = branch): TreeBuilder => {
    let builderRef!: TreeBuilder;
    const builder = new TreeBuilder({
      email: options.email,
      password: options.password,
      ...(options.relayHost === undefined ? {} : { relayHost: options.relayHost }),
      depth: 1,
      branch: treeBranch,
      country: options.country ?? "US",
      pacingMs: options.pacingMs ?? 5_000,
      concurrency: 3,
      ledger,
      changes,
      supply,
      // With a shared registry the builder only reports acquisition; the settle
      // below confirms a kept exit as productive. A shadowed one must not reset
      // the streak it just earned.
      supplyConfirmedBySettlement: options.registry !== undefined,
      // Demand-driven growth decides replacement in the demand-gated refill pass,
      // not inside a probe sweep.
      ...(demandDrivenGrowth ? { autoReplaceRetired: false } : {}),
      ...(options.resolveEndpoint === undefined
        ? {}
        : { resolveEndpoint: options.resolveEndpoint }),
      ...(proxy === undefined ? {} : { proxy }),
      ...(options.probe === undefined ? {} : { probe: options.probe }),
      onEvent: (event) => {
        if (event.kind === "ready" || event.kind === "dead" || event.kind === "refused") {
          log(`${event.kind} [${event.node}] ${event.detail}`);
        }
        treeEventReactor?.(builderRef, event);
      },
    });
    builderRef = builder;
    return builder;
  };

  /**
   * Whether this exit was already settled at its current probe instant. The
   * ready-event reaction and the loop's settle passes use this to settle each
   * probe state exactly once: a second register of a shadowed exit would
   * charge the paying Bucket a second strike for one purchase. The heartbeat
   * passes `force` to re-settle regardless, refreshing the record.
   */
  const alreadySettledAtProbe = (
    builder: TreeBuilder,
    exit: TreeReport["exits"][number],
  ): boolean =>
    settledProbeMarkers.get(builder)?.get(exit.id) === (exit.lastProbeAt ?? -1);

  const noteSettledAtProbe = (
    builder: TreeBuilder,
    exit: TreeReport["exits"][number],
  ): void => {
    let byExit = settledProbeMarkers.get(builder);
    if (byExit === undefined) {
      byExit = new Map<string, number>();
      settledProbeMarkers.set(builder, byExit);
    }
    byExit.set(exit.id, exit.lastProbeAt ?? -1);
  };

  /**
   * Drop an exit the registry shadowed: charge the paying Bucket, drop the
   * node (or its whole subtree for a parent), and unregister every address
   * that left. Shared by the settle that discovers the shadow and by the
   * tree-end settle of a Root a mid-build probe already found shadowed, so
   * the register attempt — and the strike — happen exactly once either way.
   * Returns how many exits left the pool.
   */
  const dropShadowedExit = async (
    builder: TreeBuilder,
    exit: TreeReport["exits"][number],
  ): Promise<number> => {
    log(`registry: duplicate ${exit.ip}:${exit.port} shadowed — dropping it`);
    shadowedRootExitIds.get(builder)?.delete(exit.id);
    // A metered Change bought an address another live Slot already holds: an
    // empty purchase on the Bucket that paid for it, charged before the exit
    // leaves so a repeated shadow eventually stops the spend.
    const payer = builder.payingSupplyKey(exit.id);
    if (payer !== null) supply.noteMeteredEmpty(payer, Date.now());
    if (options.registry === undefined) return 0;
    if (exit.children > 0) {
      // A productive root: its children are reachable only through it, so the
      // whole subtree leaves the pool and every held address is unregistered.
      const removed = builder.dropSubtree(exit.id);
      for (const droppedExit of removed) {
        await unregisterExit({ ip: droppedExit.ip, port: droppedExit.port, slot: slotName });
      }
      return removed.length;
    }
    builder.dropNode(exit.id);
    await unregisterExit({ ip: exit.ip, port: exit.port, slot: slotName });
    return 1;
  };

  /**
   * Settle one exit against the shared registry. A duplicate this runner loses is
   * dropped here, not merely hidden, and a re-settle each heartbeat evicts a
   * duplicate another runner claims later.
   *
   * Returns how many exits this dropped as shadowed: `0` when it was kept (or the
   * registry is absent), the subtree size for a shadowed parent, `1` for a shadowed
   * leaf. A caller that sees a drop runs a refill pass, so a build whose only Root
   * was shadowed is replaced instead of ending build-failed.
   */
  const settleOne = async (
    builder: TreeBuilder,
    exit: TreeReport["exits"][number],
    settleOptions: { force?: boolean; deferShadowDrop?: boolean } = {},
  ): Promise<number> => {
    if (options.registry === undefined) return 0;
    const force = settleOptions.force ?? false;
    const deferShadowDrop = settleOptions.deferShadowDrop ?? false;
    if (!force && alreadySettledAtProbe(builder, exit)) return 0;
    // Marked synchronously, before the register await: a reaction and a loop
    // settle racing the same exit cannot both register it. A deferred shadow
    // is the exception: the tree-end settle must re-attempt the register so
    // the drop (and its strike) happens exactly once, there.
    if (!deferShadowDrop) noteSettledAtProbe(builder, exit);
    try {
      const result = await options.registry.register({
        ip: exit.ip,
        relayHost: exit.relayHost,
        port: exit.port,
        depth: exit.depth,
        via: exit.via,
        country: exit.country,
        city: exit.city,
        slot: slotName,
        source: "tuxler",
        bucket: bucket.clientIp,
        live: exit.probeOk,
        requestedCountry: options.country ?? "US",
        relayCountryIso: exit.countryIso,
        registryCountry: exit.registryCountry,
        probedCountry: exit.probedCountry,
        probedIp: exit.probedIp,
        probeOk: exit.probeOk,
        lastProbeAt: exit.lastProbeAt,
        probeExpiresAt:
          exit.lastProbeAt === null ? null : exit.lastProbeAt + probeInterval * 2,
        probeFailure: exit.probeFailure,
        firstSeen: Date.now(),
        lastSeen: Date.now(),
      });
      const payer = builder.payingSupplyKey(exit.id);
      if (result.status === "shadowed") {
        if (deferShadowDrop) {
          // Mid-build Root probe only: the Children are still being bought
          // through this Root's session, so nothing is dropped or charged
          // here. The Root is marked so no Child settles behind it, and the
          // tree-end settle drops the subtree and charges the strike —
          // without registering it a second time.
          let shadowed = shadowedRootExitIds.get(builder);
          if (shadowed === undefined) {
            shadowed = new Set<string>();
            shadowedRootExitIds.set(builder, shadowed);
          }
          shadowed.add(exit.id);
          return 0;
        }
        return dropShadowedExit(builder, exit);
      }
      // The registry is the authority on a productive purchase: only a kept exit
      // resets the Bucket's streak, and only the first time it is kept.
      if (result.status === "kept") noteSettledAtProbe(builder, exit);
      if (result.status === "kept" && payer !== null) {
        let confirmed = confirmedProductive.get(builder);
        if (confirmed === undefined) {
          confirmed = new Set<string>();
          confirmedProductive.set(builder, confirmed);
        }
        if (!confirmed.has(exit.id)) {
          confirmed.add(exit.id);
          supply.noteProductive(payer, Date.now());
        }
      }
    } catch (error) {
      log(`registry: register ${exit.ip} failed (${(error as Error).message})`);
    }
    return 0;
  };

  /**
   * Settle one builder's exits against the registry. Kept separate because a
   * refilled tree must be visible the moment it is bought, exactly like the build.
   * Returns how many exits the settle dropped as shadowed.
   */
  const settleBuilder = async (
    builder: TreeBuilder,
    force = false,
  ): Promise<number> => {
    if (options.registry === undefined) return 0;
    // One snapshot per exit, and an id that a shadowed parent dropped is simply
    // absent from the next read, so its children are never put back.
    let dropped = 0;
    const seen = new Set<string>();
    for (;;) {
      const next = builder.snapshot().exits.find((exit) => !seen.has(exit.id));
      if (next === undefined) break;
      seen.add(next.id);
      // A Root the mid-build probe found shadowed was already registered
      // once; drop it now without registering it again.
      if (shadowedRootExitIds.get(builder)?.has(next.id) === true) {
        dropped += await dropShadowedExit(builder, next);
        continue;
      }
      dropped += await settleOne(builder, next, { force });
    }
    return dropped;
  };

  const p2pProbeExpiryWindow = (): number =>
    probeInterval > 0 ? probeInterval * 2 : 60_000;

  /** Refresh one held P2P Exit's registry record from its current liveness state. */
  const p2pRecordForRegistry = (held: HeldP2pExit, now: number): ExitRecord => {
    const lastProbeAt = held.record.lastProbeAt ?? now;
    const record: ExitRecord = {
      ...held.record,
      // A held P2P Exit stays live and leasable until a second consecutive
      // definitive probe failure retires it; one failure is tolerated.
      probeOk: true,
      probeFailure: null,
      lastProbeAt,
      // A held P2P Exit is heartbeat-fresh while it is held; the two-failure
      // rule decides death, not the probe expiry window.
      probeExpiresAt: now + p2pProbeExpiryWindow(),
      live: true,
      lastSeen: now,
    };
    held.record = record;
    return record;
  };

  const settleP2pExits = async (force = false): Promise<void> => {
    if (options.registry === undefined) return;
    const now = Date.now();
    for (const held of heldP2pExits.values()) {
      if (!force && held.settledProbeAt === held.record.lastProbeAt) continue;
      const record = p2pRecordForRegistry(held, now);
      try {
        const result = await options.registry.register(record);
        if (result.status === "shadowed") {
          log(`registry: P2P ${held.identity} shadowed — keeping it held locally`);
        }
        held.settledProbeAt = held.record.lastProbeAt ?? null;
      } catch (error) {
        log(`registry: register ${held.identity} failed (${(error as Error).message})`);
      }
    }
  };

  /** Refresh one held VPN Gate Exit's registry record while the Slot holds it. */
  const vpnGateRecordForRegistry = (held: HeldVpnGateExit, now: number): ExitRecord => {
    const record: ExitRecord = {
      ...held.record,
      probeOk: true,
      probeFailure: null,
      lastProbeAt: now,
      probeExpiresAt: now + p2pProbeExpiryWindow(),
      live: true,
      lastSeen: now,
    };
    held.record = record;
    held.settledProbeAt = now;
    return record;
  };

  const settleVpnGateExits = async (force = false): Promise<void> => {
    if (options.registry === undefined) return;
    const now = Date.now();
    for (const held of heldVpnGateExits.values()) {
      if (!force && held.settledProbeAt !== null) continue;
      const record = vpnGateRecordForRegistry(held, now);
      try {
        const result = await options.registry.register(record);
        if (result.status === "shadowed") {
          log(`registry: VPN Gate ${held.identity} shadowed — keeping it held locally`);
        }
      } catch (error) {
        log(`registry: register ${held.identity} failed (${(error as Error).message})`);
      }
    }
  };

  const settle = async (force = false): Promise<number> => {
    let dropped = 0;
    for (const builder of builders) dropped += await settleBuilder(builder, force);
    await settleP2pExits(force);
    if (force) await settleVpnGateExits(true);
    return dropped;
  };

  /**
   * The same-turn reaction to a tree event. A ready exit settles (and, outside
   * the build, publishes) now instead of at the next heartbeat; a definitive
   * death unregisters now and requests a refill pass on the loop thread.
   *
   * Mid-build the reaction is deliberately narrower: a Root is probe-settled
   * the turn it becomes ready, but a shadowed verdict drops nothing until
   * the tree completes (dropping then would stop the session the remaining
   * Children dial through), and no Child settles behind a shadowed Root.
   * The per-Root publish at tree completion stays the build's report
   * contract; registration is what becomes immediate.
   */
  treeEventReactor = (builder, event) => {
    if (event.kind === "ready") {
      enqueueReaction(async () => {
        const exit = builder.snapshot().exits.find((candidate) => candidate.id === event.node);
        if (exit === undefined) return;
        const building = buildingBuilders.has(builder);
        if (building && exit.depth === 0) {
          await settleOne(builder, exit, { deferShadowDrop: true });
          return;
        }
        if (building && (shadowedRootExitIds.get(builder)?.size ?? 0) > 0) return;
        const dropped = await settleOne(builder, exit);
        if (dropped > 0) pendingRefill = true;
        if (!building) await publish();
      });
    } else if (event.kind === "dead") {
      // Captured synchronously: a retirement emits before it drops the node,
      // so the held exit is still in the snapshot in this same call stack.
      // Spawn failures were never held or registered, and capture nothing.
      const held = builder.snapshot().exits.find((candidate) => candidate.id === event.node);
      if (held !== undefined) reactorUnregisterKeys.add(`${held.ip}:${held.port}`);
      const building = buildingBuilders.has(builder);
      enqueueReaction(async () => {
        if (held !== undefined && options.registry !== undefined) {
          await unregisterExit({ ip: held.ip, port: held.port, slot: slotName });
          pendingRefill = true;
        }
        if (!building) await publish();
      });
    }
  };

  /** Trees with a live depth-0 exit: the productive shape a refill pass restores. */
  const liveRootCount = (): number =>
    builders.filter((builder) => builder.snapshot().exits.some((exit) => exit.depth === 0)).length;

  /** The home bucket pays for roots; `null` is unmetered, not spent. */
  const homeHasAllowance = (): boolean => {
    const remaining = changes.homeRemaining;
    return remaining === null || remaining > 0;
  };

  /**
   * Buy one new Root exit from the home bucket.
   *
   * With demand-driven growth the purchase is root-only: one exit per change,
   * and Children arrive one at a time through `growOneChild` while demand stays
   * unmet. With the flag off it keeps the previous proactive full-shape tree
   * (Root plus its configured Children). A build that yields no ready exit
   * returns null so the pass stops instead of buying against the same refusal;
   * the attempt's Changes still show in the totals.
   */
  const buyRootTree = async (): Promise<TreeBuilder | null> => {
    const builder = createBuilder(demandDrivenGrowth ? 0 : branch);
    builders.push(builder);
    buildingBuilders.add(builder);
    try {
      const report = await builder.build();
      buildingBuilders.delete(builder);
      reports.push(report);
      log(
        `refill: new root tree ${report.ready} ready, ${report.leasable} leasable, ` +
          `${report.changesSpent} changes`,
      );
      if (report.hostingBanned) {
        hostingBanned = true;
        return null;
      }
      if (report.loginRejected) {
        egressLoginRejected = true;
        return null;
      }
      if (egressLost !== null) return null;
      return report.ready === 0 ? null : builder;
    } catch (error) {
      buildingBuilders.delete(builder);
      log(`refill: root tree failed: ${(error as Error).message}`);
      builder.stop();
      builders.splice(builders.indexOf(builder), 1);
      return null;
    }
  };

  /**
   * Buy one more Child under the first live Root whose Bucket can pay, toward
   * `branch`. Returns true when a Child was bought.
   *
   * A Child is metered on its Root's own Bucket, so this never spends home. A Root
   * whose Bucket is saturated, exhausted or spent is skipped and the next Root is
   * still tried, so partial supply is used. A failed buy adds that builder to
   * `skip` so the pass does not retry the same refusal; the next pass may try again.
   * The caller shares one pass budget between this and a Root purchase.
   */
  const growOneChild = async (skip: Set<TreeBuilder>): Promise<boolean> => {
    for (const builder of builders) {
      if (skip.has(builder)) continue;
      if (stopRequested || draining || egressLost !== null || egressLoginRejected) return false;
      // A builder holds one depth-0 tree; a dead Root has no subtree to grow.
      const snapshot = builder.snapshot();
      const root = snapshot.exits.find((exit) => exit.depth === 0);
      // branch is the steady-state target; child TTL ~2min makes growth burn per-root buckets.
      // Live depth-1 exits are counted, not root.children: dropNode leaves a
      // shadowed Child in that list, which would block its own replacement.
      const liveChildren = snapshot.exits.filter((exit) => exit.depth === 1).length;
      if (root === undefined || liveChildren >= branch) {
        skip.add(builder);
        continue;
      }
      const own = builder.ownSupplyKey(root.id);
      if (own === null) {
        skip.add(builder);
        continue;
      }
      // Only a reported zero forbids the buy; `null` is unmetered or unknown.
      const left = changes.remainingFor(own);
      if (left !== null && left <= 0) {
        skip.add(builder);
        continue;
      }
      if (!supply.canSpend(own, Date.now())) {
        skip.add(builder);
        continue;
      }

      const child = await builder.addChild(root.id);
      if (builder.snapshot().hostingBanned) {
        hostingBanned = true;
        return false;
      }
      if (builder.snapshot().loginRejected) {
        egressLoginRejected = true;
        return false;
      }
      if (egressLost !== null) return false;
      if (child === null) {
        skip.add(builder);
        continue;
      }
      await settleBuilder(builder);
      await publish();
      await applyCommands();
      return true;
    }
    return false;
  };

  /**
   * Restore and grow the forest while Allowance and supply last.
   *
   * With demand-driven growth the pass runs only while demand exceeds leasable
   * plus leased exits and buys one exit at a time: a Child under a live Root
   * with capacity alternating with one root-only Root from the home Bucket.
   * With the flag off it keeps the previous proactive behaviour and a new Root
   * brings its full configured branch tree. `branch` remains the Child target,
   * never past `MAX_BRANCH`; a dead Root cannot be revived (every Child was
   * dialled through its tunnel), so its purchase is a new Root from home.
   *
   * One Child purchase and one new Root purchase alternate inside the pass,
   * Child first: a productive home Bucket opens new Root Buckets and a
   * productive Root Bucket fills its Children in the same pass, so per-Root
   * Allowance is spent alongside home rather than after it. Every purchase
   * settles, publishes and applies commands, bounded by the configured pass
   * budget. A pass with nothing to buy returns at once: the next attempt is the
   * next probe sweep or command, never a spin.
   */
  const refill = async (): Promise<void> => {
    // This pass is the refill decision the pending request asked for; events
    // during the pass itself may request a further one.
    pendingRefill = false;
    await applyCommands();
    if (!demandAllowsGrowth()) return;
    const skip = new Set<TreeBuilder>();
    let purchases = 0;
    while (
      purchases < passBudget &&
      !stopRequested &&
      !draining &&
      !hostingBanned &&
      egressLost === null &&
      !egressLoginRejected &&
      demandAllowsGrowth()
    ) {
      let bought = false;
      // A productive Root Bucket's Allowance is spent before home's, so a death is
      // restored even when home is saturated.
      if (await growOneChild(skip)) {
        purchases += 1;
        bought = true;
      }
      if (
        stopRequested ||
        draining ||
        purchases >= passBudget ||
        egressLost !== null ||
        egressLoginRejected ||
        !demandAllowsGrowth()
      ) {
        break;
      }

      if (
        liveRootCount() < MAX_ROOTS &&
        homeHasAllowance() &&
        supply.canSpend(HOME_SUPPLY_KEY, Date.now())
      ) {
        const builder = await buyRootTree();
        if (builder !== null) {
          purchases += 1;
          bought = true;
          await settleBuilder(builder);
          await publish();
          await applyCommands();
        }
      }
      // Neither Bucket could buy: the pass is over, not a spin.
      if (!bought) break;
    }
  };

  /**
   * Register one qualifying P2P Exit on the Slot Gateway and Pool registry.
   * The dialer enters `heldP2pExits` before the publish so a Lease issued in
   * the same turn already finds the namespaced identity and upstream proxy.
   */
  const registerP2pExit = async (qualified: ExitFillQualified): Promise<boolean> => {
    if (exitFill.stopped) return false;
    const now = Date.now();
    // A zero probe interval is a test cadence; keep the fresh probe evidence
    // long enough to be live while the Slot holds.
    const expiryWindow = probeInterval > 0 ? probeInterval * 2 : 60_000;
    const record = buildExitFillRecord({
      qualified,
      slot: slotName,
      bucket: bucket.clientIp,
      probeExpiresAt: now + expiryWindow,
      now,
    });
    const identity = exitIdentity(record);
    if (heldP2pExits.has(identity)) return false;
    for (const held of heldP2pExits.values()) {
      if (held.record.ip === record.ip || formatProxyKey(held.proxy) === formatProxyKey(qualified.candidate.proxy)) {
        return false;
      }
    }
    if (options.registry !== undefined) {
      try {
        const result = await options.registry.register(record);
        if (result.status === "shadowed") {
          log(`registry: P2P ${identity} shadowed — dropping it`);
          return false;
        }
      } catch (error) {
        log(`registry: register ${identity} failed (${(error as Error).message})`);
        return false;
      }
    }
    if (exitFill.stopped) {
      if (options.registry !== undefined) {
        await unregisterExit({
          ip: record.ip,
          port: record.port,
          slot: slotName,
          identity,
        });
      }
      return false;
    }
    heldP2pExits.set(identity, {
      identity,
      record,
      proxy: qualified.candidate.proxy,
      probeFailure: null,
      probeFailures: 0,
      settledProbeAt: record.lastProbeAt ?? null,
    });
    log(`exit-fill: holding ${identity} ip=${record.ip}`);
    await publish();
    return true;
  };

  /**
   * Register one qualifying VPN Gate US exit on the Slot Gateway and Pool
   * registry. The dialer enters `heldVpnGateExits` before the publish so a
   * Lease issued in the same turn finds the vpngate:<HostName> entry.
   */
  const registerVpnGateExit = async (qualified: ExitFillQualified): Promise<boolean> => {
    if (exitFill.stopped) return false;
    const vpnGate = qualified.vpnGate;
    if (vpnGate === undefined) return false;
    const now = Date.now();
    const expiryWindow = probeInterval > 0 ? probeInterval * 2 : 60_000;
    const record = buildVpnGateExitRecord({
      qualified,
      slot: slotName,
      bucket: bucket.clientIp,
      probeExpiresAt: now + expiryWindow,
      now,
    });
    const identity = exitIdentity(record);
    if (identity.toLowerCase() !== vpnGate.identity.toLowerCase()) {
      log(`exit-fill vpngate ${vpnGate.identity} verdict=invalid-node detail="identity mismatch"`);
      return false;
    }
    if (
      egressIdentity !== null &&
      egressIdentity.toLowerCase() === identity.toLowerCase()
    ) {
      log(
        `exit-fill vpngate ${identity} verdict=egress-node ` +
          `detail="VPN Gate node is this Slot's active egress"`,
      );
      return false;
    }
    if (heldVpnGateExits.has(identity)) return false;
    for (const held of heldP2pExits.values()) {
      if (held.record.ip === record.ip) {
        log(
          `exit-fill vpngate ${identity} verdict=duplicate-ip ` +
            `detail="echoed exit IP ${record.ip} duplicates a P2P Exit held by the slot"`,
        );
        return false;
      }
    }
    for (const held of heldVpnGateExits.values()) {
      if (
        held.record.ip === record.ip ||
        held.identity.toLowerCase() === identity.toLowerCase()
      ) {
        log(
          `exit-fill vpngate ${identity} verdict=duplicate-ip ` +
            `detail="echoed exit IP ${record.ip} duplicates a VPN Gate Exit held by the slot"`,
        );
        return false;
      }
    }
    if (options.registry !== undefined) {
      try {
        const result = await options.registry.register(record);
        if (result.status === "shadowed") {
          log(
            `exit-fill vpngate ${identity} verdict=duplicate-ip ` +
              `detail="registry shadowed it with an existing Exit on IP ${record.ip}"`,
          );
          return false;
        }
      } catch (error) {
        log(`registry: register ${identity} failed (${(error as Error).message})`);
        return false;
      }
    }
    if (exitFill.stopped) {
      if (options.registry !== undefined) {
        await unregisterExit(
          { ip: record.ip, port: record.port, slot: slotName, identity },
          identity,
        );
      }
      return false;
    }
    heldVpnGateExits.set(identity, {
      identity,
      record,
      tunnel: vpnGate.tunnel,
      node: vpnGate.node,
      settledProbeAt: null,
      probeFailure: null,
      probeFailures: 0,
    });
    log(
      `exit-fill: holding ${identity} ip=${record.ip} ` +
        `tunnel=${vpnGate.tunnel.proxy.host}:${vpnGate.tunnel.proxy.port}`,
    );
    await publish();
    return true;
  };

  const registerQualifiedExit = (qualified: ExitFillQualified): Promise<boolean> =>
    qualified.vpnGate !== undefined
      ? registerVpnGateExit(qualified)
      : registerP2pExit(qualified);

  /** Resolve the Runner's own egress IPs used to reject duplicate P2P Exits. */
  const resolveOwnIps = async (): Promise<Set<string>> => {
    const ownIps = new Set<string>();
    if (typeof bucket.clientIp === "string" && bucket.clientIp.trim() !== "") {
      ownIps.add(bucket.clientIp.trim());
    }
    try {
      if (typeof options.ownEgressIp === "string") {
        if (options.ownEgressIp.trim() !== "") ownIps.add(options.ownEgressIp.trim());
      } else if (typeof options.ownEgressIp === "function") {
        const resolved = (await options.ownEgressIp()).trim();
        if (resolved !== "") ownIps.add(resolved);
      } else if (ownIps.size === 0) {
        const resolved = (await fetchOwnEgressIp()).trim();
        if (resolved !== "") ownIps.add(resolved);
      }
    } catch {
      log("exit-fill: own egress IP unavailable");
    }
    return ownIps;
  };

  /** Launch one memory-first pass, or schedule a follow-up when one is running. */
  const launchExitFillPass = (): void => {
    if (exitFill.stopped || draining) return;
    if (exitFill.task !== null) {
      exitFill.wanted = true;
      return;
    }
    const client = options.exitFillPool ?? null;
    if (client === null && vpnGateExitSource === null) {
      exitFill.wanted = false;
      return;
    }
    const passClient: ExitFillCandidateClient = client ?? {
      async fetchExitFillCandidates() {
        return { records: [], cooling: [] };
      },
      async reportVerdicts() {},
    };
    exitFill.wanted = false;
    const controller = new AbortController();
    exitFill.abort = controller;
    const echo = options.exitFillEcho ?? defaultExitFillEcho;
    const lookup = options.exitFillLookup ?? cymruLookup();
    const endpoint = resolveExitFillEndpoint();
    exitFill.task = (async () => {
      try {
        const ownIps = await resolveOwnIps();
        if (exitFill.stopped || controller.signal.aborted) return;
        do {
          exitFill.wanted = false;
          if (exitFill.stopped || controller.signal.aborted) return;
          if (vpnGateExitSource !== null) vpnGateRefreshAttemptAt = Date.now();
          const outcome = await runExitFillPass({
            client: passClient,
            egressProxyKey: egressIdentity,
            echo,
            lookup,
            ownIps,
            heldTuxlerIps,
            heldExitIps: heldExitFillIps,
            heldProxyKeys: () =>
              new Set([...heldP2pExits.values()].map((held) => formatProxyKey(held.proxy))),
            ...(vpnGateExitSource === null
              ? {}
              : {
                  vpnGate: {
                    provider: vpnGateExitSource.provider,
                    supervisor: vpnGateExitSource.supervisor,
                    activeEgressIdentity: egressIdentity,
                    excludedIdentities: () =>
                      new Set([
                        ...heldVpnGateExits.keys(),
                        ...vpnGateCooledIdentities(),
                      ]),
                    onList: observeVpnGateList,
                  },
                }),
            ...(options.exitFillFeeds === undefined ? {} : { feeds: options.exitFillFeeds }),
            endpoint,
            timeoutMs: SWEEP_DEFAULT_MAX_PROBE_MS,
            ...(options.exitFillTimeBoxMs === undefined
              ? {}
              : { timeBoxMs: options.exitFillTimeBoxMs }),
            ...(options.exitFillConcurrency === undefined
              ? {}
              : { concurrency: options.exitFillConcurrency }),
            feedWindow: exitFill.feedWindow,
            ...(options.exitFillFeedCap === undefined
              ? {}
              : { feedCap: options.exitFillFeedCap }),
            ...(options.exitFillVerdictBatchSize === undefined
              ? {}
              : { verdictBatchSize: options.exitFillVerdictBatchSize }),
            signal: controller.signal,
            onQualified: registerQualifiedExit,
            log,
          });
          if (outcome.status !== "aborted" && !exitFill.stopped) {
            log(
              `exit-fill: ${outcome.status} probed=${outcome.probed} ` +
                `qualified=${outcome.qualified} rejected=${outcome.rejected}`,
            );
          }
        } while (
          exitFill.wanted &&
          !exitFill.stopped &&
          !controller.signal.aborted &&
          holding &&
          !stopRequested &&
          !draining
        );
      } catch {
        log("exit-fill: pass failed");
      } finally {
        exitFill.task = null;
        exitFill.abort = null;
        if (exitFill.wanted && !exitFill.stopped && holding && !stopRequested && !draining) {
          launchExitFillPass();
        }
      }
    })();
  };

  /** Start the background memory-first pass after Holding. */
  const startExitFill = (): void => {
    if (exitFill.stopped || draining) return;
    exitFill.wanted = true;
    launchExitFillPass();
  };

  /** Replace a dead exit or refresh VPN Gate inventory while the Slot holds. */
  const requestExitFillRefill = (): void => {
    if (exitFill.stopped || !holding || stopRequested || draining) return;
    if ((options.exitFillPool ?? null) === null && vpnGateExitSource === null) return;
    exitFill.wanted = true;
    launchExitFillPass();
  };

  /** Abort an in-flight fill pass and wait for it to settle. */
  const stopExitFill = async (): Promise<void> => {
    exitFill.stopped = true;
    exitFill.abort?.abort();
    const task = exitFill.task;
    exitFill.task = null;
    if (task !== null) await task;
  };

  /** Abort fill, remove exit dialers and unregister every held P2P/VPN Gate Exit. */
  const releaseP2pExits = async (): Promise<void> => {
    await stopExitFill();
    for (const held of [...heldP2pExits.values()]) {
      heldP2pExits.delete(held.identity);
      if (options.registry === undefined) continue;
      await unregisterExit({
        ip: held.record.ip,
        port: held.record.port,
        slot: slotName,
        identity: held.identity,
      });
    }
    for (const held of [...heldVpnGateExits.values()]) {
      heldVpnGateExits.delete(held.identity);
      if (vpnGateExitSource !== null) {
        try {
          await vpnGateExitSource.supervisor.release(held.tunnel);
        } catch (error) {
          log(
            `vpngate: release ${held.identity} failed (${(error as Error).message})`,
          );
        }
      }
      if (options.registry === undefined) continue;
      await unregisterExit(
        {
          ip: held.record.ip,
          port: held.record.port,
          slot: slotName,
          identity: held.identity,
        },
        held.identity,
      );
    }
  };

  // The sequential build settles and publishes after every Root, so exits are
  // visible as they register instead of only once the whole forest is built.
  // Builders settled here are not settled again by the post-build pass below;
  // the heartbeat re-settle still runs in hold, as before.
  const settledInBuild = new Set<TreeBuilder>();
  let droppedInBuild = 0;
  let flushedDroppedInBuild = 0;
  for (let root = 0; root < startingRoots; root += 1) {
    await applyCommands();
    if (
      stopRequested ||
      draining ||
      hostingBanned ||
      egressLost !== null ||
      egressLoginRejected
    ) {
      break;
    }

    const builder = createBuilder(demandDrivenGrowth ? branchFloor : branch);
    builders.push(builder);
    buildingBuilders.add(builder);

    let report: TreeReport;
    try {
      report = await builder.build();
    } catch (error) {
      buildingBuilders.delete(builder);
      log(`root ${root + 1}/${startingRoots} failed: ${(error as Error).message}`);
      builder.stop();
      break;
    }
    buildingBuilders.delete(builder);
    reports.push(report);

    log(
      `root ${root + 1}/${startingRoots}: ${report.ready} ready, ${report.leasable} leasable, ` +
        `${report.changesSpent} changes`,
    );

    if (report.hostingBanned) {
      hostingBanned = true;
      builder.stop();
      break;
    }
    if (report.loginRejected) {
      egressLoginRejected = true;
      builder.stop();
      break;
    }
    if (egressLost !== null) {
      builder.stop();
      break;
    }

    droppedInBuild += await settleBuilder(builder);
    settledInBuild.add(builder);
    await publish();

    if (report.ready === 0) {
      builder.stop();
      budgetHit = true;
      // One empty root must not end the slot: the next root dials a fresh
      // session (a new relay assignment, a new exit draw), and the shared
      // change ledger stops the loop for free once the bucket is spent.
      continue;
    }

    // Reactions from events during this build (a ready exit dropped as
    // shadowed, a definitive death) requested a refill while `pendingRefill`
    // waited for the post-build pass. Run that pass now, between Roots, so
    // the replacement is bought before the rest of the build rather than
    // after it. The per-Root publish above already happened, and the
    // shadowed-root deferral settled with this Root, so neither invariant
    // changes; the pass itself keeps its budget, allowance and supply gates.
    await flushReactions();
    if (
      (pendingRefill || droppedInBuild > flushedDroppedInBuild) &&
      !stopRequested &&
      !draining
    ) {
      flushedDroppedInBuild = droppedInBuild;
      await refill();
      await flushReactions();
      if (hostingBanned || egressLost !== null || egressLoginRejected) break;
    }
  }

  // Refill restores up to this floor. A build that came up short is still the
  // budget-exhausted outcome, not a hold.
  const builtRoots = reports.length;

  /**
   * Hand every held exit back when the slot ends. A crashed runner is covered by
   * the registry's TTL; a graceful stop must not leave dead addresses in the pool
   * for three minutes, because the cockpit would show them as alive.
   */
  const releaseRegistry = async (): Promise<void> => {
    await releaseP2pExits();
    if (options.registry === undefined) return;
    for (const builder of builders) {
      for (const exit of builder.snapshot().exits) {
        await unregisterExit({ ip: exit.ip, port: exit.port, slot: slotName });
      }
    }
  };

  /**
   * A hosting ban is terminal for this egress: the relay allows the control
   * channel but blocks exit traffic, so every retry, new root or new VM on the
   * same hosting range fails the same way. Stop without recycling and name it.
   */
  const endHostingBanned = async (): Promise<SlotResult> => {
    await flushReactions();
    options.inbox?.failAll("slot ended before the command was applied");
    await stopExitFill();
    const summary = totals();
    for (const builder of builders) builder.stop();
    await releaseRegistry();
    log(
      "hosting-banned: the relay blocks exit traffic from this egress IP — stopping without recycling",
    );
    emitBucketDays();
    return {
      recycle: false,
      reason: "hosting-banned",
      bucket,
      reports,
      uniqueIps: summary.uniqueIps,
      leasable: summary.leasable,
      changesSpent: summary.changesSpent,
      bucketDays: changes.counters(),
    };
  };

  /**
   * End the Cycle when the fixed egress itself failed: a dropped VPN Gate tunnel
   * or a Tuxler login rejection. No new egress is selected in this Cycle; a
   * fresh Slot takes over after a tunnel loss.
   */
  const endEgressEnded = async (
    reason: "egress-tunnel-lost" | "login-rejected",
  ): Promise<SlotResult> => {
    await flushReactions();
    options.inbox?.failAll("slot ended before the command was applied");
    await stopExitFill();
    const summary = totals();
    for (const builder of builders) builder.stop();
    await releaseRegistry();
    log(
      reason === "egress-tunnel-lost"
        ? "egress-tunnel-lost: the selected egress tunnel dropped; ending the Cycle without switching egress"
        : "login-rejected: Tuxler refused the login through the selected egress; ending the Cycle without switching egress",
    );
    emitBucketDays();
    return {
      recycle: reason === "egress-tunnel-lost",
      reason,
      bucket,
      reports,
      uniqueIps: summary.uniqueIps,
      leasable: summary.leasable,
      changesSpent: summary.changesSpent,
      bucketDays: changes.counters(),
    };
  };

  if (hostingBanned) return endHostingBanned();
  if (egressLost !== null || egressLoginRejected) {
    return endEgressEnded(egressLost !== null ? "egress-tunnel-lost" : "login-rejected");
  }

  interface HeldProbeExit {
    identity: string;
    record: ExitRecord;
    probeFailure: string | null;
    probeFailures: number;
  }

  /** Shared dead-exit unregister with the probe expiry window. */
  const unregisterRetiredHeldExit = async (
    held: HeldProbeExit,
    failure: string,
  ): Promise<void> => {
    if (options.registry === undefined) return;
    const lastProbeAt = held.record.lastProbeAt ?? null;
    await unregisterExit(
      {
        ip: held.record.ip,
        port: held.record.port,
        slot: slotName,
        identity: held.identity,
        probe: {
          probeFailure: failure,
          probeOk: false,
          lastProbeAt,
          probeExpiresAt:
            lastProbeAt === null ? null : lastProbeAt + p2pProbeExpiryWindow(),
        },
      },
      held.identity,
    );
  };

  /** Mark one P2P Exit dead, remove its dialer, unregister it as dead and refill. */
  const retireP2pExit = async (held: HeldP2pExit, failure: string): Promise<void> => {
    heldP2pExits.delete(held.identity);
    await unregisterRetiredHeldExit(held, failure);
    log(`p2p probe: ${held.identity} dead (${failure})`);
    requestExitFillRefill();
  };

  /** Report one dead VPN Gate candidate to Pool proxy memory to cool it. */
  const reportVpnGateDeathVerdict = async (held: HeldVpnGateExit): Promise<void> => {
    const client = options.exitFillPool ?? null;
    if (client === null) return;
    const report: ProxyVerdictReport = {
      key: held.identity,
      verdict: "error",
      protocol: "socks5",
      host: held.node.hostname,
      port: held.tunnel.proxy.port,
      source: "vpngate",
      country: EXIT_FILL_COUNTRY,
      asnOrg: held.node.operator === "" ? null : held.node.operator,
      asnClass: null,
      uptimePct: null,
      rttMs: held.node.ping,
      exitSource: "vpngate",
    };
    try {
      await client.reportVerdicts([report]);
    } catch (error) {
      log(
        `exit-fill: verdict report for ${held.identity} failed (${
          error instanceof Error ? error.message : String(error)
        })`,
      );
    }
  };

  /**
   * Retire one VPN Gate Exit: remove its dialer, unregister it as dead so the
   * Pool records lifetime death and ends Leases, cool the node, release its
   * tunnel, and request a refill from the next eligible node.
   */
  const retireVpnGateExit = async (
    held: HeldVpnGateExit,
    failure: string,
    refill = true,
  ): Promise<void> => {
    if (heldVpnGateExits.get(held.identity) !== held) return;
    heldVpnGateExits.delete(held.identity);
    await unregisterRetiredHeldExit(held, failure);
    if (vpnGateExitSource !== null) {
      try {
        await vpnGateExitSource.supervisor.release(held.tunnel);
      } catch (error) {
        log(
          `vpngate: release ${held.identity} failed (${
            error instanceof Error ? error.message : String(error)
          })`,
        );
      }
    }
    vpnGateCooledUntil.set(
      held.identity.toLowerCase(),
      Date.now() + DEFAULT_PROXY_SETTINGS.softCooldownMs,
    );
    await reportVpnGateDeathVerdict(held);
    log(`vpngate probe: ${held.identity} dead (${failure})`);
    if (refill) requestExitFillRefill();
  };

  /**
   * Update the runner's VPN Gate inventory from its own provider fetch and
   * retire held Exits whose node vanished from a fresh US list.
   */
  const observeVpnGateList = async (
    list: VpnGateListResult,
    rankedUs: readonly VpnGateNode[],
  ): Promise<void> => {
    if (list.outcome === "fresh" || list.lastGoodAt !== null) {
      vpnGateLastRefreshAt = list.lastGoodAt ?? Date.now();
      vpnGateOnlineUsNodes = rankedUs.length;
    }
    log(
      `vpngate: refresh ${list.outcome} online-us=${rankedUs.length} ` +
        `last=${vpnGateLastRefreshAt ?? "never"}`,
    );
    if (list.outcome !== "fresh") return;
    const listed = new Set(
      rankedUs.map((entry) =>
        exitIdentity({
          ip: "",
          port: 0,
          source: "vpngate",
          protocol: "socks5",
          host: entry.hostname.trim().toLowerCase(),
        }),
      ),
    );
    for (const held of [...heldVpnGateExits.values()]) {
      if (listed.has(held.identity.toLowerCase())) continue;
      await retireVpnGateExit(held, "vanished from the VPN Gate US list", false);
    }
  };

  /**
   * Probe one list of held exit-fill Exits through their dial proxies with the
   * shared two-consecutive-definitive-failure rule.
   */
  const probeHeldExitList = async <T extends HeldProbeExit>(
    heldList: readonly T[],
    proxyOf: (held: T) => ProxyConfig,
    retire: (held: T, failure: string) => Promise<void>,
    label: string,
  ): Promise<number> => {
    if (heldList.length === 0) return 0;
    const echo = options.exitFillProbe ?? options.exitFillEcho ?? defaultExitFillEcho;
    const endpoint = resolveExitFillEndpoint();
    const results = await mapLimit(heldList, 4, (held) =>
      probeP2pExit({
        record: held.record,
        proxy: proxyOf(held),
        echo,
        endpoint,
        timeoutMs: P2P_PROBE_TIMEOUT_MS,
      }),
    );
    const counts = { ok: 0, mismatch: 0, tunnel: 0, timeout: 0, endpoint: 0 };
    for (const result of results) counts[result.kind] += 1;
    const outage =
      results.length > 0 &&
      results.every((result) => result.kind === "endpoint" || result.kind === "timeout");
    let removed = 0;
    for (let index = 0; index < heldList.length; index += 1) {
      const held = heldList[index]!;
      const result = results[index]!;
      const probedAt = Date.now();
      if (result.kind === "ok") {
        held.probeFailures = 0;
        held.probeFailure = null;
        held.record = {
          ...held.record,
          probeOk: true,
          probeFailure: null,
          lastProbeAt: probedAt,
          probedIp: result.ip ?? held.record.ip,
          probedCountry: result.country ?? EXIT_FILL_COUNTRY,
          lastSeen: probedAt,
        };
        continue;
      }
      held.probeFailure = result.detail ?? `probe ${result.kind}`;
      // One failure leaves the published probe evidence intact: the Exit stays
      // live, leasable and leased until the second consecutive definitive
      // failure retires it.
      held.record = {
        ...held.record,
        probeOk: true,
        probeFailure: null,
        lastProbeAt: probedAt,
        lastSeen: probedAt,
      };
      if (outage) continue;
      const definitive =
        result.kind === "mismatch" || result.kind === "tunnel" || result.kind === "timeout";
      if (!definitive) continue;
      held.probeFailures += 1;
      if (held.probeFailures < 2) continue;
      removed += 1;
      await retire(held, held.probeFailure ?? "probe retired");
    }
    const outageNote = outage ? " · endpoint outage, nothing retired" : "";
    const removedNote = removed > 0 ? ` · ${removed} retired` : "";
    log(
      `${label} probe: ${heldList.length} probed, ${counts.ok} ok, ` +
        `${counts.mismatch + counts.tunnel + (outage ? 0 : counts.timeout)} definitive, ` +
        `${counts.timeout} timeout, ${counts.endpoint} endpoint${outageNote}${removedNote}`,
    );
    return removed;
  };

  /** Probe every held VPN Gate Exit through its tunnel with the P2P rule. */
  const probeHeldVpnGateExits = (): Promise<number> =>
    probeHeldExitList(
      [...heldVpnGateExits.values()],
      (held) => held.tunnel.proxy,
      (held, failure) => retireVpnGateExit(held, failure),
      "vpngate",
    );

  /**
   * Probe every held P2P Exit through its upstream proxy with the same cadence
   * and two-consecutive-definitive-failure rule as Tuxler Exits.
   */
  const probeHeldP2pExits = (): Promise<number> =>
    probeHeldExitList(
      [...heldP2pExits.values()],
      (held) => held.proxy,
      (held, failure) => retireP2pExit(held, failure),
      "p2p",
    );

  /**
   * Probe every held exit and settle the result. A retired exit must leave the
   * registry now: waiting for the heartbeat would leave a dead address listed.
   *
   * Returns how many exits left the pool. A non-zero count means the sweep also
   * replaced a Child under its Root, so the caller settles the new address at once
   * rather than waiting for the next heartbeat to publish it.
   */
  const probeHeldExits = async (): Promise<{
    removed: number;
    tuxlerRemoved: number;
    p2pRemoved: number;
    vpngateRemoved: number;
  }> => {
    let probed = 0;
    let ok = 0;
    let definitive = 0;
    let timeout = 0;
    let endpoint = 0;
    let tuxlerRemoved = 0;
    let outage = false;
    for (const builder of builders) {
      const round = await builder.probeHeld();
      probed += round.probed;
      ok += round.ok;
      // A timeout is definitive only outside an all-outage round.
      definitive += round.mismatch + round.tunnel + (round.outage ? 0 : round.timeout);
      timeout += round.timeout;
      endpoint += round.endpoint;
      outage = outage || round.outage;
      for (const exit of round.removed) {
        tuxlerRemoved += 1;
        if (options.registry === undefined) continue;
        // The exit-dead reaction already unregisters the exit whose death it
        // observed; the rest of a dropped subtree leaves from here.
        if (reactorUnregisterKeys.delete(`${exit.ip}:${exit.port}`)) continue;
        await unregisterExit({ ip: exit.ip, port: exit.port, slot: slotName });
      }
    }
    const p2pRemoved = await probeHeldP2pExits();
    const vpngateRemoved = await probeHeldVpnGateExits();
    const removed = tuxlerRemoved + p2pRemoved + vpngateRemoved;
    if (probed > 0) {
      const outageNote = outage ? " · endpoint outage, nothing retired" : "";
      const removedNote = removed > 0 ? ` · ${removed} retired` : "";
      log(
        `probe: ${probed} probed, ${ok} ok, ${definitive} definitive, ` +
          `${timeout} timeout, ${endpoint} endpoint${outageNote}${removedNote}`,
      );
    }
    return { removed, tuxlerRemoved, p2pRemoved, vpngateRemoved };
  };

  // A settle that drops an Exit as shadowed leaves the Slot short: refill at once,
  // so a build whose only Root the registry shadowed is replaced here instead of
  // ending build-failed. Roots settled during the build already counted their
  // drops; only a builder the build loop never settled (a failed Root) is new here.
  let droppedBeforeHold = droppedInBuild;
  for (const builder of builders) {
    if (settledInBuild.has(builder)) continue;
    droppedBeforeHold += await settleBuilder(builder);
  }
  // An exit the ready reaction settled and dropped mid-build is absent from
  // the snapshots above, so its drop is visible only as a pending request.
  // Drops the between-Roots pass already flushed do not buy a second time.
  await flushReactions();
  if (demandDrivenGrowth || droppedBeforeHold > flushedDroppedInBuild || pendingRefill) {
    await refill();
  }
  if (hostingBanned) return endHostingBanned();
  if (egressLost !== null || egressLoginRejected) {
    return endEgressEnded(egressLost !== null ? "egress-tunnel-lost" : "login-rejected");
  }

  const forestTotals = totals();
  const uniqueIps = forestTotals.uniqueIps;
  const leasable = forestTotals.leasable;
  const changesSpent = reports.reduce((total, report) => total + report.changesSpent, 0);

  log(`forest: ${leasable} leasable, ${uniqueIps} unique IPs, ${changesSpent} changes`);
  // The safety measurement: how many equal addresses were refused, and how many
  // replaced a holder that had stopped answering.
  log(`ip ledger: ${JSON.stringify(ledger.report())}`);

  if (leasable === 0) {
    await flushReactions();
    options.inbox?.failAll("slot ended before the command was applied");
    for (const builder of builders) builder.stop();
    await releaseRegistry();
    emitBucketDays();
    return {
      recycle: true,
      reason: "build-failed",
      bucket,
      reports,
      uniqueIps,
      leasable,
      changesSpent,
      bucketDays: changes.counters(),
    };
  }

  const until = Date.now() + (options.holdMinutes ?? 30) * 60_000;
  holdUntil = until;
  await startSlotGateway();
  await startSlotTunnel();
  holding = true;
  await publish();
  await applyCommands();
  if (
    vpnGateExitSource !== null &&
    vpnGateExitSource.supervisor.addTunnelDownListener !== undefined
  ) {
    state.detachVpnGateExitListener =
      vpnGateExitSource.supervisor.addTunnelDownListener((health, detail) => {
        if (health.role !== "us-exit") return;
        const identity = health.identity.toLowerCase();
        const held =
          heldVpnGateExits.get(health.identity) ??
          [...heldVpnGateExits.values()].find(
            (candidate) => candidate.identity.toLowerCase() === identity,
          );
        if (held === undefined) return;
        enqueueReaction(async () => {
          await retireVpnGateExit(
            held,
            detail === "" ? "the VPN Gate exit tunnel dropped" : detail,
          );
          await publish();
        });
      });
  }
  // Exit fill starts after Holding is published, in the background: it must
  // never delay the Tuxler lease supply the Slot already holds.
  if (!stopRequested && !draining) startExitFill();
  const tickMs = options.tickMs ?? HOLD_TICK_MS;
  const heartbeatMs = options.heartbeatMs ?? 30_000;
  const vpnGateRefreshMs = Math.max(
    1,
    Math.floor(options.vpnGateRefreshMs ?? VPN_GATE_REFRESH_MS),
  );
  let lastLog = 0;
  let lastBeat = Date.now();
  let lastProbe = Date.now();
  let rotated = false;
  let wakeGenerationAtWait = wakeGeneration;
  // The loop sleeps until the tick or the next event (a tree ready/dead event
  // or a command landing in the inbox), whichever comes first: events are the
  // normal path, the tick only a backstop. Commands are still applied at the
  // top of every turn, so stop feels immediate rather than waiting 30 s.
  while (
    Date.now() < until &&
    !stopRequested &&
    !hostingBanned &&
    egressLost === null &&
    !egressLoginRejected
  ) {
    if (wakeGeneration === wakeGenerationAtWait) {
      await waitForWakeOrTick(tickMs);
    }
    wakeGenerationAtWait = wakeGeneration;
    await applyCommands();
    if (stopRequested || egressLost !== null || egressLoginRejected) break;

    // Reactions observed while the loop was busy (or waking it) settle and
    // publish before any cadence block runs; a death or a dropped ready exit
    // then gets its refill decision in this same turn.
    await flushReactions();
    if (pendingRefill && !stopRequested) {
      await refill();
      await publish();
      await flushReactions();
      if (hostingBanned || egressLost !== null || egressLoginRejected) break;
    }

    if (Date.now() - lastProbe >= probeInterval) {
      const probe = await probeHeldExits();
      const retired = probe.removed;
      // A replaced Child is a new address under a live Root; publish it now, not
      // at the next heartbeat, so the pool does not show a hole after a death.
      if (retired > 0) await settle();
      // P2P death is replaced by the background P2P refill pass (Pool memory
      // then feeds), never by buying Tuxler supply in demand-driven mode. A
      // Tuxler death or an idle demand tick keeps the existing refill behavior.
      const onlyExitFillDied =
        (probe.p2pRemoved > 0 || probe.vpngateRemoved > 0) &&
        probe.tuxlerRemoved === 0;
      if (!onlyExitFillDied) await refill();
      // Nothing bought still publishes: the cockpit must show the hole in the
      // turn the death was found, not at the next heartbeat.
      if (retired > 0) await publish();
      lastProbe = Date.now();
      if (hostingBanned || egressLost !== null || egressLoginRejected) break;
    }

    if (
      vpnGateExitSource !== null &&
      !draining &&
      !stopRequested &&
      Date.now() - vpnGateRefreshAttemptAt >= vpnGateRefreshMs
    ) {
      requestExitFillRefill();
      vpnGateRefreshAttemptAt = Date.now();
    }

    if (Date.now() - lastBeat >= heartbeatMs) {
      const dropped = await settle(true);
      if (options.registry !== undefined) {
        try {
          await options.registry.heartbeat(slotName);
        } catch (error) {
          log(`registry: heartbeat failed (${(error as Error).message})`);
        }
      }
      // The route lives as long as the heartbeat that refreshes it: a failed
      // refresh is retried, and past the route deadline the report stops
      // naming an endpoint the Gateway relay would refuse.
      await refreshTunnel();
      // A cross-Slot duplicate found at the heartbeat is a death detected outside
      // the probe cadence: replace it before the next heartbeat, not a minute later.
      if (dropped > 0) await refill();
      await publish();
      lastBeat = Date.now();
      if (hostingBanned || egressLost !== null || egressLoginRejected) break;
    }

    if (Date.now() - lastLog >= 120_000) {
      const live = builders.reduce((total, builder) => total + builder.snapshot().ready, 0);
      log(`hold: ${live} ready`);
      lastLog = Date.now();
    }

    // After commands, the probe/refill block and the heartbeat have settled: a
    // refill that spent the last Change rotates in the same tick, and no purchase
    // is abandoned between its reservation and its reply. Only the runner's own
    // Bucket is consulted; Root Buckets decide whether Children can still be
    // bought, not whether a fresh Cycle is worth starting. The cooldown figures
    // come from the same tracker that records the strike, not a second counter.
    const now = Date.now();
    const decision = decideRotation({
      supply: supply.state(HOME_SUPPLY_KEY, now),
      cooldownsUsed: supply.cooldownsUsed(HOME_SUPPLY_KEY),
      cooldownEndsAt: supply.cooldownEnd(HOME_SUPPLY_KEY, now),
      leasable: totals().leasable,
      rotateBelow,
      holdEndsAt: until,
      now,
      draining,
      ...(demandDrivenGrowth ? { demandExceedsLeasable: demandExceedsLeasable() } : {}),
    });
    if (decision.rotate) {
      log(`rotate: ${decision.detail}, recycling for a fresh egress IP`);
      rotated = true;
      break;
    }
  }

  // Reactions still in flight settle/unregister against live builders before
  // teardown stops them; the final totals below then read the settled forest.
  await flushReactions();
  options.inbox?.failAll("slot ended before the command was applied");
  // Report what the slot holds now, including trees a refill bought and P2P
  // Exits still held, rather than the forest as it stood before the hold began.
  const finalTotals = totals();
  const finalUniqueIps = finalTotals.uniqueIps;
  const finalLeasable = finalTotals.leasable;
  const finalChangesSpent = finalTotals.changesSpent;
  const finalBucketDays = changes.counters();
  emitBucketDays();
  // Every Slot ending path ends its held P2P Exits before the final report:
  // abort any fill still running, remove their dialers and unregister each
  // namespaced identity so the Pool ends its Leases with lease-lost.
  await releaseP2pExits();
  // The cockpit's last word: every path out of the loop above (hold-complete,
  // rotation, drain, stop) ends without another heartbeat, so publish the forest
  // the Slot actually held before the builders are stopped. Without this the
  // report would be the last tick's, not the end of the Cycle. The tunnel is
  // closed before the Gateway, so the last report carries no address.
  await stopSlotTunnel();
  await stopSlotGateway();
  holdUntil = null;
  reportTotalsOverride = finalTotals;
  await publish();
  for (const builder of builders) builder.stop();
  await releaseRegistry();

  // Stop is the only outcome a new runner would defeat: the cockpit asked for this
  // slot to end. Rotation, drain and budget exhaustion all want a fresh egress IP,
  // and rotation reuses the existing `budget-exhausted` reason so the workflow,
  // the Supervisor and the protocol need no change.
  return {
    recycle: !stopRequested && !hostingBanned && !egressLoginRejected,
    reason: stopRequested
      ? "stop-requested"
      : hostingBanned
        ? "hosting-banned"
        : egressLost !== null
          ? "egress-tunnel-lost"
          : egressLoginRejected
            ? "login-rejected"
            : draining
              ? "drained"
              : rotated || budgetHit || builtRoots < startingRoots
                ? "budget-exhausted"
                : "hold-complete",
    bucket,
    reports,
    uniqueIps: finalUniqueIps,
    leasable: finalLeasable,
    changesSpent: finalChangesSpent,
    bucketDays: finalBucketDays,
  };
}
