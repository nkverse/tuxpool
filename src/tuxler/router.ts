/**
 * The Gateway relay's Router.
 *
 * One stable SOCKS5 address for every consumer. The Router answers the greeting,
 * reads the username/password exchange, reads the *unverified* token payload only
 * far enough to learn which Slot it names, dials that Slot's registered loopback
 * port, replays the client's greeting and auth bytes unchanged, discards the
 * Gateway's duplicate method selection, forwards the Gateway's auth verdict and
 * then splices raw bytes. The Gateway remains the only verifier: it checks the
 * HMAC, the Lease id, the Exit it still holds and the socket cap.
 *
 * The Router holds no `LEASE_SECRET`. A relay compromise can deny routing or
 * register a false route with the route token, but it cannot mint a Lease. The
 * route table is in memory and rebuilt from runner registrations after a restart.
 *
 * The admin listener is loopback only: `POST /v1/route` registers, `/v1/routes`
 * lists live routes, `/v1/version` reports the code the process runs and
 * `/metrics` exposes bytes, connections, refusals (in total and by stage/reason)
 * and live routes. The SOCKS bind
 * is private by default; a public bind is an explicit opt-in because the bearer
 * token would cross the internet in plaintext.
 */
import http from "node:http";
import net from "node:net";
import { timingSafeEqual } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { readLeaseTokenClaims } from "@tuxpool/protocol";
import {
  METHOD_USERNAME_PASSWORD,
  SOCKS_VERSION,
  parseSocksFrame,
} from "./socks-frames";
import {
  isLoopbackHost,
  isPrivateBindHost,
  RELAY_BIND_MODE_ENV,
  RELAY_PUBLIC_BIND_ENV,
  RELAY_TOKEN_ENV,
  type RouterConfig,
} from "./router-config";

/** A registration the route table refused: a bad Slot name or an out-of-range port. */
export class RouteError extends Error {
  readonly kind: "slot" | "port";

  constructor(kind: "slot" | "port", message: string) {
    super(message);
    this.name = "RouteError";
    this.kind = kind;
  }
}

export interface LiveRoute {
  readonly slot: string;
  readonly port: number;
  readonly registeredAt: number;
  readonly expiresAt: number;
}

export interface RouteTableOptions {
  readonly minPort: number;
  readonly maxPort: number;
  readonly ttlMs: number;
  readonly now?: () => number;
}

/** Slot to loopback port, with a deadline refreshed by each runner registration. */
export class RouteTable {
  private readonly routes = new Map<string, LiveRoute>();
  private readonly now: () => number;

  constructor(private readonly options: RouteTableOptions) {
    this.now = options.now ?? Date.now;
  }

  register(slot: string, port: number): LiveRoute {
    const normalized = slot.trim();
    if (normalized === "" || normalized.length > 128 || /[\u0000-\u001f\u007f]/.test(normalized)) {
      throw new RouteError("slot", "the Slot must be a non-empty name of at most 128 printable characters");
    }
    if (!Number.isInteger(port) || port < this.options.minPort || port > this.options.maxPort) {
      throw new RouteError(
        "port",
        `the route port must be a whole number from ${this.options.minPort} to ${this.options.maxPort}, got ${String(port)}`,
      );
    }
    const now = this.now();
    const route: LiveRoute = {
      slot: normalized,
      port,
      registeredAt: now,
      expiresAt: now + this.options.ttlMs,
    };
    this.routes.set(normalized, route);
    return route;
  }

  /** A live route, or `null` once its deadline has passed. */
  lookup(slot: string): LiveRoute | null {
    const route = this.routes.get(slot);
    if (route === undefined) return null;
    if (route.expiresAt <= this.now()) {
      this.routes.delete(slot);
      return null;
    }
    return route;
  }

  /** Evict a route after a refused dial, but never a newer route for the same Slot. */
  evict(slot: string, port: number): void {
    const route = this.routes.get(slot);
    if (route !== undefined && route.port === port) this.routes.delete(slot);
  }

  list(): LiveRoute[] {
    const now = this.now();
    const live: LiveRoute[] = [];
    for (const [slot, route] of this.routes) {
      if (route.expiresAt <= now) this.routes.delete(slot);
      else live.push(route);
    }
    return live.sort((left, right) => left.slot.localeCompare(right.slot));
  }
}

