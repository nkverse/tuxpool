/**
 * What the relay says about *this* egress IP's bucket.
 *
 * A bucket is `(account, client egress IP)`. So a login is enough to answer the
 * question the recycler cares about: has this runner's address already spent its
 * allowance today? `changesUsed > 0` means yes — recycle, because a second runner
 * on the same address inherits a spent bucket, not a fresh one.
 *
 * Logging in spends no change, so this check is free.
 *
 * The account figures do not arrive with `LOGIN_FINISHED`: they follow it as
 * `RECEIVED_ACCOUNT_INFO`, `ACCOUNT_INFO`, `LIMITS_INFO` and `YOUR_IP`, and a live
 * handshake alone was measured at ~1.7 s (docs/measurements.md §1). A fixed sleep
 * therefore raced the relay: two live runner slots read `egress ip ? · tier
 * unknown · used ?/?` because the window closed before the frames landed. This
 * file waits for the frames themselves and, when they never come, raises
 * `BucketUnreadableError` instead of handing back an all-null bucket that a caller
 * would mistake for a fresh one.
 */
import { TuxlerSessionError, startSession, type SessionSnapshot } from "./tuxler/control.ts";
import type { ProxyConfig } from "./tuxler/proxy.ts";

export interface BucketState {
  /** The address the relay sees this client from — not the machine's LAN IP. */
  clientIp: string | null;
  changesUsed: number | null;
  changesLimit: number | null;
  premium: boolean | null;
  resetAt: string | null;
  tier: string;
}

export interface BucketOptions {
  email: string;
  password: string;
  relayHost?: string;
  /** Dial Tuxler through this proxy instead of the runner's own egress. */
  proxy?: ProxyConfig;
  /** How long to wait for the account frames before failing closed. */
  waitMs?: number;
}

/**
 * The relay never reported a complete bucket. This is a hard stop: a caller must
 * not treat an unread bucket as a fresh one, because spending against an unknown
 * allowance is exactly the unbounded spend the pool must never do.
 */
export class BucketUnreadableError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "BucketUnreadableError";
  }
}

/** The all-null bucket a caller reports when it could not read one at all. */
export function emptyBucketState(): BucketState {
  return {
    clientIp: null,
    changesUsed: null,
    changesLimit: null,
    premium: null,
    resetAt: null,
    tier: "unknown",
  };
}

const DEFAULT_BUCKET_WAIT_MS = 15_000;
/** How often the snapshot is re-read while waiting for the account frames. */
const POLL_MS = 50;

/** What `readBucketFromSession` needs: a live snapshot, nothing else. */
export interface BucketSnapshotSource {
  snapshot(): SessionSnapshot;
}

function toBucket(snapshot: SessionSnapshot): BucketState {
  return {
    clientIp: snapshot.clientIp,
    changesUsed: snapshot.account.changesUsed,
    changesLimit: snapshot.account.changesLimit,
    premium: snapshot.account.premium,
    resetAt: snapshot.account.resetAt,
    tier: snapshot.account.tier,
  };
}

/**
 * Wait until the session has reported `clientIp`, `changesUsed` and
 * `changesLimit`, then return them. Throws `BucketUnreadableError` when the
 * session dies or the deadline passes first — never a silently incomplete bucket.
 */
export async function readBucketFromSession(
  session: BucketSnapshotSource,
  waitMs = DEFAULT_BUCKET_WAIT_MS,
): Promise<BucketState> {
  const deadline = Date.now() + Math.max(0, waitMs);
  for (;;) {
    const snapshot = session.snapshot();
    // A hosting ban is a named refusal, not an unreadable bucket: the runner
    // must stop without spending a change, not recycle onto another banned VM.
    if (snapshot.failure?.reason === "hosting-banned") {
      throw new TuxlerSessionError("hosting-banned", snapshot.failure.message);
    }
    if (
      snapshot.clientIp !== null &&
      snapshot.account.changesUsed !== null &&
      snapshot.account.changesLimit !== null
    ) {
      return toBucket(snapshot);
    }
    if (snapshot.state !== "connected") {
      throw new BucketUnreadableError(
        `the relay session ended (${snapshot.state}) before it reported a bucket: ` +
          `${snapshot.failure?.message ?? "no reason given"}`,
      );
    }
    if (Date.now() >= deadline) {
      const frames = snapshot.frames.length === 0 ? "none" : snapshot.frames.join(", ");
      throw new BucketUnreadableError(
        `the relay reported no bucket within ${waitMs} ms ` +
          `(frames seen: ${frames}; silent for ${snapshot.silentForMs ?? "?"} ms)`,
      );
    }
    await new Promise((resolve) => setTimeout(resolve, POLL_MS));
  }
}

export async function readBucket(options: BucketOptions): Promise<BucketState> {
  const session = await startSession({
    host: options.relayHost ?? "server1.ipsharkk.com",
    port: 29_990,
    email: options.email,
    password: options.password,
    ...(options.proxy === undefined ? {} : { proxy: options.proxy }),
  });

  try {
    return await readBucketFromSession(session, options.waitMs ?? DEFAULT_BUCKET_WAIT_MS);
  } finally {
    session.stop();
  }
}

/**
 * True when this egress IP must not be used again today.
 *
 * Fails closed: an unread `changesUsed` is spent, not fresh. Before this, a null
 * bucket was treated as free and a slot spent 13 changes with a null limit — the
 * exact spend the recycler exists to prevent.
 *
 * With `allowPartiallySpentBucket` on, a metered bucket may start while its
 * remaining allowance (`changesLimit - changesUsed`) is known positive. Unknown
 * used or limit values and zero remaining still refuse; an unmetered bucket keeps
 * the untouched-entry condition.
 */
export function isSpent(bucket: BucketState, allowPartiallySpentBucket = false): boolean {
  if (bucket.changesUsed === null) return true;
  if (!allowPartiallySpentBucket) return bucket.changesUsed > 0;
  if (!Number.isFinite(bucket.changesUsed) || bucket.changesUsed < 0) return true;
  const limit = bucket.changesLimit;
  // A null or negative limit is the relay's unmetered account: keep untouched-only.
  if (limit === null || limit < 0) return bucket.changesUsed > 0;
  if (!Number.isFinite(limit)) return true;
  return !(limit - bucket.changesUsed > 0);
}
