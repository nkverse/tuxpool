/**
 * The tree pool.
 *
 * One Tuxler session per node. A node's exit is the tunnel its children dial
 * through, so a tree of depth D yields `branch^D` leaves, and every ready exit
 * (the root included) is leasable while its session is held. Depth multiplies
 * rotation budget from level 2 down, because children of the same parent share
 * that parent's egress IP and therefore that parent's bucket.
 *
 * Measured constraints this encodes:
 *   - the relay ignores a second change inside a few seconds -> `pacingMs`
 *   - a "successful" change can return an IP already held -> duplicate retry
 *   - the relay answers a US request with another country -> registry validation
 *   - a change that gets no reply is silence, not refusal -> reconnect and retry
 *   - a parent that cannot carry a tunnel wastes every child login -> gate it
 */
import type { Duplex } from "node:stream";

import { TuxlerSessionError, startSession, type TuxlerSession } from "./tuxler/control.ts";
import type { ProxyConfig } from "./tuxler/proxy.ts";
import {
  XorSocket,
  dialEndpoint,
  exitTunnelDialer,
  tunneledTransport,
  type EndpointResolver,
} from "./tuxler/transport.ts";
import type { TunnelDialer } from "./tuxler/socks.ts";
import { cymruLookup, validateExit } from "./tuxler/validate.ts";
import { changesRemaining } from "./tuxler/account.ts";
import type { ChangeRequest } from "./tuxler/change.ts";
import { IpLedger } from "./ip-ledger.ts";
import { HOME_SUPPLY_KEY, SupplyTracker } from "./supply.ts";
import { MAX_BRANCH } from "./limits.ts";
import { exitIdentity, type BucketDayCounter } from "./pool/protocol.ts";

/** Distinguishes builder instances in the ledger's owner ids. */
let treeSequence = 0;

type NodeStatus = "pending" | "ready" | "dead";

/**
 * What the probe endpoint saw when the exit dialled it.
 *
 * `endpoint` is the probe machinery failing (a non-200, bad JSON), and an endpoint
 * outage must never be mistaken for every exit dying at once. A `timeout` after
 * the tunnel opened is different: one build probe cannot tell an endpoint outage
 * from a blackholed exit, but during hold a timeout outside an all-outage round is
 * the exit failing.
 */
type ProbeKind = "ok" | "mismatch" | "tunnel" | "timeout" | "endpoint";

export interface ProbeEndpoint {
  host: string;
  port: number;
  path: string;
}

export interface ProbeInput {
  /** The node whose exit is being proved, for logging and test fakes. */
  node: string;
  /** The exit address the endpoint must report back. */
  ip: string;
  /** The requested ISO-2 country, or `any`. */
  country: string;
  /** Parsed probe endpoint; `null` when `EXIT_PROBE_URL` is not a usable `http:` URL. */
  endpoint: ProbeEndpoint | null;
  timeoutMs: number;
  /** Open a stream through the exit's own lineage to the probe endpoint. */
  dial: (target: { host: string; port: number }) => Promise<Duplex>;
}

export interface ProbeResult {
  kind: ProbeKind;
  /** The IP the endpoint reported, when it answered with one. */
  ip?: string | null;
  /** The country the endpoint reported, when it answered with one. */
  country?: string | null;
  detail?: string | null;
}

/** The live probe, injected so tests never touch the network. */
export type ProbeFn = (input: ProbeInput) => Promise<ProbeResult>;

export interface TreeNode {
  id: string;
  depth: number;
  parent: string | null;
  children: string[];
  status: NodeStatus;
  ip: string | null;
  port: number | null;
  /** The relay server that serves `port`; the address a consumer must dial. */
  relayHost: string | null;
  country: string | null;
  /** The relay's two-letter country claim; `country` is the display name. */
  countryIso: string | null;
  /** Team Cymru's registry country for the exit prefix; null when not checked. */
  registryCountry: string | null;
  city: string | null;
  changesSpent: number;
  lastError: string | null;
  /** True only while a probe has seen this exit's IP and requested country. */
  probeOk: boolean;
  probedIp: string | null;
  probedCountry: string | null;
  lastProbeAt: number | null;
  probeFailure: string | null;
  /** Consecutive definitive probe failures; reset by any successful probe. */
  probeFailures: number;
}

export interface TreeOptions {
  email: string;
  password: string;
  relayHost?: string;
  /** Where `serverN.ipsharkk.com` resolves. Identity in production; loopback in tests. */
  resolveEndpoint?: EndpointResolver;
  /** Dial every direct Tuxler socket through this proxy; parent-exit hops stay tunneled. */
  proxy?: ProxyConfig;
  /** 0..3. 0 is a single root exit. */
  depth?: number;
  /** Child sessions per node. The relay was measured at >=5 concurrent tunnels per exit. */
  branch?: number;
  /** ISO-2, or "any". */
  country?: string;
  /** Minimum gap between two changes on the same session. */
  pacingMs?: number;
  changeTimeoutMs?: number;
  /**
   * Silence after which a session is unhealthy. Omit to derive it from the relay's
   * TIMEVAL; never set it below the heartbeat (~50 s) or a healthy idle session is
   * killed before the relay speaks.
   */
  silenceMs?: number;
  /**
   * Retries for a rejected country, a dead-on-probe exit, or an incomplete
   * reply. Duplicates and silences get one retry of their own, whatever this
   * says (see `DUPLICATE_RETRIES` and `SILENT_RETRIES` below).
   */
  retries?: number;
  /** How many node builds run at once. */
  concurrency?: number;
  /** Minutes to keep the tree alive after building. 0 builds and stops. */
  holdMinutes?: number;
  /**
   * The duplicate-IP ledger. Share one across every builder in a runner so two
   * roots cannot hand out the same live address; when omitted, the builder keeps
   * its own.
   */
  ledger?: IpLedger;
  /**
   * The change ledger shared across every builder a runner starts. Its home
   * bucket buys roots; every exit's own bucket buys the children dialled through
   * it (see `ChangeLedger`). A `LIMITS` reply with allowance left is a throttle
   * to retry, not an empty bucket.
   */
  changes?: ChangeLedger;
  /**
   * The live exit probe. It is injected so tests never touch the network; the
   * default dials the probe endpoint through the exit's own tunnel.
   */
  probe?: ProbeFn;
  /**
   * The per-Bucket supply tracker. One instance is shared by every builder a slot
   * starts: siblings spend one Bucket, so their strikes and their quiet clock are
   * one number. When omitted the builder keeps its own, like the IP ledger.
   */
  supply?: SupplyTracker;
  /**
   * When true, a builder treats an accepted exit as *acquired* only: the report's
   * owner (the runner, with its shared registry) confirms it as productive once
   * the registry keeps it. That is what makes a registry-shadowed purchase count
   * as an empty purchase instead of resetting the streak.
   */
  supplyConfirmedBySettlement?: boolean;
  /**
   * Whether a definitively dead leaf Child is replaced from its Root's Bucket
   * inside `probeHeld`. Defaults to true. The demand-driven runner turns this off
   * so its demand-gated refill decides whether the death warrants a purchase.
   */
  autoReplaceRetired?: boolean;
  onEvent?: (event: TreeEvent) => void;
}

/**
 * A `LIMITS` reply is a throttle, not an empty bucket, while allowance remains.
 * Live probes got it on `0/10` buckets and it charged nothing.
 */
export function limitIsThrottle(remaining: number | null): boolean {
  return remaining === null || remaining > 0;
}

/** The home bucket's attribution: its egress IP and relay reset instant. */
export interface ChangeLedgerHome {
  /** The runner's own egress IP. */
  bucket?: string | null;
  /** The relay reset instant, used to label the current day window. */
  resetAt?: string | null;
}

type BucketAttribution = Required<ChangeLedgerHome>;

/** The day window a purchase belongs to: the relay reset date, or the UTC date. */
function bucketDayWindow(resetAt: string | null, at: number): string {
  const parsed = resetAt === null ? Number.NaN : Date.parse(resetAt);
  const time = Number.isFinite(parsed) ? parsed : at;
  return new Date(time).toISOString().slice(0, 10);
}

