/**
 * The Slot's published route.
 *
 * One outbound SSH child carries the reverse forward to the Gateway relay's
 * loopback and a local forward to the relay's admin listener. The runner
 * registers the loopback port ssh allocated or accepted, then reports the stable
 * consumer endpoint to the Pool; the relay port itself never leaves this module.
 *
 * The route is refreshed on every heartbeat. A failed refresh is retried once in
 * the same pass, and once the last success is older than the route deadline the
 * Slot reports no endpoint so the Pool stops issuing Leases it cannot route. A
 * tunnel that exits is an event: the endpoint clears, the child is replaced with
 * capped jittered backoff, and each new open registers again.
 *
 * Local mode has no stable endpoint and no relay to register with: it opens the
 * one tunnel and reports the loopback port, exactly as before.
 */
import net from "node:net";

import type { GatewayAddress } from "./pool/protocol.ts";
import { openTunnel, type Tunnel, type TunnelConfig } from "./tunnel.ts";

/** The runner's stable endpoint host; blank means local mode. */
export const RELAY_STABLE_HOST_ENV = "TUXPOOL_RELAY_STABLE_HOST";
/** The stable endpoint port; defaults to the relay's SOCKS port, 1080. */
export const RELAY_STABLE_PORT_ENV = "TUXPOOL_RELAY_STABLE_PORT";
/** The route token; `Authorization: Bearer` on `POST /v1/route`. */
export const RELAY_TOKEN_ENV = "TUXPOOL_RELAY_TOKEN";
/** The relay's admin port, reached through the loopback local forward. */
export const RELAY_ADMIN_PORT_ENV = "TUXPOOL_RELAY_ADMIN_PORT";
/** The first relay port to request; blank picks one inside the range. */
export const RELAY_ROUTE_PORT_ENV = "TUXPOOL_RELAY_ROUTE_PORT";
/** The relay's route port range. */
export const RELAY_ROUTE_PORT_MIN_ENV = "TUXPOOL_RELAY_ROUTE_PORT_MIN";
export const RELAY_ROUTE_PORT_MAX_ENV = "TUXPOOL_RELAY_ROUTE_PORT_MAX";
/** The route deadline; a success older than this reports no endpoint. */
export const RELAY_ROUTE_DEADLINE_ENV = "TUXPOOL_RELAY_ROUTE_DEADLINE_SECONDS";
/** The relay-side bind address of the reverse forward. */
export const TUNNEL_BIND_HOST_ENV = "TUXPOOL_TUNNEL_BIND_HOST";
/** The host the relay dials on the runner; the Gateway's loopback. */
export const TUNNEL_PUBLISHED_HOST_ENV = "TUXPOOL_TUNNEL_PUBLISHED_HOST";

const DEFAULT_ADMIN_PORT = 8_787;
const DEFAULT_ROUTE_PORT_MIN = 39_000;
const DEFAULT_ROUTE_PORT_MAX = 39_999;
const DEFAULT_ROUTE_DEADLINE_MS = 90_000;
const DEFAULT_BACKOFF_BASE_MS = 1_000;
const DEFAULT_BACKOFF_MAX_MS = 30_000;
const DEFAULT_STABLE_PERIOD_MS = 60_000;
const DEFAULT_REFRESH_RETRY_MS = 5_000;
/** The relay listens for the reverse forward on loopback in every mode. */
const RELAY_BIND_HOST = "127.0.0.1";

export interface PublishOptions {
  /** The relay SSH settings, including the test spawn seam. */
  tunnel: TunnelConfig;
  /** The loopback port the Slot's Gateway listens on. */
  gatewayPort: number;
  /** The Slot name registered with the relay. */
  slot: string;
  /** The stable consumer endpoint; absent or blank means local mode. */
  stable?: GatewayAddress;
  /** The route token. A blank token fails closed and retries. */
  token?: string;
  /** The relay's admin port; defaults to 8787. */
  adminPort?: number;
  /** The relay's route port range; defaults to 39000-39999. */
  portMin?: number;
  portMax?: number;
  /** A success older than this reports no endpoint; defaults to 90 s. */
  routeDeadlineMs?: number;
  /** Backoff from 1 s to 30 s, jittered; the defaults are the spec's. */
  backoffBaseMs?: number;
  backoffMaxMs?: number;
  /** A registered tunnel up this long resets the backoff; defaults to 60 s. */
  stablePeriodMs?: number;
  /** The wait before a failed refresh is retried; defaults to 5 s. */
  refreshRetryMs?: number;
  /** How long an explicitly requested port may run before it is accepted. */
  acceptTimeoutMs?: number;
  /** Test seams. */
  fetch?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
  random?: () => number;
  pickPort?: (range: { min: number; max: number }) => number;
  pickLocalPort?: () => Promise<number>;
  /** Called whenever the endpoint the Pool should report changes. */
  onChange?: (gateway: GatewayAddress | null) => void;
  log?: (line: string) => void;
}