export interface SlotByteCount {
  bytesIn: number;
  bytesOut: number;
}

export interface RouterMetrics {
  bytesIn: number;
  bytesOut: number;
  /** Payload bytes attributed to the Slot the token named, by Slot name. */
  slotBytes: Record<string, SlotByteCount>;
  connections: number;
  refusals: number;
  /** Refusals by `stage:reason` (e.g. `auth:route`); sums to `refusals`. */
  refusalsByReason: Record<string, number>;
  active: number;
  liveRoutes: number;
}

export interface RouterOptions {
  /** One line per routed request or refusal; never carries the token or payload. */
  log?: (line: string) => void;
  /** Injected clock, so route expiry is deterministic in tests. */
  now?: () => number;
}

export interface Router {
  readonly socksHost: string;
  readonly socksPort: number;
  readonly socksUrl: string;
  readonly adminHost: string;
  readonly adminPort: number;
  readonly adminUrl: string;
  routes: () => LiveRoute[];
  metrics: () => RouterMetrics;
  close: () => Promise<void>;
}

interface RouteTokenClaims {
  slot: string;
  lease: string;
}

/**
 * Read only the token payload: the Router needs `slot` and `lease` to choose a
 * route, and deliberately ignores the signature. A malformed payload is refused
 * here; a well-formed payload with a bad signature reaches the Gateway and is
 * refused there.
 */
export function readRouteTokenClaims(token: string): RouteTokenClaims | null {
  const claims = readLeaseTokenClaims(token);
  if (claims === null) return null;
  return { slot: claims.slot, lease: claims.lease };
}

const GREETING_FAILURE = [SOCKS_VERSION, 0xff] as const;
const AUTH_FAILURE = [0x01, 0x01] as const;
const ADMIN_BODY_LIMIT = 8 * 1024;
const RELAY_PRODUCT = "tuxpool-relay";
const REPO_ROOT = fileURLToPath(new URL("../..", import.meta.url));

/** The version the deployed checkout declares, or `unknown` when it is unreadable. */
function readPackageVersion(root: string): string {
  try {
    const raw: unknown = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
    if (typeof raw === "object" && raw !== null) {
      const version = (raw as { version?: unknown }).version;
      if (typeof version === "string" && version !== "") return version;
    }
  } catch {
    // A checkout without a readable package.json still answers the endpoint.
  }
  return "unknown";
}

/** The commit the relay host last ran, written by scripts/relay-push.mts. */
function readRelayCommit(root: string): string {
  try {
    const value = readFileSync(join(root, ".relay-commit"), "utf8").trim();
    return value === "" ? "unknown" : value;
  } catch {
    return "unknown";
  }
}

function secretEquals(provided: string, expected: string): boolean {
  const left = Buffer.from(provided, "utf8");
  const right = Buffer.from(expected, "utf8");
  if (left.length !== right.length) return false;
  return timingSafeEqual(left, right);
}

/** The Bearer value an admin request carries, or an empty string. */
function bearerToken(req: http.IncomingMessage): string {
  const header = req.headers.authorization;
  if (typeof header !== "string") return "";
  return /^Bearer\s+(.+)$/i.exec(header)?.[1] ?? "";
}

function json(res: http.ServerResponse, status: number, body: unknown): void {
  const text = JSON.stringify(body);
  res.writeHead(status, {
    "content-type": "application/json",
    "content-length": Buffer.byteLength(text),
  });
  res.end(text);
}

