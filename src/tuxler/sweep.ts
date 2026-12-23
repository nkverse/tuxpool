/**
 * Stage 1 proxy sweep: pick candidate proxies from stormsia's free list, ask
 * Tuxler only to log in through each, and stop at the first proxy whose client IP
 * Tuxler does not refuse as hosting.
 *
 * A login spends no Tuxler change, so the sweep is free on the Tuxler account.
 * The stormsia JSON has no residential flag. Rows with a country name as
 * `auth_user` and a null `auth_pass` are bogus metadata (`socks5://TH@ip`) and
 * are dialed with no authentication; rows with a non-empty `auth_pass` carry the
 * proxy's real credentials and are dialed with them, never logging or echoing
 * those credentials.
 *
 * Pass condition (measured 2026-12-21): Tuxler currently sends no positive
 * `UNBANNED_IP_HOSTING` frame even on a direct residential login; it only sends
 * `BANNED_IP_HOSTING` for a hosting egress. So a candidate passes when login and
 * account frames arrived, the session stayed connected, no `BANNED_IP_HOSTING`
 * arrived through a short settle window after `YOUR_IP`, `YOUR_IP` is NOT the
 * runner's own direct egress IP (the proxy actually carried the session; stormsia's
 * advertised `out_ip` is stale for multi-exit proxies and stays informational),
 * and the bucket on that egress IP is fresh (`changesUsed === 0`). The runner
 * refuses any bucket with changes already spent (`egress-ip-reused`), so skipping
 * spent buckets here keeps the sweep from reselecting a reused proxy every cycle.
 * A slow login is rejected, and after the login passes the proxy must carry
 * three consecutive fresh connections to Tuxler's entry host (the runner
 * immediately needs further connections; a free proxy that works once can stall
 * the slot's bucket read or root logins). Production also excludes a running
 * slot's previous bucket egress IP so a flaky zero-spend proxy is not reselected.
 * Stage 2 proves real exit traffic.
 */
import net from "node:net";
import {
  proxyKeyFromExitIdentity,
  type ProxyCandidateRecord,
} from "@tuxpool/protocol";
import {
  TuxlerSessionError,
  startSession,
  type SessionSnapshot,
  type TuxlerSession,
} from "./control";
import { ControlReader } from "./frames";
import {
  connectViaProxy,
  formatProxyKey,
  formatProxyLabel,
  formatProxyUrl,
  parseProxyUrl,
  type ProxyConfig,
  type ProxyProtocol,
} from "./proxy";
import { classifyAsn, type AsnClass } from "./validate";

const STORMSIA_FEED_URL =
  "https://raw.githubusercontent.com/stormsia/proxy-list/main/data/proxies.json";
const MONOSANS_FEED_URL =
  "https://raw.githubusercontent.com/monosans/proxy-list/main/proxies.json";
const PROXYSCRAPE_FEED_URL =
  "https://raw.githubusercontent.com/ProxyScrape/free-proxy-list/main/proxies/all/data.json";
const PROXY_MONSTER_FEED_URL =
  "https://raw.githubusercontent.com/proxy-monster/free-proxy-list/main/all.json";
const IPLOCATE_FEED_URL =
  "https://raw.githubusercontent.com/iplocate/free-proxy-list/main/all-proxies.txt";

export interface SweepFeed {
  /** Stable, credential-free name used in logs and source attribution. */
  name: string;
  url: string;
  /** Protocol assumed for plain `ip:port` lines with no scheme. Defaults to http. */
  defaultProtocol?: ProxyProtocol;
}

/**
 * The built-in open-source proxy feeds, fetched best-effort. One dead or slow
 * source never fails the sweep while another yields usable candidates.
 */
export const SWEEP_FEED_REGISTRY: readonly SweepFeed[] = [
  { name: "stormsia", url: STORMSIA_FEED_URL },
  { name: "monosans", url: MONOSANS_FEED_URL, defaultProtocol: "http" },
  { name: "proxyscrape", url: PROXYSCRAPE_FEED_URL },
  { name: "proxy-monster", url: PROXY_MONSTER_FEED_URL },
  { name: "iplocate", url: IPLOCATE_FEED_URL, defaultProtocol: "http" },
];

export const SWEEP_DEFAULT_LIMIT = 150;
export const SWEEP_DEFAULT_CONCURRENCY = 8;
export const SWEEP_DEFAULT_TIME_BOX_MS = 6 * 60_000;
export const SWEEP_FEED_FETCH_TIMEOUT_MS = 30_000;
export const SWEEP_DEFAULT_VERDICT_TIMEOUT_MS = 12_000;
export const SWEEP_DEFAULT_STAGE_TIMEOUT_MS = 25_000;
export const SWEEP_DEFAULT_MAX_PROBE_MS = 30_000;
export const SWEEP_DEFAULT_CONFIRM_TIMEOUT_MS = 12_000;
export const SWEEP_DEFAULT_CONFIRM_CONNECTIONS = 3;
export const SWEEP_DEFAULT_MAX_CONNECT_ATTEMPTS = 3;
export const SWEEP_DEFAULT_CONNECT_TIMEOUT_MS = 10_000;
const SWEEP_DEFAULT_SETTLE_MS = 250;

export interface SweepCandidate {
  proxy: ProxyConfig;
  /** Credential-free URL, safe to log. */
  url: string;
  /** Full URL including credentials when the feed supplied real auth; never log it. */
  proxyUrl: string;
  protocol: ProxyProtocol;
  country: string | null;
  asnOrg: string | null;
  /** The proxy's advertised external IP from the feed; informational only. */
  outIp: string | null;
  rttMs: number | null;
  uptimePct: number | null;
  asnClass: AsnClass;
  /** Feed registry name that produced this candidate, when known. */
  source?: string;
}

const ASN_TIER: Record<AsnClass, number> = {
  consumer: 0,
  unclassifiable: 1,
  hosting: 2,
};

function rankCandidates(left: SweepCandidate, right: SweepCandidate): number {
  const tier = ASN_TIER[left.asnClass] - ASN_TIER[right.asnClass];
  if (tier !== 0) return tier;
  const uptimeLeft = left.uptimePct ?? -1;
  const uptimeRight = right.uptimePct ?? -1;
  if (uptimeLeft !== uptimeRight) return uptimeRight - uptimeLeft;
  const rttLeft = left.rttMs ?? Number.POSITIVE_INFINITY;
  const rttRight = right.rttMs ?? Number.POSITIVE_INFINITY;
  if (rttLeft !== rttRight) return rttLeft - rttRight;
  const host = left.proxy.host.localeCompare(right.proxy.host);
  return host !== 0 ? host : left.proxy.port - right.proxy.port;
}

function rowString(row: Record<string, unknown>, names: readonly string[]): string | null {
  for (const name of names) {
    const value = row[name];
    if (typeof value === "string") {
      const trimmed = value.trim();
      if (trimmed !== "") return trimmed;
    }
  }
  return null;
}

function rowNumber(row: Record<string, unknown>, names: readonly string[]): number | null {
  for (const name of names) {
    const value = row[name];
    if (typeof value === "number" && Number.isFinite(value)) return value;
    if (typeof value === "string" && /^\d+(?:\.\d+)?$/.test(value.trim())) {
      return Number(value.trim());
    }
  }
  return null;
}

