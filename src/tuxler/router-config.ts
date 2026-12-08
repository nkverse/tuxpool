/**
 * The Router's operator configuration.
 *
 * The relay host is the one machine the operator has to rebuild, so the shape of
 * its process is deliberately small: one stable SOCKS bind, one loopback admin
 * port, a route-port range the runner's reverse forward can ask for, two
 * connection caps and a route deadline. A value outside its bound is a refusal
 * to start, never a quiet substitute; the route token is the only secret, and a
 * missing one fails closed.
 *
 * The Router never reads `LEASE_SECRET`. The Gateway verifies the lease token;
 * the Router only reads the unverified payload to choose a route, so holding the
 * signing key here would be a second way to forge a Lease for no benefit.
 */

export const RELAY_TOKEN_ENV = "RELAY_TOKEN";
export const RELAY_SOCKS_HOST_ENV = "RELAY_BIND_HOST";
export const RELAY_SOCKS_PORT_ENV = "RELAY_SOCKS_PORT";
export const RELAY_BIND_MODE_ENV = "RELAY_BIND_MODE";
export const RELAY_PUBLIC_BIND_ENV = "RELAY_PUBLIC_BIND";
export const RELAY_ADMIN_HOST_ENV = "RELAY_ADMIN_HOST";
export const RELAY_ADMIN_PORT_ENV = "RELAY_ADMIN_PORT";
export const RELAY_ROUTE_PORT_MIN_ENV = "RELAY_ROUTE_PORT_MIN";
export const RELAY_ROUTE_PORT_MAX_ENV = "RELAY_ROUTE_PORT_MAX";
export const RELAY_ROUTE_DEADLINE_ENV = "RELAY_ROUTE_DEADLINE_SECONDS";
export const RELAY_MAX_CONNECTIONS_ENV = "RELAY_MAX_CONNECTIONS";
export const RELAY_MAX_PER_SOURCE_ENV = "RELAY_MAX_CONNECTIONS_PER_SOURCE";
export const RELAY_DIAL_TIMEOUT_ENV = "RELAY_DIAL_TIMEOUT_MS";

const DEFAULT_BIND_HOST = "127.0.0.1";
const DEFAULT_SOCKS_PORT = 1080;
const DEFAULT_ADMIN_HOST = "127.0.0.1";
const DEFAULT_ADMIN_PORT = 8787;
const DEFAULT_ROUTE_PORT_MIN = 39_000;
const DEFAULT_ROUTE_PORT_MAX = 39_999;
const DEFAULT_ROUTE_DEADLINE_SECONDS = 90;
const DEFAULT_MAX_CONNECTIONS = 1_024;
const DEFAULT_MAX_PER_SOURCE = 64;
const DEFAULT_DIAL_TIMEOUT_MS = 3_000;

/** A configuration value the Router refuses to start with. */
export class RouterConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "RouterConfigError";
  }
}

export interface RouterConfig {
  readonly token: string;
  readonly bindHost: string;
  readonly bindPort: number;
  readonly publicBind: boolean;
  readonly adminHost: string;
  readonly adminPort: number;
  readonly routePortMin: number;
  readonly routePortMax: number;
  readonly routeDeadlineMs: number;
  readonly maxConnections: number;
  readonly maxConnectionsPerSource: number;
  readonly dialTimeoutMs: number;
}

function text(env: Record<string, string | undefined>, name: string): string | undefined {
  const raw = env[name];
  if (raw === undefined) return undefined;
  return raw.trim();
}

function readString(
  env: Record<string, string | undefined>,
  name: string,
  fallback: string,
  allowBlank = false,
): string {
  const value = text(env, name);
  if (value === undefined) return fallback;
  if (value === "" && !allowBlank) {
    throw new RouterConfigError(`${name} must not be blank`);
  }
  return value;
}

function readInteger(
  env: Record<string, string | undefined>,
  name: string,
  fallback: number,
): number {
  const value = text(env, name);
  if (value === undefined) return fallback;
  if (!/^\d+$/.test(value)) {
    throw new RouterConfigError(`${name} must be a whole number, got ${JSON.stringify(value)}`);
  }
  return Number(value);
}

function readBoolean(
  env: Record<string, string | undefined>,
  name: string,
  fallback: boolean,
): boolean {
  const value = text(env, name);
  if (value === undefined || value === "") return fallback;
  const lowered = value.toLowerCase();
  if (["1", "true", "yes", "on"].includes(lowered)) return true;
  if (["0", "false", "no", "off"].includes(lowered)) return false;
  throw new RouterConfigError(
    `${name} must be one of 1, true, yes, on, 0, false, no, off; got ${JSON.stringify(value)}`,
  );
}

function readBindMode(
  env: Record<string, string | undefined>,
  name: string,
  fallback: "private" | "public",
): "private" | "public" {
  const value = text(env, name);
  if (value === undefined || value === "") return fallback;
  const lowered = value.toLowerCase();
  if (lowered === "private" || lowered === "public") return lowered;
  throw new RouterConfigError(`${name} must be private or public, got ${JSON.stringify(value)}`);
}

function requirePort(name: string, value: number, allowZero = false): number {
  const minimum = allowZero ? 0 : 1;
  if (value < minimum || value > 65_535) {
    throw new RouterConfigError(`${name} must be from ${minimum} to 65535, got ${value}`);
  }
  return value;
}

/** A bind host that is this machine's loopback: the admin listener only. */
export function isLoopbackHost(host: string): boolean {
  const value = host.trim().toLowerCase();
  if (value === "localhost" || value === "::1") return true;
  return /^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(value);
}