function readBody(req: http.IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    req.on("data", (chunk: Buffer) => {
      size += chunk.length;
      if (size > ADMIN_BODY_LIMIT) {
        reject(new Error("request body is too large"));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    req.on("error", reject);
  });
}

function listen(server: net.Server, port: number, host: string): Promise<number> {
  return new Promise((resolve, reject) => {
    const onError = (error: Error): void => {
      server.off("listening", onListening);
      reject(error);
    };
    const onListening = (): void => {
      server.off("error", onError);
      const address = server.address();
      if (address === null || typeof address === "string") {
        reject(new Error("the listener has no port"));
        return;
      }
      resolve(address.port);
    };
    server.once("error", onError);
    server.once("listening", onListening);
    server.listen(port, host);
  });
}

export async function startRouter(
  config: RouterConfig,
  options: RouterOptions = {},
): Promise<Router> {
  if (!config.publicBind && !isPrivateBindHost(config.bindHost)) {
    throw new Error(
      `the SOCKS listener refuses a public bind (${config.bindHost}); ` +
        `set ${RELAY_BIND_MODE_ENV}=public and ${RELAY_PUBLIC_BIND_ENV}=1 to opt in and accept that the bearer token crosses the internet in plaintext`,
    );
  }
  if (!isLoopbackHost(config.adminHost)) {
    throw new Error(`the admin listener binds loopback only; refusing to listen on ${config.adminHost}`);
  }

  const log = options.log ?? (() => {});
  const note = (text: string): void => {
    try {
      log(text.replace(/\s+/g, " ").trim().slice(0, 400));
    } catch {
      // A logger is a witness, never a participant.
    }
  };

  const version = readPackageVersion(REPO_ROOT);
  const commit = readRelayCommit(REPO_ROOT);
  const startedAt = new Date().toISOString();

  const routes = new RouteTable({
    minPort: config.routePortMin,
    maxPort: config.routePortMax,
    ttlMs: config.routeDeadlineMs,
    ...(options.now === undefined ? {} : { now: options.now }),
  });
  const stats = { bytesIn: 0, bytesOut: 0, connections: 0, refusals: 0, active: 0 };
  /** Per-(stage, reason) refusal counts, alongside the unlabeled total. */
  const refusalCounts = new Map<string, { stage: string; reason: string; count: number }>();
  const countRefusal = (stage: string, reason: string): void => {
    stats.refusals += 1;
    const key = `${stage}\u0000${reason}`;
    const entry = refusalCounts.get(key) ?? { stage, reason, count: 0 };
    entry.count += 1;
    refusalCounts.set(key, entry);
  };
  const slotBytes = new Map<string, SlotByteCount>();
  const perSource = new Map<string, number>();
  const socksSockets = new Set<net.Socket>();
  const adminSockets = new Set<net.Socket>();

  const socksServer = net.createServer((client) => {
    stats.connections += 1;
    const source = client.remoteAddress ?? "unknown";
    const sourceCount = perSource.get(source) ?? 0;
    if (stats.active >= config.maxConnections || sourceCount >= config.maxConnectionsPerSource) {
      countRefusal("connect", "caps");
      note(`refused caps source=${source} active=${stats.active} source-count=${sourceCount}`);
      client.end(Buffer.from(GREETING_FAILURE));
      return;
    }
    stats.active += 1;
    perSource.set(source, sourceCount + 1);
    socksSockets.add(client);
    client.on("close", () => {
      socksSockets.delete(client);
      stats.active -= 1;
      const remaining = (perSource.get(source) ?? 1) - 1;
      if (remaining <= 0) perSource.delete(source);
      else perSource.set(source, remaining);
    });
    handleClient(client);
  });

  const adminServer = http.createServer((req, res) => {
    void handleAdmin(req, res).catch((error: unknown) => {
      if (res.headersSent) {
        res.end();
        return;
      }
      json(res, 500, { error: error instanceof Error ? error.message : "internal error" });
    });
  });
  adminServer.on("connection", (socket) => {
    adminSockets.add(socket);
    socket.on("close", () => adminSockets.delete(socket));
  });

  const socksPort = await listen(socksServer, config.bindPort, config.bindHost);
  let adminPort: number;
  try {
    adminPort = await listen(adminServer, config.adminPort, config.adminHost);
  } catch (error) {
    for (const socket of socksSockets) socket.destroy();
    await new Promise<void>((resolve) => socksServer.close(() => resolve()));
    throw error;
  }

  let closed = false;
  return {
    socksHost: config.bindHost,
    socksPort,
    socksUrl: `socks5h://${config.bindHost}:${socksPort}`,
    adminHost: config.adminHost,
    adminPort,
    adminUrl: `http://${config.adminHost}:${adminPort}`,
    routes: () => routes.list(),
    metrics: () => ({
      ...stats,
      refusalsByReason: Object.fromEntries(
        [...refusalCounts.values()].map((entry) => [
          `${entry.stage}:${entry.reason}`,
          entry.count,
        ]),
      ),
      slotBytes: Object.fromEntries(
        [...slotBytes].map(([slot, entry]) => [slot, { ...entry }]),
      ),
      liveRoutes: routes.list().length,
    }),
    close: async () => {
      if (closed) return;
      closed = true;
      for (const socket of socksSockets) socket.destroy();
      for (const socket of adminSockets) socket.destroy();
      socksSockets.clear();
      adminSockets.clear();
      await Promise.all([
        new Promise<void>((resolve) => socksServer.close(() => resolve())),
        new Promise<void>((resolve) => adminServer.close(() => resolve())),
      ]);
    },
  };

  function handleClient(client: net.Socket): void {
    client.setNoDelay(true);
    client.setKeepAlive(true, 60_000);
    client.on("error", () => client.destroy());

    let phase:
      | "greeting"
      | "auth"
      | "dialing"
      | "gateway-method"
      | "gateway-verdict"
      | "open"
      | "closed" = "greeting";
    let buffer = Buffer.alloc(0);
    let gatewayBuffer = Buffer.alloc(0);
    let pending = Buffer.alloc(0);
    let gateway: net.Socket | null = null;
    let rawGreeting: Buffer | null = null;
    let rawAuth: Buffer | null = null;
    let claims: RouteTokenClaims | null = null;
    let routePort: number | null = null;
    let bytesIn = 0;
    let bytesOut = 0;
    let failed = false;
    let loggedRoute = false;

    /** Attribute payload bytes to the Slot the token named, once it is known. */
    const countIn = (count: number): void => {
      bytesIn += count;
      stats.bytesIn += count;
      if (claims === null) return;
      const entry = slotBytes.get(claims.slot) ?? { bytesIn: 0, bytesOut: 0 };
      entry.bytesIn += count;
      slotBytes.set(claims.slot, entry);
    };

    const countOut = (count: number): void => {
      bytesOut += count;
      stats.bytesOut += count;
      if (claims === null) return;
      const entry = slotBytes.get(claims.slot) ?? { bytesIn: 0, bytesOut: 0 };
      entry.bytesOut += count;
      slotBytes.set(claims.slot, entry);
    };

    const routeLine = (): void => {
      if (claims === null || loggedRoute) return;
      loggedRoute = true;
      note(
        `route slot=${claims.slot} lease=${claims.lease} port=${routePort ?? 0}` +
          ` bytes-in=${bytesIn} bytes-out=${bytesOut}`,
      );
    };

    const refuse = (stage: "greeting" | "auth", reason: string): void => {
      if (failed) return;
      failed = true;
      countRefusal(stage, reason);
      note(
        `refused stage=${stage}${claims === null ? "" : ` slot=${claims.slot} lease=${claims.lease}`}` +
          ` reason=${reason}`,
      );
      phase = "closed";
      if (!client.destroyed) {
        client.end(Buffer.from(stage === "greeting" ? GREETING_FAILURE : AUTH_FAILURE));
      }
      gateway?.destroy();
    };

    const dialGateway = (route: LiveRoute): void => {
      const socket = net.connect({ host: "127.0.0.1", port: route.port });
      gateway = socket;
      socket.setNoDelay(true);
      socket.setKeepAlive(true, 60_000);
      let connected = false;
      const timer = setTimeout(() => {
        if (!connected) socket.destroy(new Error("the Gateway dial timed out"));
      }, config.dialTimeoutMs);
      const onError = (): void => {
        if (connected) return;
        clearTimeout(timer);
        if (claims !== null) routes.evict(claims.slot, route.port);
        refuse("auth", "dial");
      };
      socket.once("error", onError);
      socket.once("connect", () => {
        connected = true;
        clearTimeout(timer);
        socket.off("error", onError);
        if (phase !== "dialing" || rawGreeting === null || rawAuth === null) {
          socket.destroy();
          return;
        }
        phase = "gateway-method";
        socket.on("error", () => {
          if (!client.destroyed) client.destroy();
        });
        socket.on("data", onGatewayData);
        socket.on("close", () => {
          if (phase !== "open") refuse("auth", "gateway-close");
          else if (!client.destroyed && !client.writableEnded) client.end();
        });
        socket.write(rawGreeting);
        socket.write(rawAuth);
      });
    };

    const onGatewayData = (chunk: Buffer): void => {
      if (phase === "open") {
        countOut(chunk.length);
        if (!client.destroyed) client.write(chunk);
        return;
      }
      gatewayBuffer = Buffer.concat([gatewayBuffer, chunk]);
      if (phase === "gateway-method") {
        if (gatewayBuffer.length < 2) return;
        const method = gatewayBuffer.subarray(0, 2);
        gatewayBuffer = gatewayBuffer.subarray(2);
        if (method[0] !== SOCKS_VERSION || method[1] !== METHOD_USERNAME_PASSWORD) {
          refuse("auth", "gateway-method");
          return;
        }
        phase = "gateway-verdict";
      }
      if (phase === "gateway-verdict") {
        if (gatewayBuffer.length < 2) return;
        const verdict = Buffer.from(gatewayBuffer.subarray(0, 2));
        gatewayBuffer = gatewayBuffer.subarray(2);
        client.write(verdict);
        if (verdict[1] !== 0x00) {
          if (failed) return;
          failed = true;
          countRefusal("auth", "gateway-verdict");
          note(
            `refused stage=auth${claims === null ? "" : ` slot=${claims.slot} lease=${claims.lease}`}` +
              " reason=gateway-verdict",
          );
          phase = "closed";
          client.end();
          gateway?.end();
          return;
        }
        phase = "open";
        splice(gatewayBuffer);
        gatewayBuffer = Buffer.alloc(0);
      }
    };

    const splice = (gatewayRest: Buffer): void => {
      const socket = gateway;
      if (socket === null) return;
      client.off("data", onClientData);
      socket.off("data", onGatewayData);
      socket.on("data", (chunk: Buffer) => {
        countOut(chunk.length);
        if (!client.destroyed) client.write(chunk);
      });
      if (gatewayRest.length > 0) {
        countOut(gatewayRest.length);
        client.write(gatewayRest);
      }
      if (pending.length > 0) {
        countIn(pending.length);
        socket.write(pending);
        pending = Buffer.alloc(0);
      }
      client.on("data", (chunk: Buffer) => {
        countIn(chunk.length);
        if (!socket.destroyed) socket.write(chunk);
      });
      client.on("end", () => socket.end());
      socket.on("end", () => client.end());
    };

    const onClientData = (chunk: Buffer): void => {
      if (phase === "open" || phase === "closed") return;
      if (phase === "dialing") {
        pending = Buffer.concat([pending, chunk]);
        return;
      }
      buffer = Buffer.concat([buffer, chunk]);
      for (;;) {
        if (phase === "greeting") {
          const parsed = parseSocksFrame(
            { stage: "greeting", methods: [METHOD_USERNAME_PASSWORD] },
            buffer,
          );
          if (parsed.kind === "incomplete") return;
          if (parsed.kind === "malformed") {
            refuse("greeting", parsed.reason);
            return;
          }
          rawGreeting = Buffer.from(buffer.subarray(0, parsed.consumed));
          buffer = buffer.subarray(parsed.consumed);
          if (!client.destroyed) client.write(Buffer.from([SOCKS_VERSION, METHOD_USERNAME_PASSWORD]));
          phase = "auth";
          continue;
        }
        if (phase === "auth") {
          const parsed = parseSocksFrame({ stage: "auth" }, buffer);
          if (parsed.kind === "incomplete") return;
          if (parsed.kind === "malformed") {
            refuse("auth", parsed.reason);
            return;
          }
          rawAuth = Buffer.from(buffer.subarray(0, parsed.consumed));
          buffer = buffer.subarray(parsed.consumed);
          const decoded = readRouteTokenClaims(parsed.password);
          if (decoded === null) {
            refuse("auth", "token");
            return;
          }
          claims = decoded;
          const route = routes.lookup(decoded.slot);
          if (route === null) {
            refuse("auth", "route");
            return;
          }
          routePort = route.port;
          pending = buffer;
          buffer = Buffer.alloc(0);
          phase = "dialing";
          dialGateway(route);
          return;
        }
        return;
      }
    };

    client.on("data", onClientData);
    client.on("close", () => {
      gateway?.destroy();
      if (!failed) routeLine();
    });
  }

  async function handleAdmin(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    const method = req.method ?? "GET";
    const path = req.url ?? "/";

    if (method === "POST" && path === "/v1/route") {
      if (!secretEquals(bearerToken(req), config.token)) {
        json(res, 401, { error: `${RELAY_TOKEN_ENV} is required for route registration` });
        return;
      }
      let raw: unknown;
      try {
        raw = JSON.parse(await readBody(req));
      } catch {
        json(res, 400, { error: "the route body must be JSON" });
        return;
      }
      if (typeof raw !== "object" || raw === null) {
        json(res, 400, { error: "the route body must be an object" });
        return;
      }
      const body = raw as Record<string, unknown>;
      if (typeof body.slot !== "string" || typeof body.port !== "number") {
        json(res, 400, { error: "the route body must name a string slot and a number port" });
        return;
      }
      try {
        const route = routes.register(body.slot, body.port);
        json(res, 200, { slot: route.slot, port: route.port, expiresAt: route.expiresAt });
      } catch (error) {
        if (error instanceof RouteError) {
          json(res, 400, { error: error.message });
          return;
        }
        throw error;
      }
      return;
    }

    if (method === "GET" && path === "/v1/routes") {
      json(res, 200, {
        routes: routes.list().map((route) => ({
          slot: route.slot,
          port: route.port,
          registeredAt: route.registeredAt,
          expiresAt: route.expiresAt,
        })),
      });
      return;
    }

    if (method === "GET" && path === "/v1/version") {
      if (!secretEquals(bearerToken(req), config.token)) {
        json(res, 401, { error: `${RELAY_TOKEN_ENV} is required for the version report` });
        return;
      }
      json(res, 200, { product: RELAY_PRODUCT, version, commit, startedAt });
      return;
    }

    if (method === "GET" && path === "/metrics") {
      const live = routes.list().length;
      const slotLines = [...slotBytes.keys()].sort().flatMap((slot) => {
        const entry = slotBytes.get(slot) ?? { bytesIn: 0, bytesOut: 0 };
        const label = slot.replace(/\\/g, "\\\\").replace(/"/g, '\\"');
        return [
          `tuxpool_relay_slot_bytes_in_total{slot="${label}"} ${entry.bytesIn}`,
          `tuxpool_relay_slot_bytes_out_total{slot="${label}"} ${entry.bytesOut}`,
        ];
      });
      const text = [
        "# HELP tuxpool_relay_bytes_in_total Bytes received from SOCKS clients.",
        "# TYPE tuxpool_relay_bytes_in_total counter",
        `tuxpool_relay_bytes_in_total ${stats.bytesIn}`,
        "# HELP tuxpool_relay_bytes_out_total Bytes sent to SOCKS clients.",
        "# TYPE tuxpool_relay_bytes_out_total counter",
        `tuxpool_relay_bytes_out_total ${stats.bytesOut}`,
        ...(slotLines.length === 0
          ? []
          : [
              "# HELP tuxpool_relay_slot_bytes_in_total Bytes received from SOCKS clients per Slot.",
              "# TYPE tuxpool_relay_slot_bytes_in_total counter",
              "# HELP tuxpool_relay_slot_bytes_out_total Bytes sent to SOCKS clients per Slot.",
              "# TYPE tuxpool_relay_slot_bytes_out_total counter",
            ]),
        ...slotLines,
        "# TYPE tuxpool_relay_connections_total counter",
        `tuxpool_relay_connections_total ${stats.connections}`,
        "# TYPE tuxpool_relay_connections_active gauge",
        `tuxpool_relay_connections_active ${stats.active}`,
        "# TYPE tuxpool_relay_refusals_total counter",
        `tuxpool_relay_refusals_total ${stats.refusals}`,
        ...[...refusalCounts.values()]
          .sort(
            (left, right) =>
              left.stage.localeCompare(right.stage) || left.reason.localeCompare(right.reason),
          )
          .map((entry) => {
            const stage = entry.stage.replace(/\\/g, "\\\\").replace(/"/g, '\\"');
            const reason = entry.reason.replace(/\\/g, "\\\\").replace(/"/g, '\\"');
            return `tuxpool_relay_refusals_total{reason="${reason}",stage="${stage}"} ${entry.count}`;
          }),
        "# TYPE tuxpool_relay_routes_live gauge",
        `tuxpool_relay_routes_live ${live}`,
        "",
      ].join("\n");
      res.writeHead(200, { "content-type": "text/plain; version=0.0.4" });
      res.end(text);
      return;
    }

    json(res, 404, { error: "not found" });
  }
}