function normalizeProtocol(value: unknown): ProxyProtocol | null {
  if (typeof value !== "string") return null;
  const lower = value.trim().toLowerCase();
  if (lower === "socks5" || lower === "socks5h") return "socks5";
  if (lower === "http" || lower === "https") return "http";
  return null;
}

function jsonCandidate(
  raw: unknown,
  source: string | undefined,
  defaultProtocol: ProxyProtocol,
): SweepCandidate | null {
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) return null;
  const row = raw as Record<string, unknown>;
  // The stormsia list marks dead rows with another state. Its alive rows, and
  // feeds that omit the field entirely, are both eligible.
  if ("state" in row && row.state !== "alive") return null;

  let proxy: ProxyConfig | null = null;
  const ip = rowString(row, ["ip", "host", "address"]);
  const port = rowNumber(row, ["port"]);
  if (ip !== null && net.isIP(ip) !== 0 && port !== null) {
    if (!Number.isInteger(port) || port < 1 || port > 65_535) return null;
    const protocolRaw = rowString(row, ["protocol", "proxy_type", "proxyType", "type", "scheme"]);
    const protocols = Array.isArray(row.protocols) ? row.protocols : null;
    const rawProtocol = protocolRaw ?? (protocols === null ? null : String(protocols[0] ?? ""));
    const protocol =
      rawProtocol === null ? defaultProtocol : normalizeProtocol(rawProtocol);
    if (protocol === null) return null;
    const authUser = rowString(row, ["auth_user", "username", "user", "userName", "login"]);
    const authPass = rowString(row, ["auth_pass", "password", "pass", "pwd"]);
    proxy = {
      protocol,
      host: ip,
      port,
      ...(authUser !== null && authPass !== null
        ? { username: authUser, password: authPass }
        : {}),
    };
  } else {
    const urlText = rowString(row, ["url", "proxyUrl", "proxy_url", "proxy"]);
    if (urlText !== null && urlText.includes("://")) {
      try {
        proxy = parseProxyUrl(urlText);
      } catch {
        proxy = null;
      }
    }
  }
  if (proxy === null || net.isIP(proxy.host) === 0) return null;

  const nestedAsn =
    row.asn !== null && typeof row.asn === "object" && !Array.isArray(row.asn)
      ? (row.asn as Record<string, unknown>)
      : null;
  const asnOrg =
    rowString(row, [
      "asn_org",
      "asnOrg",
      "asn_name",
      "asnName",
      "org",
      "isp",
      "organization",
    ]) ??
    (nestedAsn === null
      ? null
      : rowString(nestedAsn, ["autonomous_system_organization", "organization", "name"]));
  const asnInteger =
    rowNumber(row, ["asn", "asn_number", "asnNumber"]) ??
    (nestedAsn === null
      ? null
      : rowNumber(nestedAsn, ["autonomous_system_number", "number"]));
  const asnText = rowString(row, ["asn"]);
  const asn =
    asnInteger ??
    (asnText !== null && /^as\d+$/i.test(asnText) ? Number(asnText.slice(2)) : 0);
  const asnClass = classifyAsn({ asn, prefix: "", country: null, name: asnOrg });
  const geolocation =
    row.geolocation !== null &&
    typeof row.geolocation === "object" &&
    !Array.isArray(row.geolocation)
      ? (row.geolocation as Record<string, unknown>)
      : null;
  const geoCountry = geolocation?.country;
  const country =
    rowString(row, ["country", "country_code", "countryCode"]) ??
    (typeof geoCountry === "string"
      ? geoCountry.trim() || null
      : geoCountry !== null &&
          typeof geoCountry === "object" &&
          !Array.isArray(geoCountry)
        ? rowString(geoCountry as Record<string, unknown>, ["iso_code", "code"])
        : null);
  return {
    proxy,
    url: formatProxyLabel(proxy),
    proxyUrl: formatProxyUrl(proxy),
    protocol: proxy.protocol,
    country,
    asnOrg,
    outIp: rowString(row, ["out_ip", "outIp", "external_ip"]),
    rttMs: rowNumber(row, ["rtt_total_ms", "rttMs", "latency", "latency_ms", "latencyMs"]),
    uptimePct: rowNumber(row, [
      "uptime_pct",
      "uptimePct",
      "uptime_percent",
      "uptime",
      "reliability",
    ]),
    asnClass,
    ...(source === undefined ? {} : { source }),
  };
}

/** Parse JSON feed rows (array or `{proxies:[...]}` wrapper) into candidates. */
export function normalizeFeedJson(
  value: unknown,
  source?: string,
  defaultProtocol: ProxyProtocol = "http",
): SweepCandidate[] {
  let rows: unknown[] | null = null;
  if (Array.isArray(value)) rows = value;
  else if (value !== null && typeof value === "object") {
    const wrapper = value as Record<string, unknown>;
    if (Array.isArray(wrapper.proxies)) rows = wrapper.proxies;
    else if (Array.isArray(wrapper.data)) rows = wrapper.data;
  }
  if (rows === null) return [];
  const out: SweepCandidate[] = [];
  for (const raw of rows) {
    const candidate = jsonCandidate(raw, source, defaultProtocol);
    if (candidate !== null) out.push(candidate);
  }
  return out;
}

function looksLikeHtml(text: string): boolean {
  return /<(?:!doctype\s+html|html|head|body|table|tr|td|thead|tbody)\b/i.test(text);
}

function looksLikeClashOrV2RayYaml(text: string): boolean {
  if (!/^\s*(?:proxies|proxy-providers|outbounds|proxy-groups)\s*:/m.test(text)) return false;
  return /^\s*(?:-\s*)?(?:type|server|protocol|name)\s*:/m.test(text);
}

/**
 * Parse plain-text feed lines: `ip:port`, `scheme://ip:port`, and
 * `user:pass@host:port` (optionally with a scheme). HTML tables and Clash or
 * V2Ray YAML are skipped without producing candidates or throwing.
 */
export function normalizeFeedText(
  text: string,
  source?: string,
  defaultProtocol: ProxyProtocol = "http",
): SweepCandidate[] {
  if (looksLikeHtml(text) || looksLikeClashOrV2RayYaml(text)) return [];
  const out: SweepCandidate[] = [];
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (line === "" || line.startsWith("#") || line.startsWith("//")) continue;
    if (/[<>{}]/.test(line)) continue;
    try {
      let parsed: ProxyConfig;
      if (line.includes("://")) {
        parsed = parseProxyUrl(line);
      } else {
        parsed = parseProxyUrl(`${defaultProtocol}://${line}`);
      }
      if (net.isIP(parsed.host) === 0) continue;
      out.push({
        proxy: parsed,
        url: formatProxyLabel(parsed),
        proxyUrl: formatProxyUrl(parsed),
        protocol: parsed.protocol,
        country: null,
        asnOrg: null,
        outIp: null,
        rttMs: null,
        uptimePct: null,
        asnClass: classifyAsn({ asn: 0, prefix: "", country: null, name: null }),
        ...(source === undefined ? {} : { source }),
      });
    } catch {
      // A malformed line is skipped silently: never echo it, because it may
      // carry proxy credentials.
    }
  }
  return out;
}

