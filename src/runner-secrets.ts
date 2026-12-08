/**
 * The runner's two Pool credentials.
 *
 * They are separate secrets with separate jobs: the pool token authenticates the
 * runner to the Pool, and the lease secret signs and verifies Lease tokens in the
 * Slot's Gateway. Reading one into the other's slot is exactly the fallback the
 * secret separation removed, so an unset value stays empty and the caller fails
 * closed.
 */

export const POOL_TOKEN_ENV = "TUXPOOL_POOL_TOKEN";
export const LEASE_SECRET_ENV = "TUXPOOL_LEASE_SECRET";

export interface RunnerSecrets {
  /** The runner and operator bearer. Blank means no Pool connection. */
  poolToken: string;
  /** The Lease HMAC key. Blank means the Gateway serves nothing. */
  leaseSecret: string;
}

export function readRunnerSecrets(
  env: Record<string, string | undefined> = process.env,
): RunnerSecrets {
  return {
    poolToken: (env[POOL_TOKEN_ENV] ?? "").trim(),
    leaseSecret: (env[LEASE_SECRET_ENV] ?? "").trim(),
  };
}