/**
 * Changes the runner may still spend, split the way the relay meters them.
 *
 * A bucket is `(account, egress IP)`, so the children dialled through a root exit
 * spend that exit's bucket, not the home bucket the root was bought from
 * (docs/measurements.md §2). The home bucket therefore pays for depth-0 exits
 * only; every ready node's exit is a bucket for its own children. A bucket stays
 * `null` until a session through the exit reports a meter — and forever on an
 * unmetered account — because the relay's own `LIMITS` reply is then the only gate.
 */
export class ChangeLedger {
  /** The runner's own egress bucket: the only one that buys roots. */
  private home: number | null;
  /** Per-exit buckets, keyed by an instance-qualified node id; absent until reported. */
  private readonly buckets = new Map<string, number | null>();
  /** Changes spent since the slot started, across home and every exit bucket. */
  spent = 0;
  /** In-flight Changes reserved against a Bucket, keyed like the ledger's buckets. */
  private readonly reserved = new Map<string, number>();
  /** The egress IP and relay reset instant behind each paying key. */
  private readonly attributions = new Map<string, BucketAttribution>();
  /** Changes spent and exits acquired, per bucket-day. */
  private readonly bucketDays = new Map<string, BucketDayCounter>();

  constructor(home: number | null, homeBucket: ChangeLedgerHome = {}) {
    this.home = home;
    this.attributions.set(HOME_SUPPLY_KEY, {
      bucket: homeBucket.bucket ?? null,
      resetAt: homeBucket.resetAt ?? null,
    });
  }

  /** Attribute a paying key to its egress bucket and relay reset instant. */
  attribute(
    parentKey: string | null,
    bucket: string | null,
    resetAt: string | null = null,
  ): void {
    const key = parentKey ?? HOME_SUPPLY_KEY;
    const previous = this.attributions.get(key);
    this.attributions.set(key, {
      bucket: bucket ?? previous?.bucket ?? null,
      resetAt: resetAt ?? previous?.resetAt ?? null,
    });
  }

  private bump(parentKey: string | null, field: "changesSpent" | "exitsAcquired"): void {
    const attribution = this.attributions.get(parentKey ?? HOME_SUPPLY_KEY);
    const bucket = attribution?.bucket ?? null;
    const day = bucketDayWindow(attribution?.resetAt ?? null, Date.now());
    const key = JSON.stringify([bucket, day]);
    let counter = this.bucketDays.get(key);
    if (counter === undefined) {
      counter = { bucket, day, changesSpent: 0, exitsAcquired: 0 };
      this.bucketDays.set(key, counter);
    }
    counter[field] += 1;
  }

  /** Count one exit acquired for the bucket that paid for it. */
  acquire(parentKey: string | null): void {
    this.bump(parentKey, "exitsAcquired");
  }

  /** Per bucket-day counters, sorted for a stable report and log line. */
  counters(): BucketDayCounter[] {
    return [...this.bucketDays.values()]
      .map((counter) => ({ ...counter }))
      .sort(
        (left, right) =>
          (left.bucket ?? "").localeCompare(right.bucket ?? "") ||
          left.day.localeCompare(right.day),
      );
  }

  /** The home bucket's live remainder; `null` when the account is unmetered. */
  get homeRemaining(): number | null {
    return this.home;
  }

  /**
   * Allowance left in the bucket that pays for a child of `parentKey`; the home
   * bucket when `parentKey` is null. `null` means unmetered or not yet reported.
   */
  remainingFor(parentKey: string | null): number | null {
    if (parentKey === null) return this.home;
    return this.buckets.get(parentKey) ?? null;
  }

  /**
   * Record the bucket an exit hands to its children. Only the first child session
   * through an exit sees that bucket's opening state; later sessions report their
   * own spend, so overwriting would lose what the earlier children already spent.
   * An unmetered or not-yet-reported figure is not recorded, so a later session
   * can still supply it.
   */
  seed(parentKey: string, remaining: number | null): void {
    if (remaining === null || this.buckets.has(parentKey)) return;
    this.buckets.set(parentKey, remaining);
  }

  /**
   * Reserve one change before asking the relay, so two concurrent children of one
   * Root cannot both pass the allowance gate and overspend the Bucket while their
   * replies are in flight. A metered reply commits the reservation (`commit`); an
   * unmetered or refused request gives it back (`release`).
   *
   * An unknown or unmetered bucket reserves nothing: there is no number to hold.
   */
  reserve(parentKey: string | null): boolean {
    const remaining = this.remainingFor(parentKey);
    if (remaining !== null && remaining <= 0) return false;
    if (remaining !== null) {
      if (parentKey === null) this.home = remaining - 1;
      else this.buckets.set(parentKey, remaining - 1);
      const key = parentKey ?? HOME_SUPPLY_KEY;
      this.reserved.set(key, (this.reserved.get(key) ?? 0) + 1);
    }
    return true;
  }

  /** The relay did not meter the request: put the reserved change back. */
  release(parentKey: string | null): void {
    const key = parentKey ?? HOME_SUPPLY_KEY;
    const count = this.reserved.get(key) ?? 0;
    if (count === 0) return;
    if (count === 1) this.reserved.delete(key);
    else this.reserved.set(key, count - 1);
    const remaining = this.remainingFor(parentKey);
    if (remaining === null) return;
    if (parentKey === null) this.home = remaining + 1;
    else this.buckets.set(parentKey, remaining + 1);
  }

  /** The relay metered the request: the reservation becomes a spent change. */
  commit(parentKey: string | null): void {
    const key = parentKey ?? HOME_SUPPLY_KEY;
    const count = this.reserved.get(key) ?? 0;
    if (count === 1) this.reserved.delete(key);
    else if (count > 1) this.reserved.set(key, count - 1);
    this.spent += 1;
    this.bump(parentKey, "changesSpent");
  }

  /**
   * Total allowance left across the home bucket and every known exit bucket.
   * `null` only when the account itself is unmetered: an unknown exit bucket says
   * nothing about the ones already reported.
   */
  get remaining(): number | null {
    if (this.home === null) return null;
    let total = this.home;
    for (const remaining of this.buckets.values()) {
      if (remaining !== null) total += remaining;
    }
    return total;
  }
}

export interface TreeEvent {
  at: number;
  node: string;
  kind: "spawn" | "ready" | "dead" | "duplicate" | "refused";
  detail: string;
}

export interface TreeReport {
  startedAt: number;
  durationMs: number;
  depthRequested: number;
  depthReached: number;
  branch: number;
  country: string;
  nodes: number;
  ready: number;
  leaves: number;
  leasable: number;
  uniqueIps: number;
  changesSpent: number;
  failures: Record<string, number>;
  /** True when the relay answered this egress with `BANNED_IP_HOSTING`. */
  hostingBanned: boolean;
  byDepth: Array<{ depth: number; nodes: number; ready: number }>;
  exits: Array<{
    id: string;
    depth: number;
    ip: string;
    port: number;
    /** The relay host that serves `port`; `ip` is the residential egress identity. */
    relayHost: string | null;
    country: string | null;
    countryIso: string | null;
    city: string | null;
    /** Every held exit is leasable, including a root that carries children. */
    leasable: boolean;
    /** This exit's direct children, all of which die with it. */
    children: number;
    /** The parent chain to dial first: empty for a root, `[root]` for a child. */
    via: Array<{ relayHost: string; port: number; ip: string }>;
    registryCountry: string | null;
    probeOk: boolean;
    probedIp: string | null;
    probedCountry: string | null;
    lastProbeAt: number | null;
    probeFailure: string | null;
    probeFailures: number;
  }>;
}

interface ExitRef {
  host: string;
  port: number;
}

/** A held exit that left the pool, in the shape the registry unregisters. */
export interface RemovedExit {
  ip: string;
  port: number;
}