/** Normalize one feed body, whether it arrived as parsed JSON or raw text. */
export function normalizeFeedValue(
  value: unknown,
  source?: string,
  defaultProtocol: ProxyProtocol = "http",
): SweepCandidate[] {
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (trimmed.startsWith("[") || trimmed.startsWith("{")) {
      try {
        return normalizeFeedJson(JSON.parse(trimmed) as unknown, source, defaultProtocol);
      } catch {
        // Not JSON; fall through to the plain-text adapter.
      }
    }
    return normalizeFeedText(value, source, defaultProtocol);
  }
  return normalizeFeedJson(value, source, defaultProtocol);
}

/** Strip credentials, query and fragment from a feed URL before logging it. */
export function formatFeedLabel(url: string): string {
  try {
    const parsed = new URL(url);
    return `${parsed.protocol}//${parsed.host}${parsed.pathname}`;
  } catch {
    return "custom-feed";
  }
}

function namedFeed(url: string, defaultProtocol?: ProxyProtocol): SweepFeed {
  const trimmed = url.trim();
  const builtIn = SWEEP_FEED_REGISTRY.find((feed) => feed.url === trimmed);
  if (builtIn !== undefined) return builtIn;
  let name = "custom";
  try {
    name = new URL(trimmed).host || "custom";
  } catch {
    name = "custom";
  }
  return {
    name,
    url: trimmed,
    ...(defaultProtocol === undefined ? {} : { defaultProtocol }),
  };
}

function splitFeedList(raw: string): string[] {
  return raw
    .split(",")
    .map((entry) => entry.trim())
    .filter((entry) => entry !== "");
}

export interface FeedResolutionInput {
  /** `--feed` flag value, if given. */
  feed?: string;
  /** `--feeds` flag value, if given. */
  feeds?: string;
  /** `--extra-feeds` flag value, if given. */
  extraFeeds?: string;
  /** Environment variables used when the matching flag is absent. */
  env?: Record<string, string | undefined>;
}

/**
 * Resolve the active feed list: `--feed`/TUXLER_SWEEP_FEED selects one,
 * `--feeds`/TUXLER_SWEEP_FEEDS replaces the built-in registry, and
 * `--extra-feeds`/TUXLER_SWEEP_EXTRA_FEEDS appends to the active list.
 */
export function resolveSweepFeeds(input: FeedResolutionInput = {}): SweepFeed[] {
  const env = input.env ?? {};
  const single = input.feed ?? env.TUXLER_SWEEP_FEED;
  const multi = input.feeds ?? env.TUXLER_SWEEP_FEEDS;
  const extra = input.extraFeeds ?? env.TUXLER_SWEEP_EXTRA_FEEDS;
  let active: SweepFeed[];
  if (single !== undefined && single.trim() !== "") {
    active = [namedFeed(single)];
  } else if (multi !== undefined && multi.trim() !== "") {
    active = splitFeedList(multi).map((url) => namedFeed(url));
  } else {
    active = [...SWEEP_FEED_REGISTRY];
  }
  if (extra !== undefined && extra.trim() !== "") {
    active = [...active, ...splitFeedList(extra).map((url) => namedFeed(url))];
  }
  return active;
}

export interface FetchedSweepFeed {
  feed: SweepFeed;
  candidates: SweepCandidate[];
  error: string | null;
}

export interface FetchSweepFeedsOptions {
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
  log?: (line: string) => void;
  /** Optional external abort, e.g. an exit-fill pass stopping. */
  signal?: AbortSignal;
  /** Test seam: defaults to a real timeout. */
  fetch?: typeof fetch;
}

/**
 * Fetch every active feed best-effort and normalize its body. A failing,
 * slow or malformed feed contributes nothing and is reported by name only;
 * other feeds still supply candidates.
 */
export async function fetchSweepFeeds(
  feeds: readonly SweepFeed[],
  options: FetchSweepFeedsOptions = {},
): Promise<{ reports: FetchedSweepFeed[]; candidates: SweepCandidate[] }> {
  const fetchImpl = options.fetchImpl ?? options.fetch ?? fetch;
  const timeoutMs = options.timeoutMs ?? SWEEP_FEED_FETCH_TIMEOUT_MS;
  const reports = await Promise.all(
    feeds.map(async (feed): Promise<FetchedSweepFeed> => {
      try {
        const timeoutSignal = AbortSignal.timeout(timeoutMs);
        const response = await fetchImpl(feed.url, {
          headers: { accept: "application/json, text/plain" },
          signal:
            options.signal === undefined
              ? timeoutSignal
              : AbortSignal.any([timeoutSignal, options.signal]),
        });
        if (!response.ok) {
          const error = `HTTP ${response.status}`;
          options.log?.(`sweep: feed ${feed.name} failed (${error})`);
          return { feed, candidates: [], error };
        }
        const text = await response.text();
        let body: unknown = text;
        const trimmed = text.trim();
        if (
          response.headers.get("content-type")?.includes("json") === true ||
          trimmed.startsWith("[") ||
          trimmed.startsWith("{")
        ) {
          try {
            body = JSON.parse(trimmed) as unknown;
          } catch {
            body = text;
          }
        }
        const candidates = normalizeFeedValue(body, feed.name, feed.defaultProtocol);
        options.log?.(`sweep: feed ${feed.name} candidates=${candidates.length}`);
        return { feed, candidates, error: null };
      } catch (error) {
        const name = error instanceof Error ? error.name : "";
        const errorText =
          name === "TimeoutError" || name === "AbortError" ? "timed out" : "network error";
        options.log?.(`sweep: feed ${feed.name} failed (${errorText})`);
        return { feed, candidates: [], error: errorText };
      }
    }),
  );
  return { reports, candidates: reports.flatMap((report) => report.candidates) };
}

/** Deduplicate by credential-free key, keeping the first occurrence. */
function dedupeSweepCandidates(candidates: readonly SweepCandidate[]): SweepCandidate[] {
  const byKey = new Map<string, SweepCandidate>();
  for (const candidate of candidates) {
    const key = formatProxyKey(candidate.proxy);
    if (byKey.has(key)) continue;
    byKey.set(key, candidate);
  }
  return [...byKey.values()];
}

/**
 * Rank already-normalized candidates: consumer ASNs first, then uptime
 * descending, latency ascending, stable host/port ordering, with the 2:1
 * SOCKS5/HTTP interleave and the candidate cap.
 */
export function rankSweepCandidates(
  candidates: readonly SweepCandidate[],
  limit: number = SWEEP_DEFAULT_LIMIT,
): SweepCandidate[] {
  if (!Number.isInteger(limit) || limit <= 0) return [];
  const deduped = dedupeSweepCandidates(candidates);
  const socks = deduped.filter((candidate) => candidate.protocol === "socks5").sort(rankCandidates);
  const http = deduped.filter((candidate) => candidate.protocol === "http").sort(rankCandidates);
  const selected: SweepCandidate[] = [];
  let socksIndex = 0;
  let httpIndex = 0;
  while (selected.length < limit && (socksIndex < socks.length || httpIndex < http.length)) {
    for (let take = 0; take < 2 && socksIndex < socks.length && selected.length < limit; take += 1) {
      selected.push(socks[socksIndex]!);
      socksIndex += 1;
    }
    if (httpIndex < http.length && selected.length < limit) {
      selected.push(http[httpIndex]!);
      httpIndex += 1;
    }
  }
  return selected;
}

