/**
 * Cloudflare Worker adapter for the runtime-agnostic Pool core.
 *
 * The Durable Object supplies the runtime: storage for the single `pool`
 * document, the alarm, serialized initialisation through
 * `blockConcurrencyWhile`, and the hibernatable WebSocket set. Every Pool rule
 * lives in `src/pool/core.ts`; this file only binds the Cloudflare types and
 * globals.
 */
import { PoolCore } from "../pool/core.ts";
import type { PoolCoreEnv, PoolCoreOptions } from "../pool/core.ts";
import type { PoolRuntimeAdapter, PoolSocket } from "../pool/runtime.ts";
import { MAX_LEASE_MS } from "./leases.ts";

export { DISPATCH_TIMEOUT_MS, RECONCILE_MS } from "../pool/core.ts";

export interface PoolEnv extends PoolCoreEnv {
  POOL: DurableObjectNamespace;
}

/** Bind the Pool runtime adapter to one Durable Object context. */
function cloudflareRuntime(ctx: DurableObjectState): PoolRuntimeAdapter {
  return {
    storage: {
      getPool: async () => ctx.storage.get("pool"),
      putPool: async (value) => {
        await ctx.storage.put("pool", value);
      },
      getAlarm: async () => ctx.storage.getAlarm(),
      setAlarm: async (at) => {
        await ctx.storage.setAlarm(at);
      },
    },
    runExclusive: (fn) => ctx.blockConcurrencyWhile(fn),
    acceptWebSocket: (socket) => {
      ctx.acceptWebSocket(socket as unknown as WebSocket);
    },
    getWebSockets: () => ctx.getWebSockets() as unknown as PoolSocket[],
    createWebSocketPair: () => {
      const pair = new WebSocketPair();
      return {
        client: pair[0],
        server: pair[1] as unknown as PoolSocket,
      };
    },
    webSocketResponse: (client) =>
      new Response(null, {
        status: 101,
        webSocket: client as WebSocket,
      } as ResponseInit & { webSocket: WebSocket }),
  };
}

export class PoolObject extends PoolCore implements DurableObject {
  constructor(
    ctx: DurableObjectState,
    env: PoolEnv,
    leaseMaxMs: number = MAX_LEASE_MS,
    options: PoolCoreOptions = {},
  ) {
    super(cloudflareRuntime(ctx), env, leaseMaxMs, options);
  }

  override async webSocketMessage(
    ws: WebSocket,
    message: string | ArrayBuffer,
  ): Promise<void> {
    await super.webSocketMessage(ws as unknown as PoolSocket, message);
  }

  override async webSocketClose(ws: WebSocket): Promise<void> {
    await super.webSocketClose(ws as unknown as PoolSocket);
  }

  override async webSocketError(ws: WebSocket): Promise<void> {
    await super.webSocketError(ws as unknown as PoolSocket);
  }
}
