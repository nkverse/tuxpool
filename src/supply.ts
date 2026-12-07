/**
 * Supply state per paying Bucket.
 *
 * A Bucket is `(account, egress IP)`, and the relay meters Changes against it.
 * This tracker answers the three questions a refiller needs, per Bucket:
 *
 *   - may this Bucket spend a Change now (`canSpend`)?
 *   - is it `filling`, `saturated` or `exhausted` (`state`)?
 *   - when did it last issue, last produce, and how many metered purchases were
 *     empty (`lastIssued`, `lastProductiveAt`, `meteredEmpty`, `emptyChanges`)?
 *
 * `docs/measurements.md` §13 is the reason the strike is a **metered** empty
 * Change and not a duplicate reply: a fresh Root returned 10 distinct IPs for 10
 * metered Changes, while every "repeat" was the exit the previous buy had just
 * delivered and moved the Bucket counter by nothing. Counting those repeats
 * would have saturated a healthy Bucket on its third buy, so repeats are left to
 * pacing (see `paceDelayMs`) and never reach this tracker as strikes.
 *
 * Both tuning values live here, once: `DEFAULT_SATURATION_STRIKES` (K) and
 * `DEFAULT_SATURATION_COOLDOWN_MS`.
 */

/** What a Bucket can do right now. */
export type SupplyState = "filling" | "saturated" | "exhausted";

/**
 * The supply key of the home Bucket: it pays for Roots, and its relay reset is
 * the only reset reading a Slot gets. Exit Buckets are keyed by their Root's
 * instance-qualified id, so nothing else can collide with this one.
 */
export const HOME_SUPPLY_KEY = "home";

/** Per-Bucket state, for tests and for a future cockpit view. */
interface SupplyBucketState {
  key: string;
  state: SupplyState;
  /** Consecutive metered purchases that produced no unique live Exit. */
  meteredEmpty: number;
  /** Metered Changes spent across every empty purchase on this Bucket. */
  emptyChanges: number;
  /** Epoch ms until which the Bucket is saturated; `0` when it is not. */
  saturatedUntil: number;
  /** The IP of the last metered Change; a reply that repeats it was unmetered. */
  lastIssuedIp: string | null;
  /** When this Bucket was last asked for a Change (a reserved issue time). */
  lastChangeAt: number | null;
  /** When this Bucket last yielded an accepted exit. */
  lastProductiveAt: number | null;
}

/** Slot-wide supply, aggregated over the Buckets the slot can still reach. */
export interface SupplySummary {
  /**
   * `exhausted` when every reachable Bucket is exhausted, `saturated` when every
   * reachable Bucket is saturated or exhausted, otherwise `filling`.
   */
  state: SupplyState;
  /** The longest consecutive metered-empty streak across the summary's Buckets. */
  meteredEmpty: number;
  /** The metered Changes spent on empty purchases across the summary's Buckets. */
  emptyChanges: number;
  /** The most recent productive purchase, or `null` when none succeeded. */
  lastProductiveAt: number | null;
  buckets: SupplyBucketState[];
}

export interface SupplyOptions {
  /** Consecutive metered empties that saturate a Bucket. Default `3`. */
  strikes?: number;
  /** How long a saturated Bucket waits before it tries again. Default 5 minutes. */
  cooldownMs?: number;
}

/** K: metered-empty purchases that saturate one Bucket. */
export const DEFAULT_SATURATION_STRIKES = 3;

/** How long a saturated Bucket stops spending. Tests pass milliseconds. */
export const DEFAULT_SATURATION_COOLDOWN_MS = 5 * 60_000;

interface Bucket {
  meteredEmpty: number;
  emptyChanges: number;
  saturatedUntil: number;
  /** Cooldowns this Bucket has entered since its last productive purchase. */
  cooldownsUsed: number;
  /** Epoch ms at which the relay's reset clears exhaustion; `0` when not exhausted. */
  exhaustedUntil: number;
  lastIssuedIp: string | null;
  lastChangeAt: number | null;
  lastProductiveAt: number | null;
}

function freshBucket(): Bucket {
  return {
    meteredEmpty: 0,
    emptyChanges: 0,
    saturatedUntil: 0,
    cooldownsUsed: 0,
    exhaustedUntil: 0,
    lastIssuedIp: null,
    lastChangeAt: null,
    lastProductiveAt: null,
  };
}

