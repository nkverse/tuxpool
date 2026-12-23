/**
 * The live proof: one Lease, one request through its Exit, one evidence line.
 *
 *   npm run live:proof
 *
 * The command joins the Pool feed as a consumer, waits a bounded time for one
 * Lease, asks the session to probe itself through the Lease's own Gateway and
 * signed token, then prints:
 *
 *   live-proof lease=... slot=... exit=... gateway=host:port observed=... echo=...
 *
 * and releases the Lease. The probe fetches a configurable echo endpoint
 * (default `http://ipwho.is/`) through the Exit and passes only when the echoed
 * address is the Lease's Exit address: a healthy relay is not proof that the
 * Exit serves.
 *
 * The consumer token arrives only from the environment. It is never printed,
 * never placed on a command line and never written to a file, and no failure
 * path echoes it. A no-supply exit adds one supply line read from
 * `GET /v1/snapshot`, so an empty lease is explained by slot and holder counts.
 * That read uses `TUXPOOL_SNAPSHOT_TOKEN` when set and the feed token otherwise.
 * Exit codes separate "the Pool had nothing to lease" from "the probe failed":
 *
 *   0  pass
 *   2  cannot start (configuration or the Pool feed)
 *   3  no supply (no Lease within the wait)
 *   4  wrong username (the Gateway refused the Lease username)
 *   5  wrong password (the Gateway refused the signed token)
 *   6  refused CONNECT (the Gateway did not grant the echo destination)
 *   7  probe failed (echo unreachable, HTTP error, bad body, address mismatch)
 *   130 interrupted (SIGINT)
 */
import { pathToFileURL } from "node:url";
import {
  connectLeaseClient,
  parseProbeEndpoint,
  type LeaseClientOptions,
  type LeaseNextResult,
  type LeaseProbeResult,
  type LeaseSession,
  type ProbeEndpoint,
} from "@tuxpool/lease-client";

export const EXIT_OK = 0;
export const EXIT_CANNOT_START = 2;
export const EXIT_NO_SUPPLY = 3;
export const EXIT_WRONG_USERNAME = 4;
export const EXIT_WRONG_PASSWORD = 5;
export const EXIT_CONNECT_REFUSED = 6;
export const EXIT_PROBE_FAILED = 7;
export const EXIT_INTERRUPTED = 130;

const DEFAULT_ECHO_URL = "http://ipwho.is/";
const DEFAULT_SUPPLY_TIMEOUT_MS = 20_000;
const DEFAULT_PROBE_TIMEOUT_MS = 20_000;
const SUPPLY_READ_TIMEOUT_MS = 5_000;

/** A release is a queued WebSocket send; one turn lets it leave before close. */
const RELEASE_FLUSH_MS = 25;

/** The credential fields the proof needs from a Lease. */
export interface ProbeLease {
  id: string;
  slot: string;
  exitIp: string;
  gateway: { host: string; port: number };
  username: string;
  password: string;
  expiresAt: number;
}

/** The slice of the lease feed the proof drives, so a test can stand one up. */
export interface LeaseFeed {
  next(timeoutMs?: number): Promise<LeaseNextResult>;
  release(id: string): void;
  close(): void;
}

export type ConnectFeed = (options: LeaseClientOptions) => Promise<LeaseFeed>;

export interface LiveProofOptions {
  env?: Record<string, string | undefined>;
  connectFeed?: ConnectFeed;
  fetch?: typeof fetch;
  stdout?: (line: string) => void;
  stderr?: (line: string) => void;
  signal?: AbortSignal;
}

/** The stable line a live-proof ticket pastes into its comment. */
export function formatEvidence(
  lease: ProbeLease,
  observedIp: string,
  echo: ProbeEndpoint,
): string {
  return (
    `live-proof lease=${lease.id} slot=${lease.slot} exit=${lease.exitIp}` +
    ` gateway=${lease.gateway.host}:${lease.gateway.port}` +
    ` observed=${observedIp} echo=http://${echo.host}:${echo.port}${echo.path}`
  );
}

