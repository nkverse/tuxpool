/**
 * The pool: one live exit per session, returned to ready on a good release.
 *
 * Tuxler owns exactly one live exit per session: the next `CHANGE_IP_COUNTRY_CITY`
 * kills the previous exit's tunnel port. `POOL_LIVE_EXITS` records why. A lease
 * spends nothing, and a **good release costs nothing either**: the exit goes back
 * to the ready set exactly as it was, because nothing in the session changed. Only
 * a session that must re-`CHANGE_IP` retires an exit and spends a change — a death
 * (the second failed release) or an operator rotation. Replacing an exit that
 * still answers would spend a change to learn what the pool already knows, and a
 * warm pool is what makes repeated clicks cheaper (ADR-0016).
 *
 * An exit a child bucket was dialled through is a **parent**: it is the child's
 * control path, so it is structure, not supply. Closing it would kill a session
 * that every report still calls ready, so it is never released, and trimming never
 * drops the last link of a live bucket.
 *
 * The operator's configured target, maximum and refill threshold are still
 * validated across three to eight, but the pool's effective sizes are capped and
 * reported as `liveExitLimit` — a setting that is capped must be visible, never
 * silently obeyed.
 *
 * Ticket 06 adds the refill budget. The relay meters changes per account and client
 * egress IP, so a *bucket* is an address: the root bucket is the runner's own
 * address, and a child bucket is a second relay session dialled through a ready
 * exit, which the relay sees as that exit's address and meters afresh. Depth is how
 * many levels that tree may grow (default three) — a budget for refills, never extra
 * concurrency. Two further rules keep the budget spendable: a session sends at most
 * five changes in a row before it cools down or switches bucket (a burst is what
 * triggers the relay's silence), and a session that stops answering is closed and
 * reconnected through the same parent rather than being counted as thin US supply.
 *
 * The report is read-only by construction: `snapshot()` and `health()` read the
 * sessions' account frames and the pool's maps, and never kick a refill.
 */
import type { Duplex } from "node:stream";
import type { TuxlerSession } from "./control";
import {
  DEFAULT_RELAY_ENTRY_HOST,
  ExitRejectedError,
  openUsExit,
  type ExitFailureReason,
  type TuxlerExit,
} from "./exit";
import { bucketReport, type HealthBucket, type HealthPool } from "./health";
import type { EndpointResolver } from "./transport";
import { exitTunnelDialer } from "./transport";
import type { ProxyConfig } from "./proxy";
import type { TunnelDialer } from "./socks";
import { POOL_ACQUIRE_WAIT_MS } from "./timing";
import type { AsnLookup } from "./validate";

/**
 * Live exits one Tuxler session can own. Exactly one, measured end-to-end:
 *
 * ```
 * pool of 3, same session:
 *   exit ...:30272 tunnel open → relay closed, no reply
 *   exit ...:31196 tunnel open → relay closed, no reply
 *   exit ...:30476 tunnel open → TLS hello → HTTP/1.1 200 OK   (the newest change)
 * two changes back to back:
 *   newest port=32404 → REPLIED 928 bytes
 *   older  port=32436 → ECONNRESET in 277ms
 * ```
 *
 * A second `CHANGE_IP_COUNTRY_CITY` kills the previous exit's tunnel port, so a
 * session may never serve two exits: the second change it sends is what kills the
 * first port. This is a cap on a *session*, not on the pool — the pool's size is
 * its session count (`POOL_SESSIONS`), and five exits are five sessions, each
 * holding one (ADR-0016).
 */
export const POOL_LIVE_EXITS = 1;
/**
 * Sessions the pool runs at its default. One session owns exactly one live exit,
 * so a pool of five exits is five *sessions* rather than five ports on one. This
 * is the switch's default: at one the pool is the single-session pool the probe
 * measured before ADR-0016, and the click path cannot regress. `TUXLER_POOL_SESSIONS`
 * raises it; the pool's target, maximum and refill threshold are bounded by the
 * session count, never by the per-session law.
 */
export const POOL_SESSIONS = 1;
/** The operator's requested ready-exit target, capped by the session count. */
export const POOL_TARGET = 5;
/** The requested refill threshold, capped by the target and the session count. */
export const POOL_REFILL_BELOW = 3;
/** The requested hard ceiling, capped by the session count. */
export const POOL_MAX = 8;
/** How long an acquire waits before it fails loudly. */
export { POOL_ACQUIRE_WAIT_MS } from "./timing";
/** How many child buckets deep the refill tree may grow. */
export const POOL_DEPTH = 3;
/** Changes one session sends in a row before a cooldown or a bucket switch. */
export const POOL_PACE_BURST = 5;
/** How long a session waits after that burst before it may spend again. */
export const POOL_PACE_COOLDOWN_MS = 20_000;
/** Silence after which a session is unhealthy and is reconnected. */
export const POOL_SILENCE_MS = 20_000;
/**
 * Refills in a row that may accept no exit before the pool parks itself. A real
 * run refilled 35 times and published `ready: 0, parked: false, lastError: null`,
 * and a local reproduction sat on the same shape for minutes: a relay that
 * refuses every change is not thin supply, it is no supply, and a pool that
 * keeps retrying must say so instead of idling. Eight leaves thin supply the
 * retries it needs (`retryDelayMs` apart) and still bounds a silent stall.
 */
export const POOL_NO_PROGRESS_REFILLS = 8;

/** Why an acquire could not be served. The four reasons the control API names. */
export type PoolUnavailableReason = "no-us-exit" | "quota-spent" | "relay-silent" | "not-ready";