/** One hold-time probe sweep across every ready exit. */
export interface ProbeRound {
  probed: number;
  ok: number;
  mismatch: number;
  tunnel: number;
  timeout: number;
  endpoint: number;
  /** True when every probe in the round timed out or never reached the endpoint. */
  outage: boolean;
  /** Exits this round removed, so the runner can unregister them at once. */
  removed: RemovedExit[];
}

const DEFAULTS = {
  relayHost: "server1.ipsharkk.com",
  depth: 3,
  branch: 5,
  country: "US",
  pacingMs: 5_000,
  changeTimeoutMs: 30_000,
  // No silence override on purpose. `startSession` derives it from the relay's
  // announced TIMEVAL (a live session beats every 50 s), and a hard 20 s here was
  // shorter than that heartbeat: a healthy idle session was declared silent and
  // destroyed, taking an in-flight change with it.
  retries: 2,
  concurrency: 4,
  holdMinutes: 0,
  autoReplaceRetired: true,
};

const noop = () => {};

/**
 * How many times one acquisition may be answered with an unmoved request (the
 * relay repeating the exit it just delivered, or `no-change`) before the node is
 * given up. This is deliberately separate from `retries`: an unmoved request
 * spends no Change, so it must not consume the budget meant for a metered failure,
 * but it must still be finite or a relay stuck on one answer would loop forever.
 */
const UNMETERED_RETRIES = 5;

/**
 * Retries one acquisition may spend on a duplicate verdict — a metered Change
 * that returned an address a live owner already holds — or on silence, a
 * Change charged on assumption whose reply was never seen. One retry, not the
 * generic `retries` budget: a second consecutive duplicate or silent, on a
 * fresh draw or a reopened session, names a contended Bucket or a dead relay
 * window rather than this node's bad luck. It also stacks strikes toward
 * saturation (duplicates) and burns scarce home Changes (both) inside a
 * single acquisition. The caller re-attempts with a fresh node on its next
 * pass, so the saved Change still buys a draw; it is not spent in-acquisition.
 */
const DUPLICATE_RETRIES = 1;

/** Silence gets the same one-retry cap as a duplicate verdict, for the same reason. */
const SILENT_RETRIES = 1;

const DEFAULT_EXIT_PROBE_URL = "http://ipwho.is/";
const PROBE_TIMEOUT_MS = 5_000;
/** The probe body is far smaller than this; a bigger one is a broken endpoint. */
const PROBE_MAX_BODY_BYTES = 64 * 1024;
/** Slack for response headers in front of the capped body. */
const PROBE_MAX_HEADER_BYTES = 16 * 1024;

/**
 * Parse `EXIT_PROBE_URL`. Only plain `http:` is supported: the tunnel is raw TCP,
 * so `https:` would need a TLS client layered over it, which the probe does not do.
 */
export function parseProbeEndpoint(raw: string): ProbeEndpoint | null {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return null;
  }
  if (url.protocol !== "http:" || url.hostname === "") return null;
  return {
    host: url.hostname,
    port: url.port === "" ? 80 : Number(url.port),
    path: `${url.pathname === "" ? "/" : url.pathname}${url.search}`,
  };
}

function errorDetail(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * The default probe: a plain HTTP/1.1 GET through the exit's own tunnel.
 *
 * The dial is supplied by the builder, so this opens root -> … -> this exit ->
 * endpoint exactly as a lease would. `Connection: close` and `Content-Length`
 * make the response self-delimiting without an HTTP client library.
 */
export async function defaultProbe(input: ProbeInput): Promise<ProbeResult> {
  const endpoint = input.endpoint;
  if (endpoint === null) {
    return {
      kind: "endpoint",
      detail: "EXIT_PROBE_URL must be an http:// URL; https:// needs a TLS client",
    };
  }

  let stream: Duplex;
  try {
    stream = await input.dial({ host: endpoint.host, port: endpoint.port });
  } catch (error) {
    // The exit path could not open at all: that is the exit failing, not the endpoint.
    return { kind: "tunnel", detail: `dial: ${errorDetail(error)}` };
  }

  const request =
    `GET ${endpoint.path} HTTP/1.1\r\n` +
    `Host: ${endpoint.host}\r\n` +
    `Connection: close\r\n` +
    `User-Agent: tuxpool-exit-probe\r\n\r\n`;

  return new Promise<ProbeResult>((resolve) => {
    let settled = false;
    let buffer = Buffer.alloc(0);

    const finish = (result: ProbeResult): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      stream.destroy();
      resolve(result);
    };

    // This timer settles the promise the caller awaits, so it must not be unref'd.
    // The exit tunnel opened, so a timeout is about this exit; hold still treats an
    // all-timeout round as an endpoint outage rather than retiring the forest.
    const timer = setTimeout(() => finish({ kind: "timeout", detail: "timeout" }), input.timeoutMs);

    const parse = (): void => {
      const headerEnd = buffer.indexOf("\r\n\r\n");
      if (headerEnd === -1) {
        if (buffer.length > PROBE_MAX_HEADER_BYTES) {
          finish({ kind: "endpoint", detail: "response headers too large" });
        }
        return;
      }

      const header = buffer.subarray(0, headerEnd).toString("latin1");
      const lines = header.split("\r\n");
      const status = /^HTTP\/\d\.\d\s+(\d{3})/.exec(lines[0] ?? "");
      if (status === null) {
        finish({ kind: "endpoint", detail: "bad HTTP status line" });
        return;
      }
      const code = Number(status[1]);
      const lengthLine = lines
        .slice(1)
        .find((line: string) => line.toLowerCase().startsWith("content-length:"));
      if (lengthLine === undefined) {
        finish({ kind: "endpoint", detail: "response had no Content-Length" });
        return;
      }
      const length = Number(lengthLine.slice(lengthLine.indexOf(":") + 1).trim());
      if (!Number.isInteger(length) || length < 0) {
        finish({ kind: "endpoint", detail: "response had a bad Content-Length" });
        return;
      }
      if (length > PROBE_MAX_BODY_BYTES) {
        finish({ kind: "endpoint", detail: "response body exceeded the 64 KiB cap" });
        return;
      }
      const bodyStart = headerEnd + 4;
      if (buffer.length < bodyStart + length) return;

      if (code !== 200) {
        finish({ kind: "endpoint", detail: `endpoint answered HTTP ${code}` });
        return;
      }

      let body: unknown;
      try {
        body = JSON.parse(buffer.subarray(bodyStart, bodyStart + length).toString("utf8"));
      } catch {
        finish({ kind: "endpoint", detail: "endpoint body was not JSON" });
        return;
      }
      if (body === null || typeof body !== "object" || Array.isArray(body)) {
        finish({ kind: "endpoint", detail: "endpoint JSON was not an object" });
        return;
      }

      const record = body as Record<string, unknown>;
      const seenIp = typeof record.ip === "string" ? record.ip : null;
      const seenCountry =
        typeof record.country_code === "string" ? record.country_code.toUpperCase() : null;

      if (record.success !== true) {
        finish({
          kind: "mismatch",
          ip: seenIp,
          country: seenCountry,
          detail: "endpoint did not confirm success",
        });
        return;
      }
      if (seenIp !== input.ip) {
        finish({
          kind: "mismatch",
          ip: seenIp,
          country: seenCountry,
          detail: `endpoint saw ip ${seenIp ?? "?"}, expected ${input.ip}`,
        });
        return;
      }
      if (input.country !== "any" && seenCountry !== input.country.toUpperCase()) {
        finish({
          kind: "mismatch",
          ip: seenIp,
          country: seenCountry,
          detail: `endpoint saw ${seenCountry ?? "?"}, expected ${input.country}`,
        });
        return;
      }
      finish({ kind: "ok", ip: seenIp, country: seenCountry });
    };

    stream.on("data", (chunk: Buffer) => {
      buffer = Buffer.concat([buffer, chunk]);
      parse();
    });
    // A stream that closes before the endpoint answers is the tunnel dying, not a
    // wrong exit result the endpoint produced.
    const closed = (): void =>
      finish({ kind: "tunnel", detail: "tunnel closed before the probe answered" });
    stream.on("end", closed);
    stream.on("close", closed);
    stream.on("error", (error: Error) =>
      finish({ kind: "tunnel", detail: `tunnel read: ${errorDetail(error)}` }),
    );

    try {
      stream.write(request);
    } catch (error) {
      finish({ kind: "tunnel", detail: `tunnel write: ${errorDetail(error)}` });
    }
  });
}