/** A Lease's consumer, as the snapshot publishes it. */
export interface SupplyLease {
  consumer: string;
}

/** What the supply line reports: a readable snapshot or why it is missing. */
export type SupplyReport =
  | {
      ok: true;
      slots: number;
      connected: number;
      leasable: number;
      leases: ReadonlyArray<SupplyLease>;
    }
  | { ok: false; reason: string };

/**
 * One diagnostic line for a no-supply exit, for example
 * `supply: slots=1 connected=1 leasable=3 leases=3 holders=consumer-1:3`.
 * Holders are counted per consumer and sorted by name.
 */
export function formatSupply(report: SupplyReport): string {
  if (!report.ok) return `supply: unavailable (${report.reason})`;
  const counts = new Map<string, number>();
  for (const lease of report.leases) {
    counts.set(lease.consumer, (counts.get(lease.consumer) ?? 0) + 1);
  }
  const holders =
    [...counts.entries()]
      .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))
      .map(([consumer, count]) => `${consumer}:${count}`)
      .join(",") || "none";
  return (
    `supply: slots=${report.slots} connected=${report.connected}` +
    ` leasable=${report.leasable} leases=${report.leases.length} holders=${holders}`
  );
}

/** A snapshot shaped as a supply report, or null when the shape is wrong. */
function summarizeSupply(body: unknown): SupplyReport | null {
  if (body === null || typeof body !== "object") return null;
  const record = body as Record<string, unknown>;
  const counts = record.counts;
  const leases = record.leases;
  if (counts === null || typeof counts !== "object" || !Array.isArray(leases)) return null;
  const { slots, connectedSlots, leasable } = counts as Record<string, unknown>;
  if (
    typeof slots !== "number" ||
    typeof connectedSlots !== "number" ||
    typeof leasable !== "number"
  ) {
    return null;
  }
  const holders: SupplyLease[] = [];
  for (const lease of leases) {
    if (lease === null || typeof lease !== "object") return null;
    const consumer = (lease as Record<string, unknown>).consumer;
    if (typeof consumer !== "string") return null;
    holders.push({ consumer });
  }
  return { ok: true, slots, connected: connectedSlots, leasable, leases: holders };
}

class SupplyUnavailable extends Error {
  override name = "SupplyUnavailable";
}

/** A short reason that never carries a URL, a header or a token. */
function supplyReason(error: unknown): string {
  if (error instanceof SupplyUnavailable) return error.message;
  if (error instanceof Error && (error.name === "AbortError" || error.name === "TimeoutError")) {
    return "timeout";
  }
  return "request failed";
}

