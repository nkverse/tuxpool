/**
 * Cloudflare Worker entry for the pool.
 *
 * The route, auth, CORS, security header and Cockpit fallback logic lives in
 * `handler.ts` so the self-hosted Node server reuses it unchanged. This file
 * only binds the Cloudflare `Env` bindings to that shared edge.
 */
import { handleEdgeRequest } from "./handler.ts";
import type { PoolEnv } from "./pool-object.ts";

export interface Env extends PoolEnv {
  /**
   * Signs consumer, runner and operator tickets, including the UI session
   * cookie. There is no fallback: a blank value refuses to mint or verify any.
   */
  TICKET_SECRET?: string;
  /**
   * The consumer's standing credential. It may mint only a `consumer` ticket:
   * it can read snapshots and take Leases, never command Slots or change config.
   */
  CONSUMER_TOKEN?: string;
  /** The built cockpit (`web/dist`), served as a single-page application. */
  ASSETS: Fetcher;
}

export { PoolObject } from "./pool-object.ts";

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    return handleEdgeRequest(request, env, {
      pool: {
        fetch: (forwarded) =>
          env.POOL.get(env.POOL.idFromName("pool")).fetch(forwarded),
      },
      assets: env.ASSETS,
    });
  },
};