/** How long to wait for the account frames that size a freshly opened exit's bucket. */
const SEED_BUCKET_WAIT_MS = 2_000;

/** Open a TCP stream to `target`, tunneled through `exits` in order (root first). */
export async function dialThrough(
  exits: ExitRef[],
  target: ExitRef,
  connectTimeoutMs?: number,
  proxy?: ProxyConfig,
): Promise<Duplex> {
  const first = exits[0] ?? target;
  const timeoutMs = connectTimeoutMs ?? (proxy === undefined ? 9_000 : 15_000);
  const raw = await dialEndpoint(
    { host: first.host, port: first.port },
    timeoutMs,
    proxy,
  );

  let stream: Duplex = new XorSocket(raw);
  const hops = [...exits.slice(1), target];
  for (let index = 0; index < hops.length; index += 1) {
    const hop = hops[index]!;
    stream.write(Buffer.from(`<h>${hop.host}<p>${hop.port}</p></h>`, "latin1"));
    if (index < hops.length - 1) stream = new XorSocket(stream);
  }
  return stream;
}

async function mapLimit<T, R>(
  items: T[],
  limit: number,
  run: (item: T) => Promise<R>,
): Promise<R[]> {
  const out = new Array<R>(items.length);
  let cursor = 0;
  const workers = Array.from({ length: Math.max(1, Math.min(limit, items.length)) }, async () => {
    for (;;) {
      const index = cursor++;
      if (index >= items.length) return;
      out[index] = await run(items[index]!);
    }
  });
  await Promise.all(workers);
  return out;
}

export class TreeBuilder {
  private readonly options: Required<
    Omit<
      TreeOptions,
      "onEvent" | "ledger" | "silenceMs" | "changes" | "resolveEndpoint" | "proxy" | "probe" | "supply" | "supplyConfirmedBySettlement"
    >
  > & {
    onEvent: (e: TreeEvent) => void;
    silenceMs?: number;
    changes?: ChangeLedger;
    resolveEndpoint?: EndpointResolver;
    proxy?: ProxyConfig;
    probe?: ProbeFn;
    supply?: SupplyTracker;
    supplyConfirmedBySettlement?: boolean;
  };
  private readonly nodes = new Map<string, TreeNode>();
  private readonly sessions = new Map<string, TuxlerSession>();
  private readonly exits = new Map<string, ExitRef>();
  private readonly ledger: IpLedger;
  private readonly supply: SupplyTracker;
  private readonly instanceId: number;
  private readonly failures: Record<string, number> = {};
  private readonly tunnelFailures = new Map<string, number>();
  private readonly lookup = cymruLookup();
  private readonly startedAt = Date.now();
  private readonly probeEndpoint: ProbeEndpoint | null;
  private sequence = 0;
  private hostingBanned = false;

  constructor(options: TreeOptions) {
    this.options = {
      ...DEFAULTS,
      ...options,
      onEvent: options.onEvent ?? noop,
    };
    this.ledger = options.ledger ?? new IpLedger();
    this.supply = options.supply ?? new SupplyTracker();
    this.instanceId = treeSequence++;
    this.probeEndpoint = parseProbeEndpoint(
      process.env.EXIT_PROBE_URL ?? DEFAULT_EXIT_PROBE_URL,
    );
  }

  get tree(): TreeNode[] {
    return [...this.nodes.values()];
  }

  private emit(node: string, kind: TreeEvent["kind"], detail: string) {
    this.options.onEvent({ at: Date.now(), node, kind, detail });
  }

  private fail(kind: string) {
    this.failures[kind] = (this.failures[kind] ?? 0) + 1;
  }

  /**
   * A ledger key unique across every builder a runner starts: node ids restart at
   * `root` in each builder, so a bare id would make two roots share one bucket.
   */
  private bucketKey(nodeId: string): string {
    return `${this.instanceId}:${nodeId}`;
  }

  /** The bucket that pays for this node's changes: its parent's, or home for a root. */
  private payingBucket(node: TreeNode): string | null {
    return node.parent === null ? null : this.bucketKey(node.parent);
  }

  /**
   * The supply key that pays for this node's Changes: `home` for a Root, the
   * parent's instance-qualified Bucket for a Child. The runner needs it to charge
   * a registry-shadowed exit to the Bucket that bought it.
   */
  payingSupplyKey(nodeId: string): string | null {
    const node = this.nodes.get(nodeId);
    if (node === undefined) return null;
    return this.payingBucket(node) ?? HOME_SUPPLY_KEY;
  }

  /**
   * The supply key of the Bucket this exit hands to its Children. A live Root's
   * key is a Bucket the slot can still reach, which is what the report's supply
   * summary is taken over.
   */
  ownSupplyKey(nodeId: string): string | null {
    if (!this.nodes.has(nodeId)) return null;
    return this.bucketKey(nodeId);
  }

  /**
   * The bucket that would pay to replace `nodeId`, or `null` when the ledger has
   * no figure for it. Used by the runner's `rotate` gate.
   */
  changeAllowance(nodeId: string): number | null {
    const node = this.nodes.get(nodeId);
    if (node === undefined) return null;
    return this.options.changes?.remainingFor(this.payingBucket(node)) ?? null;
  }

  /** Exits from the root down to `id`, inclusive. */
  private lineage(id: string): ExitRef[] {
    const chain: ExitRef[] = [];
    let cursor: string | null = id;
    while (cursor !== null) {
      const node: TreeNode | undefined = this.nodes.get(cursor);
      if (node === undefined) break;
      const exit = this.exits.get(node.id);
      if (exit !== undefined) chain.unshift(exit);
      cursor = node.parent;
    }
    return chain;
  }

  /**
   * One dialer per ready held Exit, keyed by the Exit's registry key `ip:port`.
   * A child is dialled through its ancestors, exactly as its session was opened,
   * because its relay port answers only from the machine that holds the chain.
   */
  gatewayDials(): Map<string, TunnelDialer> {
    const resolve = this.options.resolveEndpoint;
    const dials = new Map<string, TunnelDialer>();
    for (const node of this.nodes.values()) {
      const exit = this.exits.get(node.id);
      if (node.status !== "ready" || node.ip === null || exit === undefined) continue;
      const chain = node.parent === null ? [] : this.lineage(node.parent);
      const path =
        resolve === undefined ? chain : chain.map((hop) => resolve(hop.host, hop.port));
      dials.set(
        exitIdentity({ ip: node.ip, port: exit.port, source: "tuxler" }),
        exitTunnelDialer({
          relayHosts: [exit.host],
          exitPort: exit.port,
          ...(resolve === undefined ? {} : { resolve }),
          ...(this.options.proxy === undefined ? {} : { proxy: this.options.proxy }),
          ...(node.parent === null
            ? {}
            : { dial: (target) => dialThrough(path, target, undefined, this.options.proxy) }),
        }),
      );
    }
    return dials;
  }

  /**
   * Whether this node's exit is still held and answering. A claim in flight (the
   * node is still `pending`) counts as live, so two concurrent successes on the
   * same address cannot both claim it; a stopped session does not.
   */
  private nodeIsLive(nodeId: string): boolean {
    const node = this.nodes.get(nodeId);
    if (node === undefined || node.status === "dead") return false;
    const session = this.sessions.get(nodeId);
    return session === undefined || session.snapshot().state === "connected";
  }