async function readSupply(
  url: string,
  token: string,
  fetchImpl: typeof fetch,
): Promise<SupplyReport> {
  try {
    const endpoint = new URL("/v1/snapshot", url);
    const response = await fetchImpl(endpoint, {
      headers: { authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(SUPPLY_READ_TIMEOUT_MS),
    });
    if (!response.ok) throw new SupplyUnavailable(`HTTP ${response.status}`);
    let body: unknown;
    try {
      body = await response.json();
    } catch {
      throw new SupplyUnavailable("invalid JSON");
    }
    const report = summarizeSupply(body);
    if (report === null) throw new SupplyUnavailable("unexpected snapshot");
    return report;
  } catch (error) {
    return { ok: false, reason: supplyReason(error) };
  }
}

/** Append the supply line; a diagnostic failure never escapes this function. */
async function noteSupply(
  err: (line: string) => void,
  env: Record<string, string | undefined>,
  fetchImpl: typeof fetch,
): Promise<void> {
  const url = env.TUXPOOL_POOL_URL ?? "";
  // The feed credential may not read /v1/snapshot, so a proof can name a
  // separate snapshot token. Fall back to the feed token for a Pool that
  // grants both.
  const token =
    env.TUXPOOL_SNAPSHOT_TOKEN ??
    env.TUXPOOL_CONSUMER_TOKEN ??
    env.TUXPOOL_POOL_TOKEN ??
    "";
  let report: SupplyReport;
  try {
    report =
      url === "" || token === ""
        ? { ok: false, reason: "no pool url or token" }
        : await readSupply(url, token, fetchImpl);
  } catch {
    report = { ok: false, reason: "request failed" };
  }
  err(formatSupply(report));
}

class Interrupted extends Error {
  override name = "Interrupted";
}

const REPLY_TEXT: Record<number, string> = {
  0x01: "general failure",
  0x02: "not allowed",
  0x03: "network unreachable",
  0x04: "host unreachable",
  0x05: "connection refused",
  0x06: "TTL expired",
  0x07: "command not supported",
  0x08: "address type not supported",
};

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** A duration from the environment; an unusable value keeps the default. */
function readMs(raw: string | undefined, fallback: number): number {
  if (raw === undefined || raw.trim() === "") return fallback;
  const value = Number(raw);
  return Number.isFinite(value) && value >= 0 ? Math.floor(value) : fallback;
}

function isAborted(signal: AbortSignal | undefined): boolean {
  return signal?.aborted === true;
}

function raceAbort<T>(promise: Promise<T>, signal: AbortSignal | undefined): Promise<T> {
  if (signal === undefined) return promise;
  if (signal.aborted) return Promise.reject(new Interrupted());
  return new Promise<T>((resolve, reject) => {
    const onAbort = (): void => reject(new Interrupted());
    signal.addEventListener("abort", onAbort, { once: true });
    promise.then(
      (value) => {
        signal.removeEventListener("abort", onAbort);
        resolve(value);
      },
      (error: unknown) => {
        signal.removeEventListener("abort", onAbort);
        reject(error);
      },
    );
  });
}

function replyLabel(code: number): string {
  const text = REPLY_TEXT[code] ?? "unknown reply";
  return `0x${code.toString(16).padStart(2, "0")} ${text}`;
}

/* --- the proof ------------------------------------------------------------ */

async function runProof(options: LiveProofOptions): Promise<number> {
  const env = options.env ?? process.env;
  const out = options.stdout ?? ((line: string) => console.log(line));
  const err = options.stderr ?? ((line: string) => console.error(line));
  const signal = options.signal;

  const url = env.TUXPOOL_POOL_URL ?? "";
  const token = (env.TUXPOOL_CONSUMER_TOKEN ?? env.TUXPOOL_POOL_TOKEN ?? "").trim();
  if (url === "" || token === "") {
    err("cannot-start: set TUXPOOL_POOL_URL and TUXPOOL_CONSUMER_TOKEN in the environment");
    return EXIT_CANNOT_START;
  }
  const echoUrl = env.EXIT_PROBE_URL ?? DEFAULT_ECHO_URL;
  const echo = parseProbeEndpoint(echoUrl);
  if (echo === null) {
    err("cannot-start: EXIT_PROBE_URL must be an http:// URL; https:// needs a TLS client");
    return EXIT_CANNOT_START;
  }
  const supplyTimeout = readMs(env.TUXPOOL_SUPPLY_TIMEOUT_MS, DEFAULT_SUPPLY_TIMEOUT_MS);
  const probeTimeout = readMs(env.TUXPOOL_PROBE_TIMEOUT_MS, DEFAULT_PROBE_TIMEOUT_MS);

  const connectFeed: ConnectFeed =
    options.connectFeed ?? ((config) => connectLeaseClient(config));
  const fetchImpl = options.fetch ?? fetch;

  let feed: LeaseFeed | null = null;
  let lease: ProbeLease | null = null;
  let session: LeaseSession | null = null;
  try {
    try {
      feed = await raceAbort(connectFeed({ url, token, parallel: 1 }), signal);
      const next = await raceAbort(feed.next(supplyTimeout), signal);
      if (next.kind === "timeout") {
        err(`no-supply: the Pool sent no Lease within ${supplyTimeout} ms`);
        await noteSupply(err, env, fetchImpl);
        return EXIT_NO_SUPPLY;
      }
      if (next.kind === "lost") {
        err(`no-supply: the feed lost ${next.id} (${next.reason}) before one was held`);
        await noteSupply(err, env, fetchImpl);
        return EXIT_NO_SUPPLY;
      }
      lease = next.lease;
      session = next.session;
    } catch (error) {
      if (error instanceof Interrupted || isAborted(signal)) {
        err("interrupted: SIGINT before the proof finished");
        return EXIT_INTERRUPTED;
      }
      err(`cannot-start: the Pool feed could not be opened: ${describe(error)}`);
      return EXIT_CANNOT_START;
    }

    const verdict: LeaseProbeResult = await session.probe({
      endpoint: echoUrl,
      timeoutMs: probeTimeout,
      signal,
    });
    if (verdict.ok) {
      out(formatEvidence(lease, verdict.observedIp, echo));
      return EXIT_OK;
    }
    switch (verdict.kind) {
      case "mismatch": {
        out(formatEvidence(lease, verdict.observedIp, echo));
        err(
          `probe-failed: the echo returned ${verdict.observedIp}, ` +
            `not the Lease exit ${verdict.expectedIp}`,
        );
        return EXIT_PROBE_FAILED;
      }
      case "wrong-username": {
        err(
          `wrong-username: the Gateway refused username ${JSON.stringify(verdict.username)}; ` +
            `the Lease id ${JSON.stringify(lease.id)} authenticates, ` +
            "so the Lease username must equal its id",
        );
        return EXIT_WRONG_USERNAME;
      }
      case "wrong-password": {
        err("wrong-password: the Gateway refused the Lease password (the signed token)");
        return EXIT_WRONG_PASSWORD;
      }
      case "connect-refused": {
        err(
          `connect-refused: the Gateway refused CONNECT ${verdict.host}:${verdict.port} ` +
            `(SOCKS reply ${replyLabel(verdict.code)})`,
        );
        return EXIT_CONNECT_REFUSED;
      }
      case "interrupted": {
        err("interrupted: SIGINT before the proof finished");
        return EXIT_INTERRUPTED;
      }
      case "expired": {
        err("probe-failed: the Lease expired before the probe could run");
        return EXIT_PROBE_FAILED;
      }
      case "timeout": {
        err(`probe-failed: ${verdict.detail}`);
        return EXIT_PROBE_FAILED;
      }
      case "failed": {
        err(`probe-failed: ${verdict.detail}`);
        return EXIT_PROBE_FAILED;
      }
      default: {
        const unexpected: never = verdict;
        err(`probe-failed: unexpected verdict ${JSON.stringify(unexpected)}`);
        return EXIT_PROBE_FAILED;
      }
    }
  } finally {
    if (feed !== null) {
      if (lease !== null) {
        feed.release(lease.id);
        await delay(RELEASE_FLUSH_MS);
      }
      feed.close();
    }
  }
}

/**
 * The command. `signal` is injected by tests; when it is absent the process's
 * own SIGINT is wired to an abort so the Lease is released before exit.
 */
export async function main(options: LiveProofOptions = {}): Promise<number> {
  if (options.signal !== undefined) return runProof(options);

  const controller = new AbortController();
  const onSigint = (): void => controller.abort();
  process.once("SIGINT", onSigint);
  try {
    return await runProof({ ...options, signal: controller.signal });
  } finally {
    process.removeListener("SIGINT", onSigint);
  }
}

function isEntrypoint(): boolean {
  const entry = process.argv[1];
  return entry !== undefined && pathToFileURL(entry).href === import.meta.url;
}

if (isEntrypoint()) {
  const code = await main();
  // The feed's WebSocket close handshake can outlive the proof; once stdout has
  // flushed the evidence line, exit so a finished proof never hangs the caller.
  process.exitCode = code;
  await new Promise<void>((resolve) => {
    const force = setTimeout(resolve, 250);
    process.stdout.write("", () => {
      clearTimeout(force);
      resolve();
    });
  });
  process.exit(code);
}