/** The public view of one Bucket; the one copy of the field shape the summary uses. */
function toState(key: string, bucket: Bucket, now: number): SupplyBucketState {
  return {
    key,
    state: bucketState(bucket, now),
    meteredEmpty: bucket.meteredEmpty,
    emptyChanges: bucket.emptyChanges,
    saturatedUntil: bucket.saturatedUntil,
    lastIssuedIp: bucket.lastIssuedIp,
    lastChangeAt: bucket.lastChangeAt,
    lastProductiveAt: bucket.lastProductiveAt,
  };
}

/** Whether this Bucket is inside a cooldown at `now`: the one spelling of the predicate. */
function coolingDown(bucket: Bucket, now: number): boolean {
  return bucket.saturatedUntil > now;
}

/**
 * `exhausted` outranks `saturated`; a cooldown or an announced reset that elapsed
 * is `filling` again.
 */
function bucketState(bucket: Bucket, now: number): SupplyState {
  if (bucket.exhaustedUntil > now) return "exhausted";
  if (coolingDown(bucket, now)) return "saturated";
  return "filling";
}

/**
 * One instance per slot, shared by every `TreeBuilder` it starts.
 *
 * Sharing is the point: two Children under one Root spend the same Bucket, so
 * their streaks and their quiet clocks must be one number (documents the same
 * measured relay window that `pacingMs` encodes). A per-node tracker would let
 * siblings each spend a Change inside the window and manufacture the duplicate
 * that looks like exhaustion.
 */
export class SupplyTracker {
  readonly strikes: number;
  readonly cooldownMs: number;
  private readonly buckets = new Map<string, Bucket>();
  /** The relay reset that will clear each Bucket's exhaustion, when it reports one. */
  private readonly resets = new Map<string, number>();

  constructor(options: SupplyOptions = {}) {
    this.strikes = Math.max(1, options.strikes ?? DEFAULT_SATURATION_STRIKES);
    this.cooldownMs = Math.max(0, options.cooldownMs ?? DEFAULT_SATURATION_COOLDOWN_MS);
  }

  private bucket(key: string): Bucket {
    let bucket = this.buckets.get(key);
    if (bucket === undefined) {
      bucket = freshBucket();
      this.buckets.set(key, bucket);
    }
    return bucket;
  }

  /** Whether one more Change may be spent on `key` at `now`. */
  canSpend(key: string, now = Date.now()): boolean {
    return this.state(key, now) === "filling";
  }

  /** `exhausted` outranks `saturated`; a cooldown that elapsed is `filling` again. */
  state(key: string, now = Date.now()): SupplyState {
    const bucket = this.buckets.get(key);
    if (bucket === undefined) return "filling";
    return bucketState(bucket, now);
  }

  /**
   * A Change was metered and produced no usable Exit: a duplicate held by a live
   * owner, a registry-shadowed exit, an exit that was dead on probe, or an
   * `incomplete` reply.
   *
   * Crossing `strikes` starts a cooldown, and the cooldown count moves once. A
   * note while a cooldown is already running does not restart or recount it, so
   * the figure answers "how many cooldowns has this Bucket entered", not "how many
   * metered empties did it have".
   */
  noteMeteredEmpty(key: string, now = Date.now()): void {
    const bucket = this.bucket(key);
    bucket.meteredEmpty += 1;
    bucket.emptyChanges += 1;
    if (bucket.meteredEmpty >= this.strikes && !coolingDown(bucket, now)) {
      bucket.saturatedUntil = now + this.cooldownMs;
      bucket.cooldownsUsed += 1;
    }
  }

  /**
   * How many cooldowns `key` has entered since its last productive purchase. A
   * productive purchase ends the episode and resets the figure, so a Bucket that
   * recovered is healthy again; only a saturation that follows without one is a
   * re-saturation.
   */
  cooldownsUsed(key: string): number {
    return this.buckets.get(key)?.cooldownsUsed ?? 0;
  }

  /** Epoch ms at which `key`'s cooldown ends, or `0` when no cooldown is running. */
  cooldownEnd(key: string, now = Date.now()): number {
    const bucket = this.buckets.get(key);
    if (bucket === undefined || !coolingDown(bucket, now)) return 0;
    return bucket.saturatedUntil;
  }