  /**
   * Wait out the Bucket's quiet window and reserve the next slot in it.
   *
   * The clock belongs to the paying Bucket, not the node: two Children under one
   * Root share it, so they are issued one quiet window apart. The reservation is
   * written synchronously before the wait, so concurrent siblings queue instead of
   * all reading the same old timestamp and colliding.
   */
  private async pace(key: string): Promise<void> {
    const now = Date.now();
    const at = Math.max(now, (this.supply.lastChangeAt(key) ?? 0) + this.options.pacingMs);
    this.supply.noteChange(key, at);
    const wait = at - now;
    if (wait > 0) await new Promise((resolve) => setTimeout(resolve, wait));
  }

  /**
   * Charge a metered Change to the ledger and to the Bucket's issued-IP memory.
   *
   * A Bucket whose ledger reaches zero is spent, so it is marked exhausted here:
   * "spent is spent" is not the same question as the measured empty streak, and a
   * spent Bucket must report `exhausted`, not `filling`.
   */
  private charge(node: TreeNode, key: string, paying: string | null, ip: string | null): void {
    this.options.changes?.commit(paying);
    node.changesSpent += 1;
    if (ip !== null) this.supply.noteIssued(key, ip);
    if (this.options.changes?.remainingFor(paying) === 0) this.supply.noteExhausted(key);
  }

  /**
   * Prove one exit through its own lineage. The dial runs root -> … -> this exit
   * -> probe endpoint, which is the path a lease takes, not a registry lookup.
   */
  private async runProbe(node: TreeNode): Promise<ProbeResult> {
    if (node.ip === null) return { kind: "endpoint", detail: "node has no exit IP" };
    const probe = this.options.probe ?? defaultProbe;
    const input: ProbeInput = {
      node: node.id,
      ip: node.ip,
      country: this.options.country,
      endpoint: this.probeEndpoint,
      timeoutMs: PROBE_TIMEOUT_MS,
      dial: (target) =>
        dialThrough(this.lineage(node.id), target, undefined, this.options.proxy),
    };
    try {
      return await probe(input);
    } catch (error) {
      // A probe that throws is the probe machinery failing, not evidence about the
      // exit, so it is inconclusive like an endpoint failure.
      return { kind: "endpoint", detail: errorDetail(error) };
    }
  }

  /**
   * Fold one probe result into the node's verification state.
   *
   * `countFailure` is decided by the caller, because whether a timeout is definitive
   * depends on the whole round: an all-outage round must not advance any streak.
   * Any non-passing result clears `probeOk`, so an outage never leaves a stale
   * verified state behind.
   */
  private applyProbe(node: TreeNode, result: ProbeResult, countFailure: boolean): void {
    node.lastProbeAt = Date.now();
    if (result.kind === "ok") {
      node.probeOk = true;
      node.probedIp = result.ip ?? node.ip;
      node.probedCountry = result.country ?? null;
      node.probeFailure = null;
      node.probeFailures = 0;
      return;
    }

    node.probeOk = false;
    node.probeFailure = result.detail ?? `probe ${result.kind}`;
    if (result.kind === "mismatch" || result.kind === "tunnel") {
      node.probedIp = result.ip ?? null;
      node.probedCountry = result.country ?? null;
    }
    if (countFailure) node.probeFailures += 1;
  }

  /** Give back an acquired exit whose probe failed, before buying the next one. */
  private discardExit(node: TreeNode): void {
    this.exits.delete(node.id);
    if (node.ip !== null) this.ledger.release(node.ip, `${this.instanceId}:${node.id}`);
    node.ip = null;
    node.port = null;
    node.relayHost = null;
    node.country = null;
    node.countryIso = null;
    node.registryCountry = null;
    node.city = null;
  }

  private async openSession(node: TreeNode): Promise<TuxlerSession> {
    const chain = node.parent === null ? [] : this.lineage(node.parent);
    // Exit hosts are resolved the same way the session's own entry host is: identity
    // in production, loopback under the fake relay.
    const resolve = this.options.resolveEndpoint;
    const path = resolve === undefined ? chain : chain.map((exit) => resolve(exit.host, exit.port));
    return startSession({
      host: this.options.relayHost,
      port: 29_990,
      email: this.options.email,
      password: this.options.password,
      silenceMs: this.options.silenceMs,
      changeTimeoutMs: this.options.changeTimeoutMs,
      resolveEndpoint: this.options.resolveEndpoint,
      ...(this.options.proxy === undefined ? {} : { proxy: this.options.proxy }),
      ...(node.parent === null
        ? {}
        : {
            transport: tunneledTransport((target) =>
              dialThrough(path, target, undefined, this.options.proxy),
            ),
          }),
    });
  }

  private async reopen(node: TreeNode): Promise<TuxlerSession | null> {
    this.sessions.get(node.id)?.stop();
    this.sessions.delete(node.id);
    try {
      const session = await this.openSession(node);
      this.sessions.set(node.id, session);
      return session;
    } catch (error) {
      node.lastError = `login:${(error as Error).message}`;
      this.fail("login");
      this.emit(node.id, "dead", node.lastError);
      return null;
    }
  }