/** The relay fields the runner entry point forwards from its environment. */
export type RelayPublishOptions = Omit<
  PublishOptions,
  "tunnel" | "gatewayPort" | "slot" | "onChange" | "log"
>;

export interface Publisher {
  /** The endpoint the Pool should report now, or null. */
  gateway: () => GatewayAddress | null;
  /** Refresh the route; the runner calls this on each heartbeat. */
  refresh: () => Promise<void>;
  /** Stop retrying and close the one child, which closes both forwards. */
  stop: () => Promise<void>;
}

function sameAddress(left: GatewayAddress | null, right: GatewayAddress | null): boolean {
  if (left === null || right === null) return left === right;
  return left.host === right.host && left.port === right.port;
}

/** The first loopback port the OS says is free. */
function freeLoopbackPort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      if (address === null || typeof address === "string") {
        server.close();
        reject(new Error("the loopback port probe has no port"));
        return;
      }
      const port = address.port;
      server.close(() => resolve(port));
    });
  });
}

interface PortPicker {
  next: () => number;
}

/**
 * Ports from the configured range, starting at the requested one when it is
 * inside the range. A collision advances to the next port, so a retry makes
 * progress instead of asking for the same taken port forever.
 */
function portPicker(
  requested: number | undefined,
  min: number,
  max: number,
  start: number,
  log: (line: string) => void,
): PortPicker {
  const span = max - min + 1;
  let cursor: number;
  if (requested !== undefined && requested >= min && requested <= max) {
    cursor = requested;
  } else {
    if (requested !== undefined) {
      log(`tunnel: requested port ${requested} is outside ${min}-${max}; picking one inside`);
    }
    cursor = min + Math.min(span - 1, Math.max(0, Math.floor(start * span)));
  }
  return {
    next: () => {
      const port = cursor;
      cursor = cursor >= max ? min : cursor + 1;
      return port;
    },
  };
}