  /**
   * A Change produced a unique live Exit: the streak and the cooldown clear, and
   * the cooldown figure resets because the episode is over. A later saturation is
   * therefore a first one again, not a re-saturation.
   */
  noteProductive(key: string, now = Date.now()): void {
    const bucket = this.bucket(key);
    bucket.meteredEmpty = 0;
    bucket.saturatedUntil = 0;
    bucket.cooldownsUsed = 0;
    bucket.lastProductiveAt = now;
  }

  /**
   * The relay refused the Bucket itself (`limit` with no allowance left,
   * `not-available`, `not-entitled`), or its ledger reached zero: spent is spent.
   * Exhausted is not saturated: no retry is attempted, and a later productive
   * purchase must not silently clear it.
   *
   * `until` is the relay's reset, after which the Bucket fills again. It defaults
   * to the reset this tracker was told about for `key` (`noteResetAt`): the home
   * Bucket gets one, and a Root Bucket has no reading of its own, so it keeps the
   * infinite default and its exhaustion lasts the Slot's life — the next Runner
   * gets a new address.
   */
  noteExhausted(
    key: string,
    until = this.resets.get(key) ?? Number.POSITIVE_INFINITY,
  ): void {
    this.bucket(key).exhaustedUntil = until;
  }

  /**
   * Remember the relay reset that clears `key`'s exhaustion. The home Bucket
   * reports one; a Root Bucket has no reading of its own. Only a finite instant is
   * recorded, so a run without a `RESET_INFO` keeps the infinite default.
   */
  noteResetAt(key: string, until: number): void {
    if (Number.isFinite(until)) this.resets.set(key, until);
  }

  /** The IP of the last metered Change on `key`, used to spot unmetered repeats. */
  lastIssued(key: string): string | null {
    return this.buckets.get(key)?.lastIssuedIp ?? null;
  }

  /** Record the IP a metered Change delivered, before it is validated or claimed. */
  noteIssued(key: string, ip: string): void {
    this.bucket(key).lastIssuedIp = ip;
  }

  /** When `key` was last asked for a Change, or `null` when it never was. */
  lastChangeAt(key: string): number | null {
    return this.buckets.get(key)?.lastChangeAt ?? null;
  }

  /** Record a Change request, so the next one on this Bucket keeps the quiet window. */
  noteChange(key: string, now = Date.now()): void {
    this.bucket(key).lastChangeAt = now;
  }

  /**
   * How long a caller must wait before it may issue another Change on `key`.
   * The clock is the Bucket's, not a node's: siblings serialize on it.
   */
  paceDelayMs(key: string, now: number, pacingMs: number): number {
    const last = this.lastChangeAt(key);
    if (last === null) return 0;
    return Math.max(0, last + pacingMs - now);
  }

  /**
   * Aggregate supply over `keys`, defaulting to every Bucket this slot touched.
   * The caller passes the Buckets it can still reach so a dropped Root's dead
   * Bucket cannot hide a saturated home Bucket.
   */
  summary(now = Date.now(), keys?: Iterable<string>): SupplySummary {
    const selected = [...(keys ?? this.buckets.keys())];
    const buckets = selected.map((key): SupplyBucketState => {
      const bucket = this.buckets.get(key);
      return bucket === undefined ? toState(key, freshBucket(), now) : toState(key, bucket, now);
    });

    const states = buckets.map((bucket) => bucket.state);
    const state: SupplyState =
      states.length === 0
        ? "filling"
        : states.every((candidate) => candidate === "exhausted")
          ? "exhausted"
          : states.every((candidate) => candidate !== "filling")
            ? "saturated"
            : "filling";

    return {
      state,
      meteredEmpty: buckets.reduce(
        (most, bucket) => Math.max(most, bucket.meteredEmpty),
        0,
      ),
      emptyChanges: buckets.reduce((total, bucket) => total + bucket.emptyChanges, 0),
      lastProductiveAt: buckets.reduce<number | null>(
        (latest, bucket) =>
          bucket.lastProductiveAt === null
            ? latest
            : latest === null
              ? bucket.lastProductiveAt
              : Math.max(latest, bucket.lastProductiveAt),
        null,
      ),
      buckets,
    };
  }
}