/**
 * Filter, dedupe and rank feed rows, then interleave two SOCKS5 candidates per
 * HTTP CONNECT candidate so both supported dialects are sampled. Ranking
 * prefers consumer-looking ASNs, then uptime, then latency; known hosting/cloud
 * ASNs go last. Accepts any supported JSON feed shape.
 */
export function selectSweepCandidates(
  feed: unknown,
  limit: number = SWEEP_DEFAULT_LIMIT,
): SweepCandidate[] {
  if (!Number.isInteger(limit) || limit <= 0) return [];
  return rankSweepCandidates(normalizeFeedValue(feed), limit);
}

export type SweepVerdict =
  | "unbanned"
  | "banned"
  | "spent"
  | "excluded"
  | "mismatch"
  | "slow"
  | "no-verdict"
  | "error";

export interface CandidateResult {
  candidate: SweepCandidate;
  verdict: SweepVerdict;
  observedIp: string | null;
  ok: boolean;
  detail: string | null;
  ms: number;
}

export interface ProbeCandidateOptions {
  email: string;
  password: string;
  /** This runner's direct public IP, fetched once before the sweep. */
  ownIp: string;
  host?: string;
  port?: number;
  verdictTimeoutMs?: number;
  stageTimeoutMs?: number;
  /** How long to keep watching for a late BANNED_IP_HOSTING after YOUR_IP. */
  settleMs?: number;
  /** Reject a passing login slower than this; 0 disables the speed gate. */
  maxProbeMs?: number;
  /** Deadline for each post-login fresh connection check. */
  confirmTimeoutMs?: number;
  /** Fresh proxied connections required after login (default 3). */
  confirmConnections?: number;
  /**
   * Egress IPs already used by a running slot's previous bucket. A candidate
   * whose observed YOUR_IP is in this set is rejected as `excluded`.
   */
  excludeIps?: ReadonlySet<string>;
  /**
   * Which bucket state a passing login must report. `fresh` (the default)
   * requires `changesUsed === 0`, matching the runner's default spent-bucket
   * gate. `partially-spent` requires a metered bucket with known positive
   * remaining allowance and a future relay reset instant, for the spent-bucket
   * gate relaxation live experiment.
   */
  bucketPolicy?: "fresh" | "partially-spent";
  /**
   * With `bucketPolicy: "partially-spent"`, the minimum remaining allowance
   * (`changesLimit - changesUsed`) the selected bucket must have. Defaults to 1.
   */
  partialMinRemaining?: number;
  /** Relay servers one login may try before giving up. */
  maxConnectAttempts?: number;
  /** Timeout for each proxy-to-relay TCP connect during the login probe. */
  connectTimeoutMs?: number;
  /** Test seam: defaults to the real Tuxler session starter. */
  start?: typeof startSession;
  /** Test seam: defaults to a real fresh proxied Tuxler control connection. */
  confirmConnection?: (candidate: SweepCandidate, timeoutMs: number) => Promise<void>;
}

function judgeUnbanned(
  candidate: SweepCandidate,
  snapshot: SessionSnapshot,
  started: number,
  ownIp: string,
  excludeIps: ReadonlySet<string> | undefined,
  bucketPolicy: "fresh" | "partially-spent" = "fresh",
  partialMinRemaining = 1,
): CandidateResult {
  const observedIp = snapshot.clientIp!;
  if (observedIp === ownIp) {
    return {
      candidate,
      verdict: "mismatch",
      observedIp,
      ok: false,
      detail: `YOUR_IP ${observedIp} equals the runner's direct egress IP; the proxy did not carry the session`,
      ms: Date.now() - started,
    };
  }
  const changesUsed = snapshot.account.changesUsed;
  if (changesUsed === null) {
    return {
      candidate,
      verdict: "no-verdict",
      observedIp,
      ok: false,
      detail: "account frames did not report bucket usage (no ACCOUNT_INFO)",
      ms: Date.now() - started,
    };
  }
  if (bucketPolicy === "partially-spent") {
    const limit = snapshot.account.changesLimit;
    const resetAt = snapshot.account.resetAt;
    if (changesUsed === 0) {
      return {
        candidate,
        verdict: "excluded",
        observedIp,
        ok: false,
        detail: "bucket on this egress IP is fresh (used 0); looking for a partially spent bucket",
        ms: Date.now() - started,
      };
    }
    if (limit === null || limit < 0 || changesUsed >= limit) {
      return {
        candidate,
        verdict: "spent",
        observedIp,
        ok: false,
        detail: `bucket on this egress IP has no remaining allowance (used ${changesUsed}/${limit ?? "?"})`,
        ms: Date.now() - started,
      };
    }
    if (resetAt === null || !Number.isFinite(Date.parse(resetAt)) || Date.parse(resetAt) <= started) {
      return {
        candidate,
        verdict: "no-verdict",
        observedIp,
        ok: false,
        detail: `partially spent bucket has no future relay reset instant (reset at ${resetAt ?? "none"})`,
        ms: Date.now() - started,
      };
    }
    const remaining = limit - changesUsed;
    if (remaining < Math.max(1, partialMinRemaining)) {
      return {
        candidate,
        verdict: "excluded",
        observedIp,
        ok: false,
        detail:
          `partially spent bucket has ${remaining} change(s) remaining ` +
          `(used ${changesUsed}/${limit}); experiment requires at least ${Math.max(1, partialMinRemaining)}`,
        ms: Date.now() - started,
      };
    }
    if (excludeIps?.has(observedIp)) {
      return {
        candidate,
        verdict: "excluded",
        observedIp,
        ok: false,
        detail: `egress IP ${observedIp} was already a previous bucket; skipping for a fresh egress IP`,
        ms: Date.now() - started,
      };
    }
    const detail =
      `partially spent bucket used ${changesUsed}/${limit} reset ${resetAt}` +
      (candidate.outIp !== null && candidate.outIp !== observedIp
        ? `; feed out_ip ${candidate.outIp} differs from observed ${observedIp}`
        : "");
    return {
      candidate,
      verdict: "unbanned",
      observedIp,
      ok: true,
      detail,
      ms: Date.now() - started,
    };
  }
  if (changesUsed > 0) {
    const limit = snapshot.account.changesLimit ?? "?";
    return {
      candidate,
      verdict: "spent",
      observedIp,
      ok: false,
      detail: `bucket on this egress IP has already spent its changes (used ${changesUsed}/${limit}); the runner refuses a spent bucket`,
      ms: Date.now() - started,
    };
  }
  if (excludeIps?.has(observedIp)) {
    return {
      candidate,
      verdict: "excluded",
      observedIp,
      ok: false,
      detail: `egress IP ${observedIp} was already a previous bucket; skipping for a fresh egress IP`,
      ms: Date.now() - started,
    };
  }
  const detail =
    candidate.outIp !== null && candidate.outIp !== observedIp
      ? `feed out_ip ${candidate.outIp} differs from observed ${observedIp} (accepted: YOUR_IP is not direct egress)`
      : null;
  return {
    candidate,
    verdict: "unbanned",
    observedIp,
    ok: true,
    detail,
    ms: Date.now() - started,
  };
}