  private async acquire(node: TreeNode): Promise<boolean> {
    const retries = this.options.retries;
    const changes = this.options.changes;
    const paying = this.payingBucket(node);
    // home pays for a Root; an exit's own instance-qualified Bucket pays its Children.
    const key = paying ?? HOME_SUPPLY_KEY;
    let rounds = 0;
    // Unmoved requests are bounded separately: they spend no Change, so they must
    // not eat the budget meant for metered failures, but they must still be finite.
    let unmoved = 0;
    // Duplicate and silent verdicts are capped tighter than `retries` (see
    // DUPLICATE_RETRIES / SILENT_RETRIES): each keeps its own count so one
    // kind cannot borrow the other's retry.
    let duplicates = 0;
    let silents = 0;

    for (;;) {
      const now = Date.now();
      // A saturated or exhausted Bucket never spends another Change. Exhaustion
      // says the relay itself refused; saturation is the measured empty streak.
      const state = this.supply.state(key, now);
      if (state !== "filling") {
        node.status = "dead";
        node.lastError = `supply-${state}`;
        return false;
      }

      // Each change comes out of the bucket that meters it: home pays for a root,
      // an exit's own bucket pays for its children. A zero here is that bucket
      // being spent, not the runner's whole allowance — and a spent Bucket is
      // exhausted, so the report says so instead of "filling".
      const remaining = changes?.remainingFor(paying) ?? null;
      if (changes !== undefined && remaining !== null && remaining <= 0) {
        this.supply.noteExhausted(key);
        node.status = "dead";
        node.lastError = "budget-exhausted";
        return false;
      }
      await this.pace(key);

      const session = this.sessions.get(node.id);
      if (session === undefined) {
        node.status = "dead";
        return false;
      }

      // The allowance this caller saw *before* its reservation. A Bucket with one
      // Change left is not spent, so a transient `limit` on that last Change is a
      // throttle to retry, not evidence that the Bucket has nothing left.
      const allowance = changes?.remainingFor(paying) ?? null;

      // Reserve before asking: siblings share this Bucket, so without a reservation
      // they would all pass the allowance gate and overspend while their replies
      // are in flight. Only a metered reply commits it.
      if (changes !== undefined && !changes.reserve(paying)) {
        this.supply.noteExhausted(key);
        node.status = "dead";
        node.lastError = "budget-exhausted";
        return false;
      }

      const request: ChangeRequest = {
        country: this.options.country,
        city: "any",
        nearby: false,
      };

      let outcome;
      try {
        outcome = await session.requestChange(request, this.options.changeTimeoutMs);
      } catch (error) {
        if (error instanceof TuxlerSessionError && error.reason === "hosting-banned") {
          // The relay refuses exit traffic from a hosting/datacenter egress.
          // No retry or reopen changes that, and no metered change was accepted,
          // so give the reservation back and surface the named refusal.
          changes?.release(paying);
          this.hostingBanned = true;
          this.fail("hosting-banned");
          this.emit(
            node.id,
            "refused",
            "hosting-banned: the relay blocks exit traffic from this egress IP",
          );
          node.status = "dead";
          node.lastError = "hosting-banned";
          return false;
        }
        // Silence is not a refusal, and cannot be proved unmetered, so the probe
        // family's own measurement applies: each attempt costs one Change. Charge
        // it here — never silently — but record no strike: silence says nothing
        // about the Bucket's supply. Re-dial through the same parent and retry.
        this.charge(node, key, paying, null);
        this.fail("silent");
        this.emit(node.id, "dead", `silent: ${(error as Error).message}`);
        if (silents >= SILENT_RETRIES || rounds >= retries) {
          node.status = "dead";
          node.lastError = "silent";
          return false;
        }
        silents += 1;
        rounds += 1;
        if ((await this.reopen(node)) === null) {
          node.status = "dead";
          return false;
        }
        continue;
      }

      if (outcome.kind === "changed" && outcome.port > 0) {
        // The CHANGE reply carries no counter, so metering is inferred from the
        // repeat itself (docs/measurements.md §13): the exit the Bucket last
        // issued, returned again, was not charged by the relay. It is an unmoved
        // request, not an empty purchase: retry after the quiet window, charge
        // nothing, advance no streak.
        if (this.supply.lastIssued(key) === outcome.ip) {
          changes?.release(paying);
          this.fail("unmetered");
          this.emit(node.id, "duplicate", `${outcome.ip} returned unmetered`);
          if (unmoved >= UNMETERED_RETRIES) {
            node.status = "dead";
            node.lastError = "unmetered";
            return false;
          }
          unmoved += 1;
          continue;
        }

        // A new IP is a metered Change. Charge it and remember it before any
        // validation or claim, because the Bucket has spent it either way.
        this.charge(node, key, paying, outcome.ip);

        if (this.options.country !== "any") {
          const verdict = await validateExit({
            ip: outcome.ip,
            countryIso: outcome.location.countryIso,
            lookup: this.lookup,
            requiredCountry: this.options.country,
          });
          if (!verdict.accepted) {
            this.fail(`reject:${verdict.reason}`);
            this.emit(node.id, "refused", `rejected ${outcome.ip}: ${verdict.detail}`);
            if (rounds >= retries) {
              node.status = "dead";
              node.lastError = verdict.reason;
              return false;
            }
            rounds += 1;
            continue;
          }
          node.registryCountry = verdict.asn.country;
        }

        // A duplicate is refused only while its holder is still live. A dead
        // holder is replaced by this newer, working exit instead of blocking it:
        // the relay can return an address whose earlier copy has since died, and
        // that newer connection is the one worth keeping.
        const claim = this.ledger.claim(outcome.ip, {
          id: `${this.instanceId}:${node.id}`,
          isLive: () => this.nodeIsLive(node.id),
        });
        if (claim.kind === "duplicate") {
          this.fail("duplicate");
          this.emit(node.id, "duplicate", `${outcome.ip} held by ${claim.heldBy}`);
          this.supply.noteMeteredEmpty(key, Date.now());
          if (duplicates >= DUPLICATE_RETRIES || rounds >= retries) {
            node.status = "dead";
            node.lastError = "duplicate";
            return false;
          }
          duplicates += 1;
          rounds += 1;
          continue;
        }
        node.ip = outcome.ip;
        node.port = outcome.port;
        node.relayHost = session.snapshot().host;
        node.country = outcome.location.country;
        node.countryIso = outcome.location.countryIso;
        node.city = outcome.location.city;
        // The exit port lives on the relay host this session was redirected to,
        // not on the entry host we dialled. Dialling server1 for it gets ECONNREFUSED.
        // It is set before the probe because the probe's own lineage ends here.
        this.exits.set(node.id, { host: session.snapshot().host, port: outcome.port });

        // The exit is only real if traffic through it reaches the probe endpoint and
        // the endpoint sees this exit's address and requested country. A definitive
        // failure is a rejected change: retry within the same budget, then die.
        const probe = await this.runProbe(node);
        const definitive = probe.kind === "mismatch" || probe.kind === "tunnel";
        this.applyProbe(node, probe, definitive);
        if (definitive) {
          this.fail(`probe:${probe.kind}`);
          this.emit(node.id, "refused", `probe ${probe.kind}: ${node.probeFailure ?? "?"}`);
          this.discardExit(node);
          // Metered, and immediately dead on probe: an empty purchase.
          this.supply.noteMeteredEmpty(key, Date.now());
          if (rounds >= retries) {
            node.status = "dead";
            node.lastError = `probe:${probe.kind}`;
            return false;
          }
          rounds += 1;
          continue;
        }

        // `ok` is verified; an `endpoint` failure is unverified but alive, so an
        // outage does not kill the forest.
        node.status = "ready";
        node.lastError = null;
        // Counting only: a ready held Exit is one acquisition against the Bucket
        // that paid for it, pairing with the metered Change charged above.
        this.options.changes?.acquire(paying);
        // A unique live Exit resets the Bucket's streak and clears its cooldown —
        // but only once the registry has kept it. A slot without a shared registry
        // has no shadowing to wait for, so its builder confirms immediately.
        if (this.options.supplyConfirmedBySettlement !== true) {
          this.supply.noteProductive(key, Date.now());
        }
        this.emit(
          node.id,
          "ready",
          `${outcome.ip} ${outcome.location.country ?? "?"}/${outcome.location.city ?? "?"}`,
        );
        return true;
      }

      if (outcome.kind === "no-change") {
        // The relay says we are already on that exit: no move, no charge, no
        // strike. Retry after the quiet window under the unmoved counter.
        changes?.release(paying);
        this.fail("no-change");
        this.emit(node.id, "refused", `${outcome.tag} — no move, retrying`);
        if (unmoved >= UNMETERED_RETRIES) {
          node.status = "dead";
          node.lastError = "no-change";
          return false;
        }
        unmoved += 1;
        continue;
      }

      if (outcome.kind === "incomplete") {
        // The relay named a success without a port. It cannot be proved unmetered,
        // so it is charged and counted as a metered empty purchase.
        this.charge(node, key, paying, null);
        this.fail("incomplete");
        this.emit(node.id, "refused", `${outcome.tag}: ${outcome.reason}`);
        this.supply.noteMeteredEmpty(key, Date.now());
        if (rounds >= retries) {
          node.status = "dead";
          node.lastError = `incomplete:${outcome.reason}`;
          return false;
        }
        rounds += 1;
        continue;
      }

      // Every remaining outcome (limit, refusal, overload) answered without
      // metering: the reservation goes back.
      changes?.release(paying);

      // A `LIMITS` reply is not always an empty Bucket: the relay returns it on a
      // Bucket with allowance as a throttle and charges nothing. Retry it while
      // allowance remains and the retry budget lasts. Once that budget is spent the
      // relay is the authority: it keeps saying `limit`, so the Bucket is exhausted.
      if (outcome.kind === "limit" && limitIsThrottle(allowance) && rounds < retries) {
        this.fail("limit-throttle");
        this.emit(node.id, "refused", `${outcome.tag} — throttled, retrying`);
        rounds += 1;
        if ((await this.reopen(node)) === null) {
          node.status = "dead";
          return false;
        }
        continue;
      }

      // Only `limit` reaches here after the throttle branch above, so any `limit`
      // now is exhausted. `not-available` and `not-entitled` refuse the Bucket
      // outright, and `exit-unavailable …_AND_YOU_HAVE_REACHED_LIMITS` says the
      // same. Exhausted is not saturated: no retry until a reset.
      const bucketExhausted =
        outcome.kind === "limit" ||
        outcome.kind === "not-available" ||
        outcome.kind === "not-entitled" ||
        (outcome.kind === "exit-unavailable" && outcome.limitReached);

      node.lastError = `${outcome.kind}:${outcome.tag}`;
      this.fail(outcome.kind);
      this.emit(node.id, "refused", node.lastError);
      if (bucketExhausted) {
        this.supply.noteExhausted(key);
        node.lastError = `supply-exhausted:${outcome.kind}`;
      }
      // A refusal is terminal for this node: the bucket either has no supply or
      // no budget, and retrying in place only spends more.
      node.status = "dead";
      return false;
    }
  }