/**
 * A bind host that is not reachable from the public internet: loopback,
 * RFC 1918, CGNAT (which includes a Tailscale address), link-local or IPv6 ULA.
 * Anything else needs `RELAY_PUBLIC_BIND=1`, because a bearer token crosses it.
 */
export function isPrivateBindHost(host: string): boolean {
  const value = host.trim().toLowerCase();
  if (value === "localhost" || value === "::1") return true;
  if (/^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(value)) return true;
  if (/^10\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(value)) return true;
  if (/^192\.168\.\d{1,3}\.\d{1,3}$/.test(value)) return true;
  const private172 = /^172\.(\d{1,3})\.\d{1,3}\.\d{1,3}$/.exec(value);
  if (private172 !== null) {
    const second = Number(private172[1]);
    if (second >= 16 && second <= 31) return true;
  }
  const cgnat = /^100\.(\d{1,3})\.\d{1,3}\.\d{1,3}$/.exec(value);
  if (cgnat !== null) {
    const second = Number(cgnat[1]);
    if (second >= 64 && second <= 127) return true;
  }
  if (/^169\.254\.\d{1,3}\.\d{1,3}$/.test(value)) return true;
  if (/^f[cd][0-9a-f:]*$/i.test(value)) return true;
  if (/^fe[89ab][0-9a-f:]*$/i.test(value)) return true;
  return false;
}

/**
 * The Router's configuration from the environment, or a refusal naming the
 * variable. An unset port, host or cap is the documented default; a set value
 * outside its bound is an error.
 */
export function routerConfigFromEnv(
  env: Record<string, string | undefined> = process.env,
): RouterConfig {
  const token = readString(env, RELAY_TOKEN_ENV, "");
  if (token === "") {
    throw new RouterConfigError(`${RELAY_TOKEN_ENV} is required; the Router refuses to start without it`);
  }

  const bindHost = readString(env, RELAY_SOCKS_HOST_ENV, DEFAULT_BIND_HOST);
  const bindPort = requirePort(
    RELAY_SOCKS_PORT_ENV,
    readInteger(env, RELAY_SOCKS_PORT_ENV, DEFAULT_SOCKS_PORT),
  );
  const bindMode = readBindMode(env, RELAY_BIND_MODE_ENV, "private");
  const publicBind = readBoolean(env, RELAY_PUBLIC_BIND_ENV, false);
  if (bindMode === "public" && !publicBind) {
    throw new RouterConfigError(
      `${RELAY_BIND_MODE_ENV}=public requires ${RELAY_PUBLIC_BIND_ENV}=1; the public bind is an explicit opt-in`,
    );
  }
  if (bindMode === "private" && publicBind) {
    throw new RouterConfigError(
      `${RELAY_PUBLIC_BIND_ENV}=1 requires ${RELAY_BIND_MODE_ENV}=public; refusing a half-set public opt-in`,
    );
  }

  const adminHost = readString(env, RELAY_ADMIN_HOST_ENV, DEFAULT_ADMIN_HOST);
  if (!isLoopbackHost(adminHost)) {
    throw new RouterConfigError(
      `${RELAY_ADMIN_HOST_ENV} must be loopback; the admin listener is never public`,
    );
  }
  const adminPort = requirePort(
    RELAY_ADMIN_PORT_ENV,
    readInteger(env, RELAY_ADMIN_PORT_ENV, DEFAULT_ADMIN_PORT),
  );

  const routePortMin = requirePort(
    RELAY_ROUTE_PORT_MIN_ENV,
    readInteger(env, RELAY_ROUTE_PORT_MIN_ENV, DEFAULT_ROUTE_PORT_MIN),
  );
  const routePortMax = requirePort(
    RELAY_ROUTE_PORT_MAX_ENV,
    readInteger(env, RELAY_ROUTE_PORT_MAX_ENV, DEFAULT_ROUTE_PORT_MAX),
  );
  if (routePortMin > routePortMax) {
    throw new RouterConfigError(
      `${RELAY_ROUTE_PORT_MIN_ENV} (${routePortMin}) must not exceed ${RELAY_ROUTE_PORT_MAX_ENV} (${routePortMax})`,
    );
  }

  const routeDeadlineSeconds = readInteger(
    env,
    RELAY_ROUTE_DEADLINE_ENV,
    DEFAULT_ROUTE_DEADLINE_SECONDS,
  );
  if (routeDeadlineSeconds <= 0) {
    throw new RouterConfigError(`${RELAY_ROUTE_DEADLINE_ENV} must be greater than zero`);
  }

  const maxConnections = readInteger(env, RELAY_MAX_CONNECTIONS_ENV, DEFAULT_MAX_CONNECTIONS);
  if (maxConnections <= 0) {
    throw new RouterConfigError(`${RELAY_MAX_CONNECTIONS_ENV} must be greater than zero`);
  }
  const maxConnectionsPerSource = readInteger(
    env,
    RELAY_MAX_PER_SOURCE_ENV,
    DEFAULT_MAX_PER_SOURCE,
  );
  if (maxConnectionsPerSource <= 0) {
    throw new RouterConfigError(`${RELAY_MAX_PER_SOURCE_ENV} must be greater than zero`);
  }

  const dialTimeoutMs = readInteger(env, RELAY_DIAL_TIMEOUT_ENV, DEFAULT_DIAL_TIMEOUT_MS);
  if (dialTimeoutMs <= 0) {
    throw new RouterConfigError(`${RELAY_DIAL_TIMEOUT_ENV} must be greater than zero`);
  }

  return {
    token,
    bindHost,
    bindPort,
    publicBind,
    adminHost,
    adminPort,
    routePortMin,
    routePortMax,
    routeDeadlineMs: routeDeadlineSeconds * 1_000,
    maxConnections,
    maxConnectionsPerSource,
    dialTimeoutMs,
  };
}
