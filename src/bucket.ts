/**
 * What the relay says about *this* egress IP's bucket.
 *
 * A bucket is `(account, client egress IP)`. So a login is enough to answer the
 * question the recycler cares about: has this runner's address already spent its
 * allowance today? `changesUsed > 0` means yes — recycle, because a second runner
 * on the same address inherits a spent bucket, not a fresh one.
 *
 * Logging in spends no change, so this check is free.
 */
import { startSession } from "./tuxler/control.ts";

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
  /** Time to let the account frames arrive before reading the snapshot. */
  waitMs?: number;
}

export async function readBucket(options: BucketOptions): Promise<BucketState> {
  const session = await startSession({
    host: options.relayHost ?? "server1.ipsharkk.com",
    port: 29_990,
    email: options.email,
    password: options.password,
  });

  try {
    await new Promise((resolve) => setTimeout(resolve, options.waitMs ?? 2_500));
    const snapshot = session.snapshot();
    return {
      clientIp: snapshot.clientIp,
      changesUsed: snapshot.account.changesUsed,
      changesLimit: snapshot.account.changesLimit,
      premium: snapshot.account.premium,
      resetAt: snapshot.account.resetAt,
      tier: snapshot.account.tier,
    };
  } finally {
    session.stop();
  }
}

/** True when this egress IP has already spent changes since the last reset. */
export function isSpent(bucket: BucketState): boolean {
  return bucket.changesUsed !== null && bucket.changesUsed > 0;
}