const REASON_TEXT: Record<PoolUnavailableReason, string> = {
  "no-us-exit": "no US exit could be obtained",
  "quota-spent": "the change bucket has nothing left",
  "relay-silent": "the relay stopped answering",
  "not-ready": "the pool is not serving exits yet",
};

export class PoolUnavailableError extends Error {
  constructor(
    readonly reason: PoolUnavailableReason,
    message: string,
  ) {
    super(message);
    this.name = "PoolUnavailableError";
  }
}

/** What one Click is given, and what it writes on its row. */
export interface ExitLease {
  /** The relay's `ip:port`; unique while the exit lives. */
  readonly exitId: string;
  /** The relay host the exit lives on. */
  readonly server: string;
  readonly ip: string;
  /** US by construction: nothing else is ever pooled. */
  readonly country: string;
  readonly asn: string;
  readonly city: string | null;
  /** The US state from the change reply's region. */
  readonly state: string | null;
  /** `socks5h://127.0.0.1:<port>` — what a browser context is handed. */
  readonly socksUrl: string;
  readonly localPort: number;
}

export interface PoolExitReport {
  exitId: string;
  ip: string;
  /** The relay's port, from the change reply. */
  port: number;
  country: string;
  state: string | null;
  city: string | null;
  asn: string;
  localPort: number;
  socksUrl: string;
  status: "ready" | "leased";
  /** Consecutive failed releases; the second one kills the exit. */
  strikes: number;
  /** Tunnels this exit has carried. */
  requests: number;
}

export interface PoolSnapshot {
  /** The effective target: the operator's request capped by the session count. */
  target: number;
  /** The effective threshold, capped like the target. */
  refillBelow: number;
  /** The effective maximum, capped like the target — the pool's session count. */
  max: number;
  /**
   * The cap the configured sizes were reduced to: one live exit per session, so
   * this is the session count. A console that asked for three leaves on a
   * single-session pool must be able to read why the pool holds one.
   */
  liveExitLimit: number;
  /** The refill budget the pool may grow to. */
  depth: number;
  /** Exits a Click can take right now. */
  ready: number;
  /** Every exit the pool owns, leased included. */
  total: number;
  exits: PoolExitReport[];
  /** Every bucket the pool can spend from; the root bucket first. */
  buckets: HealthBucket[];
  /** Change attempts the pool has made since it started. */
  refills: number;
  /** Sessions replaced after silence or a close. */
  reconnects: number;
  lastReconnect: { at: string; depth: number; reason: string } | null;
  lastError: { reason: string; message: string } | null;
  /**
   * Whether the pool has stopped refilling on purpose, and why. `quota` means the
   * bucket tree is spent; `hard` means a rejection another change cannot fix (the
   * ASN classifier, a listener, an unreadable reply). A parked pool spends nothing
   * until it is restarted — so it must never look merely idle.
   */
  parked: boolean;
  parkedFor: "quota" | "hard" | null;
}

export type PoolSession = Pick<TuxlerSession, "requestChange" | "snapshot"> & {
  stop?: () => void;
  /** The session's authenticated second socket, when it has one free. */
  openDataChannel?: () => Duplex | null;
};

/** What a child bucket's session is dialled through: a ready exit of its parent. */
export interface BucketLink {
  /** The relay host the parent exit lives on. */
  relayHost: string;
  /** The parent exit's address — the relay will meter the child against it. */
  exitIp: string;
  /** The parent exit's relay port. */
  exitPort: number;
  /**
   * Dial any host and port through the parent bucket's exit chain. The returned
   * duplex carries the tunnel's mask, so a caller writes plaintext control frames.
   */
  dial: TunnelDialer;
}

export interface ExitPoolOptions {
  session: PoolSession;
  /** The relay host the exits live on, e.g. `server3.ipsharkk.com`. */
  relayHost: string;
  /**
   * The relay's configured entry host, tried after an exit's own host when the
   * redirected host closes every fresh connection. Defaults to
   * `server1.ipsharkk.com`.
   */
  entryHost?: string;
  /** The meter key for a session's client address; `null` when it is not known yet. */
  bucketId?: (clientIp: string | null) => string | null;
  target?: number;
  refillBelow?: number;
  max?: number;
  /**
   * The session budget: how many Tuxler sessions the pool may run, one live exit
   * each. The target, maximum and refill threshold are bounded by it. Defaults to
   * one, the measured single-session pool; `TUXLER_POOL_SESSIONS` raises it.
   */
  sessions?: number;
  /** The refill budget: how many child buckets deep the tree may grow. Defaults to three. */
  depth?: number;
  /** Defaults to ten seconds: one refill plus a handshake. */
  acquireWaitMs?: number;
  /** How long to wait before another refill attempt after a supply failure. */
  retryDelayMs?: number;
  changeTimeoutMs?: number;
  /** Changes one session sends in a row before a cooldown. Defaults to five. */
  paceBurst?: number;
  /** How long that cooldown lasts. Defaults to twenty seconds. */
  paceCooldownMs?: number;
  /** Silence after which a session is replaced. Defaults to twenty seconds. */
  silenceMs?: number;
  /** How often an exhausted tree checks for a reset. Defaults to five seconds. */
  resetPollMs?: number;
  /** Refills in a row with no accepted exit before the pool parks. Defaults to eight. */
  noProgressRefills?: number;
  /**
   * One line per decision (refill, park, reconnect, exhausted bucket) for the
   * runner's own log. Defaults to a no-op; the pool never holds a credential, so
   * there is nothing for a line to leak.
   */
  log?: (line: string) => void;
  lookup?: AsnLookup;
  resolveEndpoint?: EndpointResolver;
  dial?: TunnelDialer;
  /** Dial direct root relay connections through this proxy. */
  proxy?: ProxyConfig;
  /**
   * Open a session for a child bucket (`link`) or to replace a silent root (`null`).
   * Absent means the pool never grows a tree and never reconnects: it reports the
   * reason instead, which is all a diagnostic probe wants.
   */
  openSession?: (link: BucketLink | null) => Promise<PoolSession>;
}

