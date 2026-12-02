/**
 * The pool's operator-configured sizes, read once when the client starts.
 *
 * Three numbers reach the client this way:
 *
 *   - `TUXLER_POOL_TARGET` (default 5, 3–8) — the size the pool fills to. It is
 *     the console's saved `proxy_pool_target`, carried on the dispatch and
 *     mapped to this variable by `browser-check.yml`.
 *   - `TUXLER_POOL_DEPTH` (default 3, 0–3) — how many child buckets deep the
 *     refill tree may grow. `0` means the root bucket only, so no child is ever
 *     dialled. It is a client-side setting, not a dispatch input: a change costs
 *     changes, and the operator turns the budget down on the runner.
 *   - `TUXLER_POOL_SESSIONS` (default 1, 1–8) — the session budget. One session
 *     owns exactly one live exit, so this is the pool's live-exit ceiling: at one
 *     the pool is the measured single-session pool, and at five a requested five
 *     is held as five. The target, maximum and refill threshold are bounded by
 *     it rather than by the per-session law.
 *
 * All are validated rather than clamped. A pool that silently becomes five
 * because the card said eleven would be a setting that does not reach the
 * client, which is exactly the failure this module exists to end.
 */
import { POOL_DEPTH, POOL_SESSIONS } from "./pool";

// Ported from the console's `@/lib/email/proxy-policy`, which tuxpool does not
// carry. The values are the console card's bounds, unchanged.
const PROXY_POOL_MIN = 3;
const PROXY_POOL_MAX = 8;
const PROXY_POOL_TARGET_DEFAULT = 5;

export const POOL_TARGET_ENV = "TUXLER_POOL_TARGET";
export const POOL_DEPTH_ENV = "TUXLER_POOL_DEPTH";
export const POOL_SESSIONS_ENV = "TUXLER_POOL_SESSIONS";

/** A configuration value the client refuses to start with. */
export class PoolConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "PoolConfigError";
  }
}

export interface PoolConfig {
  readonly target: number;
  readonly depth: number;
  readonly sessions: number;
}

function readInteger(raw: string | undefined, name: string, fallback: number): number {
  if (raw === undefined || raw.trim() === "") return fallback;
  const text = raw.trim();
  if (!/^\d+$/.test(text)) {
    throw new PoolConfigError(`${name} must be a whole number, got ${JSON.stringify(raw)}`);
  }
  return Number(text);
}

/**
 * The pool's three sizes from the environment, or a refusal naming the variable.
 * An unset or blank variable is the default; anything outside its range is an
 * error, never a quiet substitution.
 */
export function poolConfigFromEnv(
  env: Record<string, string | undefined> = process.env,
): PoolConfig {
  const target = readInteger(env[POOL_TARGET_ENV], POOL_TARGET_ENV, PROXY_POOL_TARGET_DEFAULT);
  if (target < PROXY_POOL_MIN || target > PROXY_POOL_MAX) {
    throw new PoolConfigError(
      `${POOL_TARGET_ENV} must be from ${PROXY_POOL_MIN} to ${PROXY_POOL_MAX}, got ${target}`,
    );
  }

  const depth = readInteger(env[POOL_DEPTH_ENV], POOL_DEPTH_ENV, POOL_DEPTH);
  if (depth < 0 || depth > POOL_DEPTH) {
    throw new PoolConfigError(
      `${POOL_DEPTH_ENV} must be from 0 (no child buckets) to ${POOL_DEPTH}, got ${depth}`,
    );
  }

  const sessions = readInteger(env[POOL_SESSIONS_ENV], POOL_SESSIONS_ENV, POOL_SESSIONS);
  if (sessions < POOL_SESSIONS || sessions > PROXY_POOL_MAX) {
    throw new PoolConfigError(
      `${POOL_SESSIONS_ENV} must be from ${POOL_SESSIONS} (one session) to ${PROXY_POOL_MAX}, got ${sessions}`,
    );
  }

  return { target, depth, sessions };
}