export async function startPublisher(options: PublishOptions): Promise<Publisher> {
  const config = options.tunnel;
  const host = config.host.trim();
  const user = config.user.trim();
  if (host === "" || user === "") throw new Error("the tunnel needs a relay host and user");

  const log = options.log ?? (() => {});
  const now = options.now ?? Date.now;
  const random = options.random ?? Math.random;
  const onChange = options.onChange ?? (() => {});
  const timer = (ms: number): Promise<void> => {
    const sleep = options.sleep;
    if (sleep !== undefined) return sleep(ms);
    return new Promise((resolve) => {
      const handle = setTimeout(resolve, ms);
      handle.unref?.();
    });
  };

  const stable = options.stable?.host.trim() ? options.stable : undefined;

  if (stable === undefined) {
    // Local mode: one tunnel, the loopback port it published, and nothing to
    // register. A later exit clears the address, exactly as before.
    const opened = await openTunnel({ ...config, gatewayPort: options.gatewayPort, log });
    let current: GatewayAddress | null = opened.address;
    let running = true;
    void opened.exited.then(() => {
      if (!running) return;
      running = false;
      current = null;
      log("tunnel: exited — publishing no gateway");
      onChange(null);
    });
    return {
      gateway: () => current,
      refresh: async () => {},
      stop: async () => {
        const child = opened;
        running = false;
        current = null;
        await child.close();
      },
    };
  }

  const relay = stable;
  const token = options.token?.trim() ?? "";
  const adminPort = options.adminPort ?? DEFAULT_ADMIN_PORT;
  const portMin = options.portMin ?? DEFAULT_ROUTE_PORT_MIN;
  const portMax = Math.max(portMin, options.portMax ?? DEFAULT_ROUTE_PORT_MAX);
  const deadlineMs = options.routeDeadlineMs ?? DEFAULT_ROUTE_DEADLINE_MS;
  const backoffBase = options.backoffBaseMs ?? DEFAULT_BACKOFF_BASE_MS;
  const backoffMax = Math.max(backoffBase, options.backoffMaxMs ?? DEFAULT_BACKOFF_MAX_MS);
  const stablePeriodMs = options.stablePeriodMs ?? DEFAULT_STABLE_PERIOD_MS;
  const refreshRetryMs = options.refreshRetryMs ?? DEFAULT_REFRESH_RETRY_MS;
  const pickLocalPort = options.pickLocalPort ?? freeLoopbackPort;
  const fetchImpl =
    options.fetch ?? ((input: string | URL | Request, init?: RequestInit) => fetch(input, init));
  const picker = portPicker(config.requestedPort, portMin, portMax, random(), log);

  let stopped = false;
  let up = false;
  let child: Tunnel | null = null;
  let value: GatewayAddress | null = null;
  let routePort: number | null = null;
  let localAdminPort: number | null = null;
  let lastRegisteredAt: number | null = null;
  let attempt = 0;
  let warnedToken = false;
  let lastNotified: GatewayAddress | null = null;
  const waiting = new Set<() => void>();

  const wait = (ms: number): Promise<void> => {
    if (stopped) return Promise.resolve();
    return new Promise((resolve) => {
      let settled = false;
      const done = (): void => {
        if (settled) return;
        settled = true;
        waiting.delete(done);
        resolve();
      };
      waiting.add(done);
      void timer(ms).then(done);
    });
  };

  const current = (): GatewayAddress | null => {
    if (!up || value === null) return null;
    if (lastRegisteredAt === null) return null;
    if (now() - lastRegisteredAt >= deadlineMs) return null;
    return value;
  };

  const notify = (): void => {
    const next = current();
    if (sameAddress(next, lastNotified)) return;
    lastNotified = next;
    onChange(next);
  };

  const register = async (port: number, localPort: number): Promise<boolean> => {
    if (token === "") {
      if (!warnedToken) {
        warnedToken = true;
        log(`tunnel: ${RELAY_TOKEN_ENV} is blank; the route cannot be registered`);
      }
      return false;
    }
    try {
      const response = await fetchImpl(`http://127.0.0.1:${localPort}/v1/route`, {
        method: "POST",
        headers: {
          authorization: `Bearer ${token}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({ slot: options.slot, port }),
      });
      if (!response.ok) {
        log(`tunnel: route registration refused (${response.status})`);
        return false;
      }
      return true;
    } catch (error) {
      log(`tunnel: route registration failed (${(error as Error).message})`);
      return false;
    }
  };

  const refresh = async (): Promise<void> => {
    if (stopped || !up || routePort === null || localAdminPort === null) return;
    const port = routePort;
    const localPort = localAdminPort;
    let ok = await register(port, localPort);
    if (!ok && !stopped) {
      await wait(refreshRetryMs);
      if (!stopped) ok = await register(port, localPort);
    }
    if (ok) lastRegisteredAt = now();
    if (!stopped) notify();
  };

  const nextDelay = (): number => {
    const nominal = Math.min(backoffMax, backoffBase * 2 ** attempt);
    attempt += 1;
    const jittered = Math.round(nominal * (1 - random() / 2));
    return Math.min(backoffMax, Math.max(1, jittered));
  };

  const run = async (): Promise<void> => {
    while (!stopped) {
      const requested = picker.next();
      let localPort: number;
      try {
        localPort = await pickLocalPort();
      } catch (error) {
        log(`tunnel: no free loopback port (${(error as Error).message}); retrying`);
        if (!stopped) await wait(nextDelay());
        continue;
      }
      if (stopped) break;
      let opened: Tunnel;
      try {
        opened = await openTunnel({
          ...config,
          gatewayPort: options.gatewayPort,
          bindHost: config.bindHost?.trim() || RELAY_BIND_HOST,
          requestedPort: requested,
          adminPort,
          localAdminPort: localPort,
          ...(options.acceptTimeoutMs === undefined
            ? {}
            : { acceptTimeoutMs: options.acceptTimeoutMs }),
          log,
        });
      } catch (error) {
        log(`tunnel: ${(error as Error).message}; retrying`);
        if (!stopped) await wait(nextDelay());
        continue;
      }
      child = opened;
      if (stopped) {
        await opened.close();
        break;
      }
      const registered = await register(opened.address.port, localPort);
      if (!registered) {
        log("tunnel: the route was not registered; retrying");
        await opened.close();
        if (child === opened) child = null;
        if (!stopped) await wait(nextDelay());
        continue;
      }
      routePort = opened.address.port;
      localAdminPort = localPort;
      lastRegisteredAt = now();
      const openedAt = now();
      value = relay;
      up = true;
      log(`tunnel: routed port ${routePort} as ${relay.host}:${relay.port}`);
      notify();
      await opened.exited;
      if (child === opened) child = null;
      up = false;
      value = null;
      routePort = null;
      localAdminPort = null;
      log("tunnel: exited — publishing no gateway");
      notify();
      if (stopped) break;
      if (now() - openedAt >= stablePeriodMs) attempt = 0;
      await wait(nextDelay());
    }
  };

  const running = run().catch((error: unknown) => {
    log(`tunnel: publisher failed (${(error as Error).message})`);
  });

  return {
    gateway: current,
    refresh,
    stop: async () => {
      if (stopped) return;
      stopped = true;
      for (const done of [...waiting]) done();
      waiting.clear();
      const opened = child;
      child = null;
      up = false;
      value = null;
      routePort = null;
      localAdminPort = null;
      if (opened !== null) await opened.close();
      notify();
      await running;
    },
  };
}