export interface ExitPool {
  /** Start filling. Idempotent; the pool reaches the target without a request. */
  start: () => void;
  /** Read-only. Reading it never spends a change or starts a refill. */
  snapshot: () => PoolSnapshot;
  /** Read-only, shaped for `/health`. */
  health: () => HealthPool;
  /** Take one exit, or fail with a reason after `waitMs`. Never spends a change. */
  acquire: (options?: { waitMs?: number }) => Promise<ExitLease>;
  /** Give an exit back. `good` returns it to ready with no change spent;
   *  `failed` counts a strike, and the second one retires it and spends one change.
   *  An exit a child bucket tunnels through is refused, never released. */
  release: (exitId: string, outcome: "good" | "failed") => Promise<void>;
  /** Close every listener the pool owns, then fill a fresh pool. */
  restart: () => Promise<void>;
  close: () => Promise<void>;
}

/** One address the relay meters changes against: the root, or a child reached through an exit. */
interface Bucket {
  /** 0 is the root; every child adds one. */
  depth: number;
  session: PoolSession;
  /** The relay this bucket's exits and further children live on. */
  relayHost: string;
  /** The exit this bucket was opened through; `null` for the root. */
  parent: Entry | null;
  /** Dial onward through the ancestors, so a grandchild stays nested. */
  dialBase: TunnelDialer | undefined;
  /** Changes this session has sent in a row. */
  consecutive: number;
  /** Silences this bucket has reconnected from in a row. */
  silences: number;
  /** The relay refused a change: nothing more will come from this address. */
  exhausted: boolean;
  /** The account figures at the last spend, so a reset is visible as a change. */
  watermark: { resetAt: string | null; used: number | null };
}

interface Entry {
  exit: TuxlerExit;
  bucket: Bucket;
  leased: boolean;
  strikes: number;
  /** Dial this exit's relay port to reach any destination (a further hop). */
  dialer: TunnelDialer;
}

interface Waiter {
  resolve: (lease: ExitLease) => void;
  reject: (error: Error) => void;
  timer: ReturnType<typeof setTimeout> | null;
}

type FillOutcome = "created" | "retry" | "stop";

type BucketPick =
  | { kind: "spend"; bucket: Bucket }
  | { kind: "cool"; bucket: Bucket }
  | { kind: "wait" }
  | { kind: "quota" };

function bounded(value: number | undefined, fallback: number, minimum: number): number {
  if (value === undefined || !Number.isFinite(value)) return fallback;
  return Math.max(minimum, Math.floor(value));
}