async function waitForLoginVerdict(
  session: TuxlerSession,
  candidate: SweepCandidate,
  ownIp: string,
  started: number,
  verdictTimeoutMs: number,
  settleMs: number,
  excludeIps: ReadonlySet<string> | undefined,
  bucketPolicy: "fresh" | "partially-spent" | undefined,
  partialMinRemaining: number | undefined,
): Promise<CandidateResult> {
  const deadline = Date.now() + verdictTimeoutMs;
  let clearSince: number | null = null;
  let lastFrames: string[] = [];
  for (;;) {
    const snapshot = session.snapshot();
    lastFrames = snapshot.frames;
    if (
      snapshot.frames.includes("BANNED_IP_HOSTING") ||
      snapshot.failure?.reason === "hosting-banned"
    ) {
      return {
        candidate,
        verdict: "banned",
        observedIp: snapshot.clientIp,
        ok: false,
        detail: snapshot.failure?.message ?? "BANNED_IP_HOSTING",
        ms: Date.now() - started,
      };
    }
    if (snapshot.state !== "connected") {
      return {
        candidate,
        verdict: "error",
        observedIp: snapshot.clientIp,
        ok: false,
        detail: snapshot.failure?.message ?? `session ended (${snapshot.state}) before a verdict`,
        ms: Date.now() - started,
      };
    }
    const ready =
      snapshot.frames.includes("LOGIN_FINISHED") &&
      snapshot.frames.includes("YOUR_IP") &&
      snapshot.clientIp !== null &&
      snapshot.account.changesUsed !== null &&
      snapshot.account.changesLimit !== null;
    if (ready) {
      clearSince ??= Date.now();
      if (Date.now() - clearSince >= settleMs) {
        return judgeUnbanned(
          candidate,
          snapshot,
          started,
          ownIp,
          excludeIps,
          bucketPolicy,
          partialMinRemaining,
        );
      }
    } else {
      clearSince = null;
    }
    if (Date.now() >= deadline) {
      const frames = lastFrames.join(",");
      return {
        candidate,
        verdict: "no-verdict",
        observedIp: snapshot.clientIp,
        ok: false,
        detail: `no login/account/YOUR_IP without BANNED_IP_HOSTING within ${verdictTimeoutMs} ms (frames: ${frames || "none"})`,
        ms: Date.now() - started,
      };
    }
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
}

async function checkFreshProxyConnection(
  candidate: SweepCandidate,
  host: string,
  port: number,
  timeoutMs: number,
): Promise<void> {
  const deadline = Date.now() + Math.max(1, timeoutMs);
  const socket = await connectViaProxy(
    candidate.proxy,
    { host, port },
    Math.max(1, deadline - Date.now()),
  );
  const reader = new ControlReader(socket, {
    frameTimeoutMs: Math.max(1, deadline - Date.now()),
  });
  try {
    await reader.nextFrame(Math.max(1, deadline - Date.now()));
  } finally {
    reader.destroy();
    socket.destroy();
  }
}

/** Log in through one proxy and wait for Tuxler's hosting verdict. Zero changes. */
export async function probeCandidateViaTuxler(
  candidate: SweepCandidate,
  options: ProbeCandidateOptions,
): Promise<CandidateResult> {
  const started = Date.now();
  const verdictTimeoutMs = options.verdictTimeoutMs ?? SWEEP_DEFAULT_VERDICT_TIMEOUT_MS;
  const stageTimeoutMs = options.stageTimeoutMs ?? SWEEP_DEFAULT_STAGE_TIMEOUT_MS;
  const settleMs = options.settleMs ?? SWEEP_DEFAULT_SETTLE_MS;
  const maxProbeMs = options.maxProbeMs ?? SWEEP_DEFAULT_MAX_PROBE_MS;
  const confirmTimeoutMs =
    options.confirmTimeoutMs ?? SWEEP_DEFAULT_CONFIRM_TIMEOUT_MS;
  const confirmConnections =
    options.confirmConnections ?? SWEEP_DEFAULT_CONFIRM_CONNECTIONS;
  const maxConnectAttempts =
    options.maxConnectAttempts ?? SWEEP_DEFAULT_MAX_CONNECT_ATTEMPTS;
  const connectTimeoutMs =
    options.connectTimeoutMs ?? SWEEP_DEFAULT_CONNECT_TIMEOUT_MS;
  const host = options.host ?? "server1.ipsharkk.com";
  const port = options.port ?? 29_990;
  let loginResult: CandidateResult;
  try {
    const start = options.start ?? startSession;
    const session = await start({
      host,
      port,
      email: options.email,
      password: options.password,
      proxy: candidate.proxy,
      stageTimeoutMs,
      maxConnectAttempts,
      connectTimeoutMs,
    });
    try {
      loginResult = await waitForLoginVerdict(
        session,
        candidate,
        options.ownIp,
        started,
        verdictTimeoutMs,
        settleMs,
        options.excludeIps,
        options.bucketPolicy,
        options.partialMinRemaining,
      );
    } finally {
      session.stop();
    }
  } catch (error) {
    if (error instanceof TuxlerSessionError && error.reason === "hosting-banned") {
      return {
        candidate,
        verdict: "banned",
        observedIp: null,
        ok: false,
        detail: error.message,
        ms: Date.now() - started,
      };
    }
    return {
      candidate,
      verdict: "error",
      observedIp: null,
      ok: false,
      detail: error instanceof Error ? error.message : String(error),
      ms: Date.now() - started,
    };
  }
  if (!loginResult.ok) return loginResult;
  if (maxProbeMs > 0 && loginResult.ms > maxProbeMs) {
    return {
      ...loginResult,
      verdict: "slow",
      ok: false,
      detail: `login-only probe took ${loginResult.ms} ms, over the ${maxProbeMs} ms limit`,
    };
  }
  try {
    const confirm =
      options.confirmConnection ??
      ((current: SweepCandidate, timeoutMs: number) =>
        checkFreshProxyConnection(current, host, port, timeoutMs));
    // A free proxy that answers one fresh connection can still be rate-limited
    // or drop immediately afterwards. Require several in a row so a flaky
    // proxy is rejected before the slot spends a change or opens a bucket.
    for (let attempt = 0; attempt < Math.max(1, confirmConnections); attempt += 1) {
      await confirm(candidate, confirmTimeoutMs);
    }
  } catch (error) {
    return {
      candidate,
      verdict: "error",
      observedIp: loginResult.observedIp,
      ok: false,
      detail: `fresh connection check failed: ${error instanceof Error ? error.message : String(error)}`,
      ms: Date.now() - started,
    };
  }
  return { ...loginResult, ms: Date.now() - started };
}

function oneLine(text: string): string {
  return text.replace(/\s+/g, " ").trim().slice(0, 240);
}

/** One safe line per candidate: never includes proxy credentials. */
export function formatCandidateResult(
  result: CandidateResult,
  index: number,
  total: number,
): string {
  const candidate = result.candidate;
  const parts = [
    `sweep ${index}/${total}`,
    candidate.url,
    `country=${candidate.country ?? "?"}`,
    `asn="${oneLine(candidate.asnOrg ?? "?")}"`,
    `class=${candidate.asnClass}`,
    `uptime=${candidate.uptimePct === null ? "?" : candidate.uptimePct.toFixed(1)}`,
    `rtt=${candidate.rttMs === null ? "?" : `${Math.round(candidate.rttMs)}ms`}`,
    `verdict=${result.verdict}`,
    `observed=${result.observedIp ?? "?"}`,
    `expected=${candidate.outIp ?? "?"}`,
    `ok=${result.ok ? "yes" : "no"}`,
    `ms=${result.ms}`,
  ];
  if (result.detail !== null && result.detail !== "") {
    parts.push(`detail="${oneLine(result.detail)}"`);
  }
  return parts.join(" ");
}

export interface SweepOptions {
  probe: (candidate: SweepCandidate) => Promise<CandidateResult>;
  log?: (line: string) => void;
  /** Candidates probed at once; a batch stops the sweep once any passes. */
  concurrency?: number;
  /** Hard wall-clock budget for starting probes; defaults to six minutes. */
  timeBoxMs?: number;
  /** Test seam: defaults to `Date.now`. */
  now?: () => number;
  /**
   * Best-effort verdict reporter (the Pool client). A failed report is logged
   * without failing the sweep or including credentials.
   */
  reportVerdict?: (result: CandidateResult) => Promise<void> | void;
}

/** Read this machine's direct public IP. No Tuxler credentials are sent. */
export async function fetchOwnEgressIp(
  fetchImpl: typeof fetch = fetch,
): Promise<string> {
  const urls = ["https://api.ipify.org?format=json", "https://ipwho.is/"];
  const failures: string[] = [];
  for (const url of urls) {
    try {
      const response = await fetchImpl(url, {
        headers: { accept: "application/json" },
        signal: AbortSignal.timeout(10_000),
      });
      if (!response.ok) {
        failures.push(`${url}: HTTP ${response.status}`);
        continue;
      }
      const text = await response.text();
      let parsed: unknown;
      try {
        parsed = JSON.parse(text);
      } catch {
        failures.push(`${url}: body was not JSON`);
        continue;
      }
      const ip =
        parsed !== null && typeof parsed === "object" && typeof (parsed as { ip?: unknown }).ip === "string"
          ? (parsed as { ip: string }).ip.trim()
          : "";
      if (ip !== "" && net.isIP(ip) !== 0) return ip;
      failures.push(`${url}: no valid IP in body`);
    } catch (error) {
      failures.push(`${url}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  throw new Error(`could not read this runner's direct egress IP (${failures.join("; ")})`);
}

/**
 * Sweep candidates one at a time (concurrency 1) or through a bounded worker
 * pool. A passing candidate stops new probes from starting; in-flight probes
 * settle before returning, keeping the caller's resources clean.
 */
async function reportSweepVerdict(
  result: CandidateResult,
  options: SweepOptions,
): Promise<void> {
  if (options.reportVerdict === undefined) return;
  try {
    await options.reportVerdict(result);
  } catch {
    options.log?.("sweep: verdict report failed");
  }
}

export async function sweepCandidates(
  candidates: readonly SweepCandidate[],
  options: SweepOptions,
): Promise<{ winner: SweepCandidate | null; results: CandidateResult[] }> {
  const results: CandidateResult[] = [];
  const concurrency = Math.max(1, Math.floor(options.concurrency ?? 1));
  const clock = options.now ?? Date.now;
  const deadline = clock() + Math.max(1, options.timeBoxMs ?? SWEEP_DEFAULT_TIME_BOX_MS);
  if (concurrency === 1) {
    for (let index = 0; index < candidates.length; index += 1) {
      if (clock() >= deadline) break;
      const candidate = candidates[index]!;
      const result = await options.probe(candidate);
      results.push(result);
      options.log?.(formatCandidateResult(result, index + 1, candidates.length));
      await reportSweepVerdict(result, options);
      if (result.ok) return { winner: candidate, results };
    }
    return { winner: null, results };
  }

  let winner: SweepCandidate | null = null;
  let nextIndex = 0;
  const workers = Array.from(
    { length: Math.min(concurrency, candidates.length) },
    async () => {
      while (winner === null && clock() < deadline) {
        const index = nextIndex;
        nextIndex += 1;
        if (index >= candidates.length) return;
        const candidate = candidates[index]!;
        const result = await options.probe(candidate);
        results.push(result);
        options.log?.(formatCandidateResult(result, index + 1, candidates.length));
        await reportSweepVerdict(result, options);
        if (result.ok && winner === null) {
          winner = candidate;
          return;
        }
      }
    },
  );
  await Promise.all(workers);
  return { winner, results };
}

export interface PoolProxyResponse {
  records: ProxyCandidateRecord[];
  cooling: Array<{ key: string; cooldownUntil: number }>;
  /**
   * Credential-free proxy keys the Pool excludes for the requesting Runner
   * (active Leases, running Slot egresses, the requester's own egress). Additive
   * and optional so older endpoints still parse.
   */
  excluded?: string[];
}

export interface ProxyVerdictReport {
  key: string;
  verdict: SweepVerdict;
  protocol: ProxyProtocol;
  host: string;
  port: number;
  /**
   * Server-side proxy credentials, present only on the authenticated exit-fill
   * verdict path so a feed-discovered credentialed proxy can be reused. The
   * sweep verdict path stays credential-free.
   */
  username?: string;
  password?: string;
  source: string | null;
  country: string | null;
  asnOrg: string | null;
  asnClass: AsnClass | null;
  uptimePct: number | null;
  rttMs: number | null;
  /** Set when the verdict is about a proxy observed as a P2P or VPN Gate Exit. */
  exitSource?: "p2p-residential" | "vpngate" | null;
}

/** Client seam for the Pool's authenticated proxy memory endpoints. */
export interface PoolProxyClient {
  fetchCandidates(): Promise<PoolProxyResponse>;
  reportVerdicts(verdicts: readonly ProxyVerdictReport[]): Promise<void>;
  /** Credentialed US consumer exit-fill candidates, excluding the runner's own egress. */
  fetchExitFillCandidates?(
    egressProxyKey: string | null,
    signal?: AbortSignal,
  ): Promise<PoolProxyResponse>;
}

export interface HttpPoolProxyClient extends PoolProxyClient {
  fetchExitFillCandidates(
    egressProxyKey: string | null,
    signal?: AbortSignal,
  ): Promise<PoolProxyResponse>;
}

export interface HttpPoolProxyClientOptions {
  url: string;
  token: string;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
}

function safePoolRequestError(error: unknown): string {
  if (error instanceof Error && (error.name === "TimeoutError" || error.name === "AbortError")) {
    return "timed out";
  }
  return "network error";
}

/**
 * HTTP client for the Pool's candidate, exit-fill and verdict endpoints. Bearers
 * and proxy credentials never appear in thrown messages or returned summaries.
 */
export function httpPoolProxyClient(
  options: HttpPoolProxyClientOptions,
): HttpPoolProxyClient {
  const base = options.url.replace(/\/+$/, "");
  const fetchImpl = options.fetchImpl ?? fetch;
  const timeoutMs = options.timeoutMs ?? 10_000;
  const request = async (
    path: string,
    init: RequestInit,
    externalSignal?: AbortSignal,
  ): Promise<unknown> => {
    const timeout = AbortSignal.timeout(timeoutMs);
    const signal =
      externalSignal === undefined ? timeout : AbortSignal.any([timeout, externalSignal]);
    let response: Response;
    try {
      response = await fetchImpl(`${base}${path}`, {
        ...init,
        headers: {
          authorization: `Bearer ${options.token}`,
          accept: "application/json",
          ...(init.body === undefined ? {} : { "content-type": "application/json" }),
        },
        signal,
      });
    } catch (error) {
      throw new Error(`pool request failed (${safePoolRequestError(error)})`);
    }
    if (!response.ok) throw new Error(`pool request failed (HTTP ${response.status})`);
    try {
      return (await response.json()) as unknown;
    } catch {
      throw new Error("pool request failed (invalid body)");
    }
  };
  const parseCandidates = (body: unknown): PoolProxyResponse => {
    if (body === null || typeof body !== "object" || Array.isArray(body)) {
      throw new Error("pool request failed (invalid body)");
    }
    const raw = body as { records?: unknown; cooling?: unknown; excluded?: unknown };
    const records = Array.isArray(raw.records)
      ? raw.records.filter(
          (entry): entry is ProxyCandidateRecord =>
            entry !== null && typeof entry === "object",
        )
      : [];
    const cooling = Array.isArray(raw.cooling)
      ? raw.cooling.flatMap((entry) => {
          if (entry === null || typeof entry !== "object") return [];
          const value = entry as { key?: unknown; cooldownUntil?: unknown };
          if (typeof value.key !== "string") return [];
          return [
            {
              key: value.key,
              cooldownUntil:
                typeof value.cooldownUntil === "number" ? value.cooldownUntil : 0,
            },
          ];
        })
      : [];
    const excluded = Array.isArray(raw.excluded)
      ? raw.excluded.filter((key): key is string => typeof key === "string")
      : undefined;
    return { records, cooling, ...(excluded === undefined ? {} : { excluded }) };
  };
  return {
    async fetchCandidates() {
      return parseCandidates(await request("/v1/proxy-candidates", { method: "GET" }));
    },
    async fetchExitFillCandidates(egressProxyKey, signal) {
      const query =
        egressProxyKey === null || egressProxyKey.trim() === ""
          ? ""
          : `?egress=${encodeURIComponent(egressProxyKey.trim())}`;
      return parseCandidates(
        await request(
          `/v1/exit-fill-candidates${query}`,
          { method: "GET" },
          signal,
        ),
      );
    },
    async reportVerdicts(verdicts) {
      await request("/v1/proxy-verdicts", {
        method: "POST",
        body: JSON.stringify({ verdicts }),
      });
    },
  };
}

export function poolRecordCandidate(record: ProxyCandidateRecord): SweepCandidate {
  const proxy: ProxyConfig = {
    protocol: record.protocol,
    host: record.host,
    port: record.port,
    ...(record.username === undefined ? {} : { username: record.username }),
    ...(record.password === undefined ? {} : { password: record.password }),
  };
  return {
    proxy,
    url: formatProxyLabel(proxy),
    proxyUrl: formatProxyUrl(proxy),
    protocol: proxy.protocol,
    country: record.country,
    asnOrg: record.asnOrg,
    outIp: null,
    rttMs: record.rttMs,
    uptimePct: record.uptimePct,
    asnClass:
      record.asnClass ??
      classifyAsn({ asn: 0, prefix: "", country: null, name: record.asnOrg }),
    source: record.source ?? "pool",
  };
}

function recordInCooldown(record: ProxyCandidateRecord, now: number): boolean {
  if (record.status === "cooling") return true;
  return typeof record.cooldownUntil === "number" && record.cooldownUntil > now;
}

export interface OrderSweepCandidatesInput {
  feed: readonly SweepCandidate[];
  pool: PoolProxyResponse | null;
  excludeIps?: ReadonlySet<string>;
  /** Credential-free proxy keys to skip, e.g. proxies under an active Lease. */
  excludeKeys?: ReadonlySet<string>;
  limit?: number;
  now?: number;
}

export interface SnapshotSweepExclusions {
  /** Previous bucket egress IPs of running Slots. */
  excludeIps: Set<string>;
  /** Proxy keys of active P2P or VPN Gate consumer Leases. */
  excludeKeys: Set<string>;
}

/**
 * Read the sweep exclusions from a Pool snapshot: running Slot bucket IPs plus
 * the credential-free proxy keys of every active P2P or VPN Gate Lease. Stopped
 * Slots and expired or Tuxler Leases contribute nothing.
 */
export function sweepExclusionsFromSnapshot(
  body: unknown,
  now: number = Date.now(),
): SnapshotSweepExclusions {
  const excludeIps = new Set<string>();
  const excludeKeys = new Set<string>();
  if (body === null || typeof body !== "object") return { excludeIps, excludeKeys };
  const slots = Array.isArray((body as { slots?: unknown }).slots)
    ? ((body as { slots: unknown[] }).slots)
    : [];
  for (const raw of slots) {
    if (raw === null || typeof raw !== "object") continue;
    const slot = raw as Record<string, unknown>;
    if (slot.desired === "stopped") continue;
    if (typeof slot.bucket === "string" && net.isIP(slot.bucket) !== 0) {
      excludeIps.add(slot.bucket);
    }
  }
  const leases = Array.isArray((body as { leases?: unknown }).leases)
    ? ((body as { leases: unknown[] }).leases)
    : [];
  for (const raw of leases) {
    if (raw === null || typeof raw !== "object") continue;
    const lease = raw as Record<string, unknown>;
    if (typeof lease.exit !== "string") continue;
    if (typeof lease.expiresAt !== "number" || lease.expiresAt <= now) continue;
    const key = proxyKeyFromExitIdentity(lease.exit);
    if (key !== null) excludeKeys.add(key);
  }
  return { excludeIps, excludeKeys };
}

export interface FetchPoolSnapshotExclusionsOptions {
  poolUrl?: string;
  poolToken?: string;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
  now?: () => number;
  log?: (line: string) => void;
}

/**
 * Read the Pool snapshot's egress exclusions best-effort. Missing Pool env, an
 * unreadable snapshot or a failed request leaves both sets empty. The Pool token
 * never appears in logs or thrown messages.
 */
export async function fetchPoolSnapshotExclusions(
  options: FetchPoolSnapshotExclusionsOptions = {},
): Promise<SnapshotSweepExclusions> {
  const empty: SnapshotSweepExclusions = {
    excludeIps: new Set<string>(),
    excludeKeys: new Set<string>(),
  };
  const poolUrl = (options.poolUrl ?? "").trim();
  const poolToken = (options.poolToken ?? "").trim();
  if (poolUrl === "" || poolToken === "") return empty;
  const fetchImpl = options.fetchImpl ?? fetch;
  const log = options.log ?? (() => {});
  try {
    const response = await fetchImpl(`${poolUrl.replace(/\/+$/, "")}/v1/snapshot`, {
      headers: { authorization: `Bearer ${poolToken}` },
      signal: AbortSignal.timeout(options.timeoutMs ?? 10_000),
    });
    if (!response.ok) {
      log(`sweep: pool snapshot unavailable (HTTP ${response.status})`);
      return empty;
    }
    const exclusions = sweepExclusionsFromSnapshot(
      await response.json(),
      (options.now ?? Date.now)(),
    );
    if (exclusions.excludeIps.size > 0) {
      log(
        `sweep: excluding previous bucket egress IP(s)=${[...exclusions.excludeIps].sort().join(",")}`,
      );
    }
    if (exclusions.excludeKeys.size > 0) {
      log(
        `sweep: excluding active lease proxy key(s)=${[...exclusions.excludeKeys].sort().join(",")}`,
      );
    }
    return exclusions;
  } catch (error) {
    const raw = error instanceof Error ? error.message : String(error);
    log(`sweep: pool snapshot unavailable (${raw.split(poolToken).join("[redacted]")})`);
    return empty;
  }
}

/**
 * Build the sweep's probe order: known-good Pool records first, then ranked
 * feed candidates (skipping cooling keys and Pool duplicates), then remaining
 * Pool records. Excluded previous-bucket IPs and active-lease proxy keys are
 * dropped before ordering; non-US proxies remain eligible for Tuxler login.
 */
export function orderSweepCandidates(input: OrderSweepCandidatesInput): SweepCandidate[] {
  const limit = input.limit ?? SWEEP_DEFAULT_LIMIT;
  if (!Number.isInteger(limit) || limit <= 0) return [];
  const now = input.now ?? Date.now();
  const excluded = input.excludeIps ?? new Set<string>();
  const excludedKeys = input.excludeKeys ?? new Set<string>();
  const poolRecords = input.pool?.records ?? [];
  const poolKeys = new Set(poolRecords.map((record) => record.key));
  const coolingKeys = new Set<string>();
  for (const entry of input.pool?.cooling ?? []) {
    if (entry.cooldownUntil > now) coolingKeys.add(entry.key);
  }
  for (const record of poolRecords) {
    if (recordInCooldown(record, now)) coolingKeys.add(record.key);
  }
  const usablePool = poolRecords.filter(
    (record) =>
      !recordInCooldown(record, now) &&
      !excluded.has(record.host) &&
      !excludedKeys.has(record.key),
  );
  const knownGood = usablePool
    .filter((record) => record.status === "known-good")
    .map(poolRecordCandidate);
  const knownGoodKeys = new Set(knownGood.map((candidate) => formatProxyKey(candidate.proxy)));
  const remainingPool = usablePool
    .filter((record) => record.status !== "known-good")
    .map(poolRecordCandidate)
    .filter((candidate) => !knownGoodKeys.has(formatProxyKey(candidate.proxy)));
  const usableFeed = input.feed.filter((candidate) => {
    const key = formatProxyKey(candidate.proxy);
    if (coolingKeys.has(key) || poolKeys.has(key) || excludedKeys.has(key)) return false;
    return !excluded.has(candidate.proxy.host);
  });
  const feedBudget = Math.max(0, limit - knownGood.length);
  const rankedFeed = rankSweepCandidates(usableFeed, feedBudget);
  return [...knownGood, ...rankedFeed, ...remainingPool].slice(0, limit);
}

/** Credential-free verdict report for one probed candidate. */
export function proxyVerdictReport(result: CandidateResult): ProxyVerdictReport {
  const candidate = result.candidate;
  return {
    key: formatProxyKey(candidate.proxy),
    verdict: result.verdict,
    protocol: candidate.protocol,
    host: candidate.proxy.host,
    port: candidate.proxy.port,
    source: candidate.source ?? null,
    country: candidate.country,
    asnOrg: candidate.asnOrg,
    asnClass: candidate.asnClass,
    uptimePct: candidate.uptimePct,
    rttMs: candidate.rttMs,
  };
}

export interface SweepWithPoolOptions {
  feeds: readonly SweepFeed[];
  pool?: PoolProxyClient | null;
  fetchImpl?: typeof fetch;
  limit?: number;
  concurrency?: number;
  timeBoxMs?: number;
  now?: () => number;
  excludeIps?: ReadonlySet<string>;
  /** Credential-free proxy keys to skip, e.g. proxies under an active Lease. */
  excludeKeys?: ReadonlySet<string>;
  probe: (candidate: SweepCandidate) => Promise<CandidateResult>;
  log?: (line: string) => void;
}

export interface SweepWithPoolOutcome {
  winner: SweepCandidate | null;
  results: CandidateResult[];
  candidates: SweepCandidate[];
  feedReports: FetchedSweepFeed[];
  pool: PoolProxyResponse | null;
}

/** Fetch feeds and Pool candidates best-effort, order, probe and report verdicts. */
export async function sweepWithPool(
  options: SweepWithPoolOptions,
): Promise<SweepWithPoolOutcome> {
  const log = options.log;
  let feedReports: FetchedSweepFeed[] = [];
  let feedCandidates: SweepCandidate[] = [];
  try {
    const fetched = await fetchSweepFeeds(options.feeds, {
      ...(options.fetchImpl === undefined ? {} : { fetchImpl: options.fetchImpl }),
      log: options.log,
    });
    feedReports = fetched.reports;
    feedCandidates = fetched.candidates;
  } catch {
    log?.("sweep: feed fetch failed");
  }

  const poolClient = options.pool ?? null;
  let pool: PoolProxyResponse | null = null;
  if (poolClient !== null) {
    try {
      pool = await poolClient.fetchCandidates();
    } catch {
      log?.("sweep: pool candidates unavailable");
    }
  }

  const now = (options.now ?? Date.now)();
  const candidates = orderSweepCandidates({
    feed: feedCandidates,
    pool,
    ...(options.excludeIps === undefined ? {} : { excludeIps: options.excludeIps }),
    ...(options.excludeKeys === undefined ? {} : { excludeKeys: options.excludeKeys }),
    ...(options.limit === undefined ? {} : { limit: options.limit }),
    now,
  });
  const selected = candidates.length;
  log?.(
    `sweep: feeds=${options.feeds.map((feed) => feed.name).join(",")} ` +
      `normalized=${feedCandidates.length} selected=${selected} ` +
      `limit=${options.limit ?? SWEEP_DEFAULT_LIMIT} ` +
      `concurrency=${options.concurrency ?? SWEEP_DEFAULT_CONCURRENCY} ` +
      `timeBoxMs=${options.timeBoxMs ?? SWEEP_DEFAULT_TIME_BOX_MS}`,
  );

  const outcome = await sweepCandidates(candidates, {
    probe: options.probe,
    ...(options.log === undefined ? {} : { log: options.log }),
    ...(options.concurrency === undefined ? {} : { concurrency: options.concurrency }),
    ...(options.timeBoxMs === undefined ? {} : { timeBoxMs: options.timeBoxMs }),
    ...(options.now === undefined ? {} : { now: options.now }),
    ...(poolClient === null
      ? {}
      : {
          reportVerdict: async (result: CandidateResult) => {
            await poolClient.reportVerdicts([proxyVerdictReport(result)]);
          },
        }),
  });
  return { ...outcome, candidates, feedReports, pool };
}