  /**
   * Learn the bucket an exit hands to its children from the first session dialled
   * through it. `LOGIN_FINISHED` lands before the account frames, so a bare read
   * races them; the wait is short next to a login that already took ~1.7 s.
   */
  private async seedBucket(parent: TreeNode, session: TuxlerSession): Promise<void> {
    const changes = this.options.changes;
    if (changes === undefined) return;
    const key = this.bucketKey(parent.id);
    const parentIp = this.nodes.get(parent.id)?.ip ?? null;
    const account = session.snapshot().account;
    changes.attribute(key, parentIp, account.resetAt);
    // An unmetered account has no per-exit figure worth reading.
    if (changes.homeRemaining === null) return;
    const deadline = Date.now() + SEED_BUCKET_WAIT_MS;
    for (;;) {
      const remaining = changesRemaining(session.snapshot().account);
      if (remaining !== null) {
        changes.attribute(key, parentIp, session.snapshot().account.resetAt);
        changes.seed(key, remaining);
        return;
      }
      // A relay that never reports leaves the bucket unknown, and then only its
      // own `LIMITS` reply gates the spend.
      if (session.snapshot().state !== "connected" || Date.now() >= deadline) return;
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
  }

  private async spawn(parent: TreeNode | null): Promise<TreeNode | null> {
    const id = parent === null ? "root" : `${parent.id}/${this.sequence++}`;
    const node: TreeNode = {
      id,
      depth: parent === null ? 0 : parent.depth + 1,
      parent: parent?.id ?? null,
      children: [],
      status: "pending",
      ip: null,
      port: null,
      relayHost: null,
      country: null,
      countryIso: null,
      registryCountry: null,
      city: null,
      changesSpent: 0,
      lastError: null,
      probeOk: false,
      probedIp: null,
      probedCountry: null,
      lastProbeAt: null,
      probeFailure: null,
      probeFailures: 0,
    };
    this.nodes.set(id, node);

    if (parent !== null && (this.tunnelFailures.get(parent.id) ?? 0) >= 2) {
      node.status = "dead";
      node.lastError = `parent ${parent.id} refused two child logins`;
      this.fail("bad-parent");
      this.emit(id, "dead", node.lastError);
      return null;
    }

    // Checked before a login: a spent bucket should not open a session or spend a
    // change it can never send. Other roots continue while home still has allowance.
    const paying = this.options.changes?.remainingFor(this.payingBucket(node)) ?? null;
    if (this.options.changes !== undefined && paying !== null && paying <= 0) {
      node.status = "dead";
      node.lastError = "budget-exhausted";
      this.emit(id, "dead", node.lastError);
      return null;
    }

    this.emit(
      id,
      "spawn",
      parent === null ? `direct to ${this.options.relayHost}` : `via ${node.depth} exit(s)`,
    );

    try {
      const session = await this.openSession(node);
      this.sessions.set(id, session);
      // A session dialled through an exit is metered on that exit's address, so it
      // is the first honest reading of the bucket its siblings and children spend.
      if (parent !== null) await this.seedBucket(parent, session);
    } catch (error) {
      if (error instanceof TuxlerSessionError && error.reason === "hosting-banned") {
        this.hostingBanned = true;
        this.fail("hosting-banned");
        node.status = "dead";
        node.lastError = "hosting-banned";
        this.emit(
          id,
          "refused",
          "hosting-banned: the relay blocks exit traffic from this egress IP",
        );
        return null;
      }
      node.status = "dead";
      node.lastError = `login:${(error as Error).message}`;
      this.fail("login");
      if (parent !== null) {
        // A failed child login is the only honest test of "can this exit tunnel".
        // Logins are free, so two refusals are cheaper than a synthetic probe that
        // disagrees with the real path.
        this.tunnelFailures.set(parent.id, (this.tunnelFailures.get(parent.id) ?? 0) + 1);
      }
      this.emit(id, "dead", node.lastError);
      return null;
    }

    return (await this.acquire(node)) ? node : null;
  }

  async build(): Promise<TreeReport> {
    const root = await this.spawn(null);
    const levels = new Map<number, TreeNode[]>();
    if (root === null) {
      return this.report(0);
    }
    levels.set(0, [root]);

    for (let depth = 1; depth <= this.options.depth; depth += 1) {
      const parents = levels.get(depth - 1) ?? [];
      if (parents.length === 0) break;

      const requests: TreeNode[] = [];
      for (const parent of parents) {
        for (let index = 0; index < this.options.branch; index += 1) {
          requests.push(parent);
        }
      }

      const built = await mapLimit(requests, this.options.concurrency, (parent) => this.spawn(parent));
      const children = built.filter((node): node is TreeNode => node !== null);
      for (const child of children) {
        this.nodes.get(child.parent!)?.children.push(child.id);
      }
      if (children.length === 0) break;
      levels.set(depth, children);
    }

    const reached = Math.max(
      ...nodesDepth([...this.nodes.values()]),
      -1,
    );
    return this.report(reached);
  }

  /**
   * The parent chain a consumer must dial before this exit's own port, root first.
   * A root has no via; a child is only reachable through its parent, so its record
   * carries the chain rather than pretending the port is standalone.
   */
  private viaFor(node: TreeNode): Array<{ relayHost: string; port: number; ip: string }> {
    const hops: Array<{ relayHost: string; port: number; ip: string }> = [];
    let parentId = node.parent;
    while (parentId !== null) {
      const parent = this.nodes.get(parentId);
      if (
        parent === undefined ||
        parent.relayHost === null ||
        parent.port === null ||
        parent.ip === null
      ) {
        break;
      }
      hops.unshift({ relayHost: parent.relayHost, port: parent.port, ip: parent.ip });
      parentId = parent.parent;
    }
    return hops;
  }

  private report(depthReached: number): TreeReport {
    const nodes = [...this.nodes.values()];
    const ready = nodes.filter((node) => node.status === "ready");
    const leaves = ready.filter((node) => node.children.length === 0);
    // A root is a standalone exit while its session is held, so every ready exit
    // is leasable, not just the childless ones.
    const readyExits = ready.filter((node) => node.ip !== null && node.port !== null);
    const byDepth = [...new Set(nodes.map((node) => node.depth))]
      .sort((a, b) => a - b)
      .map((depth) => ({
        depth,
        nodes: nodes.filter((node) => node.depth === depth).length,
        ready: ready.filter((node) => node.depth === depth).length,
      }));

    return {
      startedAt: this.startedAt,
      durationMs: Date.now() - this.startedAt,
      depthRequested: this.options.depth,
      depthReached,
      branch: this.options.branch,
      country: this.options.country,
      nodes: nodes.length,
      ready: ready.length,
      leaves: leaves.length,
      leasable: ready.filter((node) => this.exits.has(node.id)).length,
      uniqueIps: new Set(
        ready.filter((node) => node.ip !== null).map((node) => node.ip),
      ).size,
      changesSpent: nodes.reduce((total, node) => total + node.changesSpent, 0),
      failures: { ...this.failures },
      hostingBanned: this.hostingBanned,
      byDepth,
      exits: readyExits.map((node) => ({
        id: node.id,
        depth: node.depth,
        ip: node.ip!,
        port: node.port!,
        relayHost: node.relayHost,
        country: node.country,
        countryIso: node.countryIso,
        city: node.city,
        leasable: this.exits.has(node.id),
        children: node.children.length,
        via: this.viaFor(node),
        registryCountry: node.registryCountry,
        probeOk: node.probeOk,
        probedIp: node.probedIp,
        probedCountry: node.probedCountry,
        lastProbeAt: node.lastProbeAt,
        probeFailure: node.probeFailure,
        probeFailures: node.probeFailures,
      })),
    };
  }

  snapshot(): TreeReport {
    return this.report(Math.max(...nodesDepth([...this.nodes.values()]), -1));
  }

  /**
   * Remove a ready exit the shared registry shadowed.
   *
   * Leaf only: dropping a parent would strand the children dialled through it, so
   * the runner drops a productive root with `dropSubtree` instead. The leaf's
   * session and tunnel are released, and its IP is handed back to the ledger, so it
   * stops being leasable or held.
   */
  dropNode(nodeId: string): void {
    const node = this.nodes.get(nodeId);
    if (node === undefined || node.children.length > 0) return;
    node.status = "dead";
    node.lastError = "duplicate:shadowed";
    this.sessions.get(nodeId)?.stop();
    this.sessions.delete(nodeId);
    this.exits.delete(nodeId);
    if (node.ip !== null) this.ledger.release(node.ip, `${this.instanceId}:${node.id}`);
  }

  /**
   * Drop a node and everything under it: a failed tunnel cannot serve the children
   * dialled through it, so keeping them would only strand their sessions.
   *
   * Returns every `{ ip, port }` that left the pool so the runner can unregister
   * them now rather than let a heartbeat keep a dead address alive.
   */
  dropSubtree(nodeId: string): RemovedExit[] {
    const root = this.nodes.get(nodeId);
    if (root === undefined) return [];

    const ids: string[] = [];
    const collect = (id: string): void => {
      const node = this.nodes.get(id);
      if (node === undefined) return;
      ids.push(id);
      for (const child of node.children) collect(child);
    };
    collect(nodeId);

    const removed: RemovedExit[] = [];
    for (const id of ids) {
      const node = this.nodes.get(id)!;
      if (node.ip !== null && node.port !== null) {
        removed.push({ ip: node.ip, port: node.port });
      }
      node.status = "dead";
      node.lastError = node.lastError ?? "probe:retired";
      this.sessions.get(id)?.stop();
      this.sessions.delete(id);
      this.exits.delete(id);
      if (node.ip !== null) this.ledger.release(node.ip, `${this.instanceId}:${node.id}`);
    }

    // A dropped child must not remain in its parent's list, or the tree would keep
    // dialling through an address that is gone.
    if (root.parent !== null) {
      const parent = this.nodes.get(root.parent);
      if (parent !== undefined) {
        const index = parent.children.indexOf(nodeId);
        if (index !== -1) parent.children.splice(index, 1);
      }
    }
    return removed;
  }

  /**
   * Retire a node after two consecutive definitive probe failures.
   *
   * A leaf can be bought again under the same parent when that parent's bucket
   * still has allowance; otherwise it is dropped. A parent (a root, or any node
   * with children) is never replaced, because replacing a tunnel strands the
   * children dialled through it, so its whole subtree goes.
   */
  private async retire(node: TreeNode): Promise<RemovedExit[]> {
    const old = node.ip !== null && node.port !== null ? { ip: node.ip, port: node.port } : null;
    // The definitive-death event: emitted while the node is still held, so a
    // listener can capture the exit it must unregister in the same turn.
    if (old !== null) this.emit(node.id, "dead", node.probeFailure ?? "probe:retired");

    if (
      this.options.autoReplaceRetired &&
      node.children.length === 0 &&
      node.parent !== null
    ) {
      const allowance = this.options.changes?.remainingFor(this.payingBucket(node)) ?? null;
      // `null` is unmetered or unknown; only a reported zero forbids a replacement.
      if (allowance === null || allowance > 0) {
        // `replace` drops the old leaf before it buys; a null result means the buy
        // failed and the leaf is already gone, so it is a drop either way.
        await this.replace(node.id);
        return old === null ? [] : [old];
      }
    }

    return this.dropSubtree(node.id);
  }

  /**
   * Probe every ready exit through its own tunnel, at most four at once.
   *
   * A successful probe resets the failure streak. Two consecutive definitive
   * failures retire the node. An outage is decided from the whole round first: when
   * every probe timed out or never reached the endpoint, the probe path is the
   * problem, not the forest. Such a round counts nothing and retires nobody, but it
   * still clears `probeOk` so no stale verified state survives.
   */
  async probeHeld(): Promise<ProbeRound> {
    const ready = [...this.nodes.values()].filter((node) => node.status === "ready");
    const results = await mapLimit(ready, 4, (node) => this.runProbe(node));

    const counts = { ok: 0, mismatch: 0, tunnel: 0, timeout: 0, endpoint: 0 };
    for (const result of results) counts[result.kind] += 1;
    const outage =
      results.length > 0 &&
      results.every((result) => result.kind === "endpoint" || result.kind === "timeout");

    const removed: RemovedExit[] = [];
    for (let index = 0; index < ready.length; index += 1) {
      const node = ready[index]!;
      const result = results[index]!;
      // In an outage, nothing is evidence about the exit: clear the verdict but
      // never advance a failure streak.
      if (outage) {
        this.applyProbe(node, result, false);
        continue;
      }
      const definitive =
        result.kind === "mismatch" || result.kind === "tunnel" || result.kind === "timeout";
      this.applyProbe(node, result, definitive);
      if (!definitive) continue;
      if (node.probeFailures < 2) continue;
      removed.push(...(await this.retire(node)));
    }

    return { probed: ready.length, ...counts, outage, removed };
  }

  /**
   * Buy one more Child for a ready Root, up to `MAX_BRANCH`.
   *
   * This is growth, not restoration: it goes through `spawn(parent)` exactly like
   * the initial fan-out, so pacing on the Root's Bucket, the Change reservation,
   * the supply strikes, the ledger claim and the probe all apply. Only a live
   * depth-0 node can carry a Child; a missing, dead or deeper node is refused with
   * no purchase.
   */
  async addChild(parentId: string): Promise<TreeNode | null> {
    const parent = this.nodes.get(parentId);
    if (parent === undefined || parent.status !== "ready" || parent.depth !== 0) return null;
    if (parent.children.length >= MAX_BRANCH) return null;

    const child = await this.spawn(parent);
    if (child === null) return null;
    parent.children.push(child.id);
    return child;
  }

  /**
   * Replace one ready leaf with a fresh exit under the same parent.
   *
   * Used by the cockpit's `rotate` command: the old leaf's session and tunnel are
   * released (dropNode), then a new child is bought for the same parent. A parent
   * cannot be replaced — dropping a tunnel strands its children — so it returns null.
   */
  async replace(nodeId: string): Promise<TreeNode | null> {
    const node = this.nodes.get(nodeId);
    if (node === undefined || node.status !== "ready" || node.children.length > 0) return null;

    const parent = node.parent === null ? null : (this.nodes.get(node.parent) ?? null);
    this.dropNode(nodeId);
    if (parent !== null) {
      const index = parent.children.indexOf(nodeId);
      if (index !== -1) parent.children.splice(index, 1);
    }

    const replacement = await this.spawn(parent);
    if (replacement === null) return null;
    // Roots are re-linked by `build`'s level map; only children live in a parent's
    // `children` array, and spend keeps its budget through `spawn`.
    if (parent !== null) parent.children.push(replacement.id);
    return replacement;
  }

  stop() {
    for (const session of this.sessions.values()) {
      try {
        session.stop();
      } catch {
        /* closing a broken session must not stop the rest */
      }
    }
    // Hand the addresses back so a later builder on the same ledger can claim a
    // still-good one instead of seeing a holder that never answers again.
    for (const node of this.nodes.values()) {
      if (node.ip !== null) this.ledger.release(node.ip, `${this.instanceId}:${node.id}`);
    }
    this.sessions.clear();
  }
}

function nodesDepth(nodes: TreeNode[]): number[] {
  return nodes.filter((node) => node.status === "ready").map((node) => node.depth);
}

export async function buildTree(options: TreeOptions): Promise<TreeReport> {
  const builder = new TreeBuilder(options);
  try {
    const report = await builder.build();
    if ((options.holdMinutes ?? 0) > 0) {
      await new Promise((resolve) => setTimeout(resolve, (options.holdMinutes ?? 0) * 60_000));
      return builder.snapshot();
    }
    return report;
  } finally {
    builder.stop();
  }
}