/** A log line: one line, bounded, and never a full URL query string. */
function oneLine(text: string): string {
  return text
    .replace(/\?[^\s)"']*/g, "?…")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 400);
}

/** Each failure reason lands on exactly one reason the control API publishes. */
function publishable(reason: ExitFailureReason): PoolUnavailableReason {
  switch (reason) {
    case "limit":
    case "not-entitled":
      return "quota-spent";
    case "relay-silent":
    case "session-closed":
      return "relay-silent";
    case "not-us":
    case "hosting":
    case "lookup-failed":
    case "name-lookup-failed":
    case "no-change":
    case "not-available":
    case "overloaded":
    case "exit-unavailable":
    case "incomplete":
    case "unrecognised":
    case "listener-failed":
      return "no-us-exit";
  }
}

/** A silence is the session's fault, never the supply's: reconnect it. */
function silent(reason: ExitFailureReason): boolean {
  return reason === "relay-silent" || reason === "session-closed";
}

/**
 * A rejection the next change cannot fix. Thin supply heals on its own; a failed
 * ASN lookup, a listener that will not bind, or a reply shape we cannot read does
 * not, so retrying only spends quota. These park the pool until it is restarted.
 */
function systemic(reason: ExitFailureReason): boolean {
  return (
    reason === "lookup-failed" ||
    reason === "name-lookup-failed" ||
    reason === "listener-failed" ||
    reason === "unrecognised"
  );
}

function describe(error: unknown): { reason: ExitFailureReason; message: string } {
  if (error instanceof ExitRejectedError) return { reason: error.reason, message: error.message };
  return {
    reason: "unrecognised",
    message: error instanceof Error ? error.message : String(error),
  };
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function watermarkOf(session: PoolSession): { resetAt: string | null; used: number | null } {
  const account = session.snapshot().account;
  return { resetAt: account.resetAt, used: account.changesUsed };
}

/** How many silences in a row a bucket may reconnect from before it is left alone. */
const MAX_RECONNECTS_IN_A_ROW = 3;
export function createExitPool(options: ExitPoolOptions): ExitPool {
  const requestedTarget = bounded(options.target, POOL_TARGET, 1);
  // One session owns exactly one live exit, so the session count — not the
  // per-session law — is what bounds the pool's sizes. At the default of one the
  // numbers are the ones the original pool used, to the value.
  const sessions = bounded(options.sessions, POOL_SESSIONS, 1);
  const target = Math.min(requestedTarget, sessions);
  const max = Math.min(
    Math.max(requestedTarget, bounded(options.max, POOL_MAX, 1)),
    sessions,
  );
  const refillBelow = Math.min(
    Math.min(bounded(options.refillBelow, POOL_REFILL_BELOW, 1), target),
    sessions,
  );
  const acquireWaitMs = bounded(options.acquireWaitMs, POOL_ACQUIRE_WAIT_MS, 0);
  const retryDelayMs = bounded(options.retryDelayMs, 1_000, 0);
  const depth = bounded(options.depth, POOL_DEPTH, 0);
  const paceBurst = bounded(options.paceBurst, POOL_PACE_BURST, 1);
  const paceCooldownMs = bounded(options.paceCooldownMs, POOL_PACE_COOLDOWN_MS, 0);
  const silenceMs = bounded(options.silenceMs, POOL_SILENCE_MS, 1);
  const changeTimeoutMs = bounded(options.changeTimeoutMs, silenceMs, 1);
  const resetPollMs = bounded(options.resetPollMs, 5_000, 1);
  const noProgressRefills = bounded(options.noProgressRefills, POOL_NO_PROGRESS_REFILLS, 1);
  const trace = options.log ?? (() => {});
  const entryHost = options.entryHost ?? DEFAULT_RELAY_ENTRY_HOST;

  const entries = new Map<string, Entry>();
  const waiters: Waiter[] = [];
  const closing = new Set<Promise<void>>();

  let started = false;
  let pumping = false;
  let running: Promise<void> | null = null;
  let parked = false;
  let parkedFor: "quota" | "hard" | null = null;
  let closed = false;
  let refills = 0;
  let reconnects = 0;
  let watch: ReturnType<typeof setInterval> | null = null;
  let lastReconnect: PoolSnapshot["lastReconnect"] = null;
  let lastFailure: { reason: ExitFailureReason; message: string } | null = null;
  /** Refills since an exit was last accepted; the stall rule's evidence. */
  let refillsWithoutExit = 0;
  let signalClose: () => void = () => {};
  const closeSignal = new Promise<void>((resolve) => {
    signalClose = resolve;
  });

  /**
   * The exit handed out last. Kept only for the report and the old round-robin:
   * with one live exit a release retires it, so the next lease is always the
   * replacement rather than a queued address.
   */
  let lastLeased: string | null = null;

  const buckets: Bucket[] = [];

  /**
   * Whether an exit is a link: a child bucket was dialled through it, so it is that
   * session's control path. A parent exit is structure, not supply — closing it
   * kills a child that both reports still call ready.
   */
  const isLink = (entry: Entry): boolean =>
    buckets.some((bucket) => bucket.parent === entry);

  const idle = (): Entry | undefined => {
    const ready = [...entries.values()].filter(
      // A parent exit is structure, not supply: a child session dials the relay
      // through it, so leasing it would hand a Click the control path under a
      // child that both reports still call ready.
      (entry) => !entry.leased && entry.exit.state === "ready" && !isLink(entry),
    );
    if (ready.length === 0) return undefined;
    const at =
      lastLeased === null
        ? -1
        : ready.findIndex((entry) => entry.exit.id === lastLeased);
    return ready[(at + 1) % ready.length];
  };

  /**
   * Every live exit the pool holds, parents included: a parent's port really does
   * answer, which is why the probe counted five. It is simply never leased.
   */
  const readyCount = (): number => {
    let count = 0;
    for (const entry of entries.values()) {
      if (!entry.leased && entry.exit.state === "ready") count += 1;
    }
    return count;
  };

  const track = (exit: TuxlerExit): void => {
    const done: Promise<void> = exit.close();
    closing.add(done);
    void done.then(() => closing.delete(done));
  };

  const hashOf = (bucket: Bucket): string | null =>
    options.bucketId?.(bucket.session.snapshot().clientIp) ?? null;

  const reportBuckets = (): HealthBucket[] => {
    const report: HealthBucket[] = [];
    for (const bucket of buckets) {
      const base = bucketReport(hashOf(bucket), bucket.session.snapshot().account)[0];
      if (base === undefined) continue;
      report.push({
        ...base,
        depth: bucket.depth,
        parentId: bucket.parent === null ? null : hashOf(bucket.parent.bucket),
      });
    }
    return report;
  };

  const leaseOf = (entry: Entry): ExitLease => ({
    exitId: entry.exit.id,
    server: entry.bucket.relayHost,
    ip: entry.exit.ip,
    country: entry.exit.countryIso || "US",
    asn: String(entry.exit.asn.asn),
    city: entry.exit.city,
    state: entry.exit.location.region,
    socksUrl: entry.exit.socksUrl,
    localPort: entry.exit.localPort,
  });

  const failure = (): PoolUnavailableError => {
    if (lastFailure === null) {
      return new PoolUnavailableError(
        "not-ready",
        started ? "no exit became ready in time" : "the pool has not started",
      );
    }
    const reason = publishable(lastFailure.reason);
    return new PoolUnavailableError(reason, `${REASON_TEXT[reason]}: ${lastFailure.message}`);
  };

  /** A decision, written where the runner's log will keep it. Never throws. */
  function note(line: string): void {
    try {
      trace(oneLine(line));
    } catch {
      // A logger is a witness, never a participant: a broken one cannot stop a refill.
    }
  }

  /** The account's own spend, so a parked pool names what it cost. */
  function spentText(): string {
    const account = buckets[0]?.session.snapshot().account;
    const used = account?.changesUsed ?? null;
    const limit = account?.changesLimit ?? null;
    const changes =
      used === null
        ? "the account has not reported its usage"
        : limit === null || limit < 0
          ? `the account reports ${used} change(s) spent`
          : `the account reports ${used} of ${limit} change(s) spent`;
    return `${changes}, ${refills} refill(s) attempted`;
  }

  /**
   * The one way to stop on purpose: the flag, the cause and the refusal it rests
   * on are set together, so `/health` can never read `parked` without a reason.
   */
  function park(cause: "quota" | "hard", refusal: { reason: ExitFailureReason; message: string }): void {
    parked = true;
    parkedFor = cause;
    lastFailure = refusal;
    note(`parked for=${cause} reason=${refusal.reason} after ${refills} refill(s): ${refusal.message}`);
    if (cause === "quota") watchForReset();
  }

  /**
   * Whether the pool is merely waiting or actually stuck. Two shapes park it:
   *
   * 1. Every bucket is spent and no exit is owned, so a child bucket can never
   *    be opened through a ready exit and no refill can ever start. This is the
   *    shape a real run froze in: `ready: 0, parked: false, lastError: null`
   *    while the gate waited its full three minutes.
   * 2. `POOL_NO_PROGRESS_REFILLS` refills in a row produced no accepted exit.
   *    Thin supply still gets its retries; eight refusals with nothing to show
   *    is a relay that is not going to answer, and it must say so.
   *
   * An unparked pool with zero ready exits is between refills by definition, so
   * this runs before every attempt: there is no window where a stall is neither
   * parked nor carrying its refusal.
   */
  function guardStall(): void {
    if (closed || parked || readyCount() > 0) return;
    const refusal = lastFailure;
    const spendable = buckets.some((bucket) => !bucket.exhausted);
    if (!spendable && entries.size === 0) {
      park("quota", {
        reason:
          refusal !== null && (refusal.reason === "limit" || refusal.reason === "not-entitled")
            ? refusal.reason
            : "limit",
        message: oneLine(
          `no exit became ready and no bucket can spend: ${spentText()}; ` +
            `the relay said: ${refusal === null ? "nothing was refused" : refusal.message}`,
        ),
      });
      return;
    }
    if (refillsWithoutExit >= noProgressRefills) {
      park("hard", {
        reason: refusal === null ? "no-change" : refusal.reason,
        message: oneLine(
          `no exit was accepted in ${refillsWithoutExit} refill(s) in a row: ${spentText()}; ` +
            `the relay said: ${refusal === null ? "nothing was refused" : refusal.message}`,
        ),
      });
    }
  }

  function takeWaiter(entry: Entry): void {
    entry.leased = true;
    const waiter = waiters.shift();
    if (waiter === undefined) {
      entry.leased = false;
      return;
    }
    if (waiter.timer !== null) clearTimeout(waiter.timer);
    lastLeased = entry.exit.id;
    waiter.resolve(leaseOf(entry));
  }

  function notify(): void {
    for (;;) {
      if (waiters.length === 0) return;
      const entry = idle();
      if (entry === undefined) return;
      takeWaiter(entry);
    }
  }

  /** Close idle exits above the effective target (one) so a burst drains back. */
  function trim(): void {
    if (entries.size <= target) return;
    // An exit a child bucket was opened through is a parent: closing it would
    // close that bucket's session and every exit nested behind it. Trimming must
    // never drop the last link of a live bucket.
    for (const entry of [...entries.values()]) {
      if (entries.size <= target) return;
      if (entry.leased || isLink(entry)) continue;
      entries.delete(entry.exit.id);
      track(entry.exit);
    }
  }

  /** Dial a child session from the exit it is opened over, or directly as root. */
  const linkOf = (parent: Entry | null): BucketLink | null => {
    if (parent === null) return null;
    return {
      relayHost: parent.bucket.relayHost,
      exitIp: parent.exit.ip,
      exitPort: parent.exit.port,
      dial: parent.dialer,
    };
  };

  async function openChild(): Promise<Bucket | null> {
    const factory = options.openSession;
    if (factory === undefined) return null;

    // A child is metered by the address the relay sees: the parent exit's. Any
    // ready exit can carry one, including a parent that already carries others —
    // the probe's siblings shape is four child sessions over one root exit.
    let parent: Entry | undefined;
    for (const entry of entries.values()) {
      if (entry.leased || entry.exit.state !== "ready") continue;
      parent = entry;
      break;
    }
    if (parent === undefined) return null;

    try {
      const session = await factory(linkOf(parent));
      if (closed) {
        session.stop?.();
        return null;
      }
      const bucket: Bucket = {
        depth: parent.bucket.depth + 1,
        session,
        relayHost: session.snapshot().host || options.relayHost,
        parent,
        dialBase: parent.dialer,
        consecutive: 0,
        silences: 0,
        exhausted: false,
        watermark: watermarkOf(session),
      };
      buckets.push(bucket);
      return bucket;
    } catch (error) {
      const detail = describe(error);
      lastFailure = {
        reason: silent(detail.reason) ? "relay-silent" : detail.reason,
        message: `the child bucket could not be opened: ${detail.message}`,
      };
      return null;
    }
  }

  /**
   * Whether a bucket already owns a live exit. One session holds exactly one: a
   * second `CHANGE_IP_COUNTRY_CITY` inside it kills the first exit's tunnel port,
   * so a bucket that holds an exit may not spend. Growth is a new session.
   */
  const holdsLiveExit = (bucket: Bucket): boolean =>
    [...entries.values()].some((entry) => entry.bucket === bucket);

  /**
   * Which bucket may spend next: the deepest one that holds no exit yet, a
   * cooldown, a child session, or nothing. A pool short of its target grows by
   * opening a child session through a ready parent — not by spending a second
   * change inside a session that is already serving an exit.
   */
  async function pickBucket(): Promise<BucketPick> {
    let open: Bucket | undefined;
    for (const bucket of buckets) {
      if (bucket.exhausted || holdsLiveExit(bucket)) continue;
      if (open === undefined || bucket.depth > open.depth) open = bucket;
    }
    if (open !== undefined) {
      if (open.consecutive < paceBurst) return { kind: "spend", bucket: open };
      return { kind: "cool", bucket: open };
    }
    // No bucket may spend. Grow the tree while the budget allows, or stop loudly.
    if (options.openSession === undefined) return { kind: "quota" };
    if (!linksOpen()) return { kind: "quota" };
    const child = await openChild();
    if (child !== null) return { kind: "spend", bucket: child };
    // Budget remains but no ready exit could carry a child right now: wait for one.
    return { kind: "wait" };
  }

  /** Whether the tree may still grow: the depth budget and a factory both allow it. */
  function linksOpen(): boolean {
    if (options.openSession === undefined || buckets.length === 0) return false;
    const deepest = buckets.reduce((at, bucket) => Math.max(at, bucket.depth), -1);
    return deepest + 1 <= depth;
  }

  /**
   * One refill, and the line that records what it decided. The counter the stall
   * rule reads moves with the outcome, so only an accepted exit resets it.
   */
  async function fillOne(bucket: Bucket): Promise<FillOutcome> {
    const outcome = await attemptFill(bucket);
    refillsWithoutExit = outcome === "created" ? 0 : refillsWithoutExit + 1;
    const refusal =
      outcome === "created" || lastFailure === null
        ? ""
        : ` reason=${lastFailure.reason} message="${oneLine(lastFailure.message)}"`;
    note(
      `refill #${refills} depth=${bucket.depth} outcome=${outcome}${refusal}` +
        ` entries=${entries.size} ready=${readyCount()}`,
    );
    return outcome;
  }

  async function attemptFill(bucket: Bucket): Promise<FillOutcome> {
    refills += 1;
    bucket.consecutive += 1;
    let exit: TuxlerExit;
    try {
      exit = await openUsExit({
        session: bucket.session,
        relayHost: bucket.relayHost,
        entryHost,
        lookup: options.lookup,
        resolveEndpoint: options.resolveEndpoint,
        dial: bucket.dialBase,
        ...(options.proxy === undefined ? {} : { proxy: options.proxy }),
        changeTimeoutMs,
        log: options.log,
      });
    } catch (error) {
      const detail = describe(error);
      lastFailure = detail;
      if (detail.reason === "limit" || detail.reason === "not-entitled") {
        // The address has nothing left. The next pick opens a child, or stops.
        bucket.exhausted = true;
        note(
          `bucket depth=${bucket.depth} exhausted: ${detail.reason}: ${detail.message} (${spentText()})`,
        );
        return "retry";
      }
      if (silent(detail.reason)) {
        return (await reconnect(bucket, detail)) ? "retry" : "stop";
      }
      if (systemic(detail.reason)) {
        // The classifier, the listener or the reply shape is broken, so the next
        // change would be spent on the same rejection. Park the pool and surface
        // the reason instead: a live run burned eight changes in ninety seconds
        // because a failing ASN lookup retried like thin supply does.
        park("hard", detail);
        return "stop";
      }
      return "retry";
    }
    if (closed) {
      await exit.close();
      return "stop";
    }
    if (entries.has(exit.id)) {
      // The relay answered with an exit the pool already serves; a second
      // listener on it would be a duplicate, not a new exit.
      await exit.close();
      lastFailure = { reason: "no-change", message: "the relay offered an exit the pool holds" };
      return "retry";
    }
    const entry: Entry = {
      exit,
      bucket,
      leased: false,
      strikes: 0,
      dialer: exitTunnelDialer({
        relayHosts: [bucket.relayHost, entryHost],
        exitPort: exit.port,
        resolve: options.resolveEndpoint,
        ...(options.proxy === undefined ? {} : { proxy: options.proxy }),
        dial: bucket.dialBase,
        // No data channel here: this dialer opens a child session's control socket,
        // which is held for that session's whole life — lending it the one channel
        // would starve every click behind it.
        label: exit.id,
        log: trace,
      }),
    };
    entries.set(exit.id, entry);
    // Only a pool that is actually at its target is healthy enough to forget the
    // last refusal. Clearing this on every insert let a pool lose its exits and
    // then stop refilling with a null `lastError`, which reads as "nothing wrong".
    if (entries.size >= target) lastFailure = null;
    bucket.silences = 0;
    bucket.watermark = watermarkOf(bucket.session);
    if (exit.lastOfBucket) {
      bucket.exhausted = true;
      note(`bucket depth=${bucket.depth} exhausted: the last change was its last (${spentText()})`);
    }
    notify();
    return "created";
  }

  /**
   * A session that stopped answering is the relay's silence, not thin supply:
   * close it and dial a replacement through the same parent, so the bucket keeps
   * its address and the depth budget is not spent on a failure.
   */
  async function reconnect(
    bucket: Bucket,
    detail: { reason: ExitFailureReason; message: string },
  ): Promise<boolean> {
    reconnects += 1;
    bucket.silences += 1;
    lastReconnect = {
      at: new Date().toISOString(),
      depth: bucket.depth,
      reason: publishable(detail.reason),
    };
    note(
      `reconnect #${reconnects} depth=${bucket.depth} reason=${publishable(detail.reason)}: ${detail.message}`,
    );
    bucket.session.stop?.();
    if (options.openSession === undefined || bucket.silences > MAX_RECONNECTS_IN_A_ROW) {
      park("hard", detail);
      return false;
    }
    try {
      const session = await options.openSession(linkOf(bucket.parent));
      if (closed) {
        session.stop?.();
        return false;
      }
      bucket.session = session;
      bucket.relayHost = session.snapshot().host || bucket.relayHost;
      bucket.consecutive = 0;
      bucket.watermark = watermarkOf(session);
      lastFailure = detail;
      return true;
    } catch (error) {
      // A failed reconnect is still a silence: it must never read as no supply.
      const again = describe(error);
      park("hard", {
        reason: detail.reason,
        message: `${detail.message}; reconnect failed: ${again.message}`,
      });
      return false;
    }
  }

  async function pump(): Promise<void> {
    if (pumping || closed) return;
    pumping = true;
    try {
      while (!closed && !parked && entries.size < max && readyCount() < target) {
        guardStall();
        if (parked) break;
        const pick = await pickBucket();
        if (pick.kind === "quota") {
          park("quota", {
            reason: "limit",
            message:
              depth === 0
                ? "the change bucket is spent and no child bucket is configured"
                : `the change bucket tree is spent at depth ${depth}`,
          });
          break;
        }
        if (pick.kind === "wait") {
          if (await pause(retryDelayMs)) break;
          continue;
        }
        if (pick.kind === "cool") {
          // At most `paceBurst` changes in a row: the session cools down, and its
          // burst allowance is whole again afterwards.
          if (await pause(paceCooldownMs)) break;
          pick.bucket.consecutive = 0;
          continue;
        }
        const outcome = await fillOne(pick.bucket);
        if (outcome === "stop") break;
        if (outcome === "retry") {
          if (await pause(retryDelayMs)) break;
        }
      }
    } finally {
      pumping = false;
    }
  }

  /** Waits out a delay; `true` when the close signal cut it short. */
  async function pause(ms: number): Promise<boolean> {
    if (closed) return true;
    if (ms <= 0) return false;
    const which = await Promise.race([
      delay(ms).then(() => "delay" as const),
      closeSignal.then(() => "closed" as const),
    ]);
    return which === "closed" || closed;
  }

  /** One pump at a time; `settled()` waits for the run in flight. */
  function kick(): void {
    if (running !== null || closed) return;
    running = pump().finally(() => {
      running = null;
    });
  }

  const settled = async (): Promise<void> => {
    while (running !== null) await running;
  };

  /** A refill is gate-blocked while at least `refillBelow` exits are ready. */
  function evaluate(force = false): void {
    if (closed || parked) return;
    if (entries.size >= max) return;
    if (!force && readyCount() >= refillBelow) return;
    kick();
  }

  /**
   * `RESET_INFO` (and an `ACCOUNT_INFO` whose usage fell) is the only evidence a
   * spent bucket has been restored. Nothing else may re-arm it: a reset is the
   * relay's own statement, not a guess from elapsed time.
   */
  function resetSeen(): boolean {
    const root = buckets[0];
    if (root === undefined) return false;
    const account = root.session.snapshot().account;
    if (
      account.resetAt !== null &&
      root.watermark.resetAt !== null &&
      account.resetAt !== root.watermark.resetAt
    ) {
      return true;
    }
    return (
      account.changesUsed !== null &&
      root.watermark.used !== null &&
      account.changesUsed < root.watermark.used
    );
  }

  function stopWatch(): void {
    if (watch === null) return;
    clearInterval(watch);
    watch = null;
  }

  /** Only a quota park is worth watching: a hard failure will not cure itself. */
  function watchForReset(): void {
    if (watch !== null || closed) return;
    const timer = setInterval(() => {
      if (closed || !parked || parkedFor !== "quota") {
        stopWatch();
        return;
      }
      if (!resetSeen()) return;
      stopWatch();
      for (const bucket of buckets) {
        bucket.exhausted = false;
        bucket.consecutive = 0;
        bucket.watermark = watermarkOf(bucket.session);
      }
      parked = false;
      parkedFor = null;
      lastFailure = null;
      evaluate();
    }, resetPollMs);
    (timer as unknown as { unref?: () => void }).unref?.();
    watch = timer;
  }

  const rootSession = options.session;
  buckets.push({
    depth: 0,
    session: rootSession,
    relayHost: options.relayHost,
    parent: null,
    dialBase: options.dial,
    consecutive: 0,
    silences: 0,
    exhausted: false,
    watermark: watermarkOf(rootSession),
  });

  return {
    start: () => {
      if (closed || started) return;
      started = true;
      evaluate(true);
    },

    snapshot: (): PoolSnapshot => ({
      target,
      refillBelow,
      max,
      liveExitLimit: max,
      depth,
      ready: readyCount(),
      total: entries.size,
      exits: [...entries.values()].map((entry) => ({
        exitId: entry.exit.id,
        ip: entry.exit.ip,
        port: entry.exit.port,
        country: entry.exit.countryIso || "US",
        state: entry.exit.location.region,
        city: entry.exit.city,
        asn: String(entry.exit.asn.asn),
        localPort: entry.exit.localPort,
        socksUrl: entry.exit.socksUrl,
        status: entry.leased ? "leased" : "ready",
        strikes: entry.strikes,
        requests: entry.exit.requests,
      })),
      buckets: reportBuckets(),
      refills,
      reconnects,
      lastReconnect,
      lastError: lastFailure === null ? null : { ...lastFailure },
      parked,
      parkedFor,
    }),

    health: (): HealthPool => {
      const exits = [...entries.values()]
        .filter((entry) => !entry.leased && entry.exit.state === "ready")
        .map((entry) => ({
          exitId: entry.exit.id,
          ip: entry.exit.ip,
          port: entry.exit.port,
          country: entry.exit.countryIso || "US",
          asn: String(entry.exit.asn.asn),
          city: entry.exit.city,
          state: entry.exit.location.region,
        }));
      return {
        ready: readyCount(),
        exits,
        liveExitLimit: max,
        buckets: reportBuckets(),
        refills,
        reconnects,
        lastReconnect,
        // The pool's own verdict, not only the session's: a pool that stopped on
        // purpose must say so on `/health`, and a refusal must never be dropped
        // here — that is how a run reported `ready: 0, parked: false` while the
        // account was out of changes.
        lastError: lastFailure === null ? null : { ...lastFailure },
        parked,
        parkedFor,
      };
    },

    acquire: (acquireOptions = {}): Promise<ExitLease> => {
      if (closed) {
        return Promise.reject(new PoolUnavailableError("not-ready", "the pool is closed"));
      }
      // Leases are serialized by capacity, not by a lock: a lease takes an idle
      // exit and the pool refills only up to its target, so an outstanding lease
      // leaves no idle entry and a second caller joins the waiter queue below.
      // Handing out the same port to two Clicks would mean the next change retires
      // the exit under the first.
      const entry = idle();
      if (entry !== undefined) {
        entry.leased = true;
        lastLeased = entry.exit.id;
        evaluate();
        return Promise.resolve(leaseOf(entry));
      }
      const waitMs = acquireOptions.waitMs ?? acquireWaitMs;
      if (!(waitMs > 0)) return Promise.reject(failure());
      return new Promise<ExitLease>((resolve, reject) => {
        const waiter: Waiter = { resolve, reject, timer: null };
        waiter.timer = setTimeout(() => {
          const at = waiters.indexOf(waiter);
          if (at !== -1) waiters.splice(at, 1);
          reject(failure());
        }, waitMs);
        waiters.push(waiter);
      });
    },

    release: async (exitId, outcome): Promise<void> => {
      const entry = entries.get(exitId);
      if (entry === undefined) {
        throw new Error(`the pool does not hold exit ${exitId}`);
      }
      if (isLink(entry)) {
        // Refused, and in the pool's own typed shape: a child session dials the
        // relay through this exit, so releasing it would tear down the tunnel
        // under a child that both reports still call ready.
        throw new PoolUnavailableError(
          "not-ready",
          `exit ${exitId} carries a child session and is never released`,
        );
      }
      entry.leased = false;
      entry.strikes = outcome === "good" ? 0 : entry.strikes + 1;
      // A good release gives the exit back exactly as it was — no `CHANGE_IP` is
      // sent, so the port is still alive and no change is spent. One strike also
      // keeps the exit: the failure may have been the click, not the exit.
      if (outcome === "good" || entry.strikes < 2) {
        trim();
        notify();
        return;
      }
      // The second strike retires the exit: the session must re-change, and that
      // change is what closes this exit's tunnel port. The death is replaced at
      // once, at the cost of that one change, rather than leaving a Click short.
      entries.delete(exitId);
      await entry.exit.close();
      evaluate(true);
    },

    restart: async (): Promise<void> => {
      parked = true;
      await settled();
      stopWatch();
      const owned = [...entries.values()];
      entries.clear();
      for (const entry of owned) entry.leased = false;
      lastFailure = null;
      refillsWithoutExit = 0;
      await Promise.all(owned.map((entry) => entry.exit.close()));
      await Promise.all([...closing]);
      for (const bucket of buckets.slice(1)) bucket.session.stop?.();
      const root = buckets[0];
      buckets.length = 0;
      buckets.push({
        ...root,
        depth: 0,
        parent: null,
        dialBase: options.dial,
        consecutive: 0,
        silences: 0,
        exhausted: false,
        watermark: watermarkOf(root.session),
      });
      if (closed) return;
      parked = false;
      parkedFor = null;
      started = true;
      kick();
    },

    close: async (): Promise<void> => {
      if (closed) return;
      closed = true;
      parked = true;
      stopWatch();
      signalClose();
      const waiting = waiters.splice(0);
      for (const waiter of waiting) {
        if (waiter.timer !== null) clearTimeout(waiter.timer);
        waiter.reject(new PoolUnavailableError("not-ready", "the pool is closed"));
      }
      await settled();
      const owned = [...entries.values()];
      entries.clear();
      await Promise.all(owned.map((entry) => entry.exit.close()));
      await Promise.all([...closing]);
      for (const bucket of buckets.slice(1)) bucket.session.stop?.();
    },
  };
}

/** A pool that is already filling, for a caller that has a live session. */
export function startExitPool(options: ExitPoolOptions): ExitPool {
  const pool = createExitPool(options);
  pool.start();
  return pool;
}
