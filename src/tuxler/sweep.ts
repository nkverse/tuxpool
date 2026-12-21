/**
 * Stage 1 proxy sweep: pick candidate proxies from stormsia's free list, ask
 * Tuxler only to log in through each, and stop at the first proxy whose client IP
 * Tuxler does not refuse as hosting.
 *
 * A login spends no Tuxler change, so the sweep is free on the Tuxler account.
 * The stormsia JSON has no residential flag and its `url`/`auth_user` fields carry
 * the country name as a bogus username with a null password (`socks5://TH@ip`),
 * so candidates are built from `ip:port` with no authentication; a proxy that
 * really needs credentials simply fails its handshake and is recorded.
 *
 * Pass condition (measured 2026-12-21): Tuxler currently sends no positive
 * `UNBANNED_IP_HOSTING` frame even on a direct residential login; it only sends
 * `BANNED_IP_HOSTING` for a hosting egress. So a candidate passes when login and
 * account frames arrived, the session stayed connected, no `BANNED_IP_HOSTING`
 * arrived through a short settle window after `YOUR_IP`, and `YOUR_IP` equals the
 * feed's `out_ip` (no direct-egress leak). Stage 2 proves real exit traffic.
 */
import net from "node:net";
import { TuxlerSessionError, startSession } from "./control";
import { formatProxyLabel, type ProxyConfig, type ProxyProtocol } from "./proxy";
import { classifyAsn, type AsnClass } from "./validate";

export const STORMSIA_FEED_URL =
  "https://raw.githubusercontent.com/stormsia/proxy-list/main/data/proxies.json";
export const SWEEP_DEFAULT_LIMIT = 30;
export const SWEEP_DEFAULT_VERDICT_TIMEOUT_MS = 12_000;
export const SWEEP_DEFAULT_STAGE_TIMEOUT_MS = 25_000;
const SWEEP_DEFAULT_SETTLE_MS = 250;

export interface SweepCandidate {
  proxy: ProxyConfig;
  /** Canonical credential-free URL, for logs and TUXLER_PROXY. */
  url: string;
  protocol: ProxyProtocol;
  country: string | null;
  asnOrg: string | null;
  /** The proxy's advertised external IP from the feed; compared to YOUR_IP. */
  outIp: string | null;
  rttMs: number | null;
  uptimePct: number | null;
  asnClass: AsnClass;
}

function stringOrNull(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed === "" ? null : trimmed;
}

function finiteNumberOrNull(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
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

/**
 * Filter, dedupe and rank stormsia feed rows, then interleave two SOCKS5
 * candidates per HTTP CONNECT candidate so both supported dialects are sampled.
 * Ranking prefers consumer-looking ASNs, then uptime, then latency; known
 * hosting/cloud ASNs go last.
 */
export function selectSweepCandidates(
  feed: unknown,
  limit: number = SWEEP_DEFAULT_LIMIT,
): SweepCandidate[] {
  if (!Array.isArray(feed) || !Number.isInteger(limit) || limit <= 0) return [];
  const byKey = new Map<string, SweepCandidate>();
  for (const raw of feed) {
    if (raw === null || typeof raw !== "object") continue;
    const row = raw as Record<string, unknown>;
    if (row.state !== "alive") continue;
    const protocolRaw = typeof row.protocol === "string" ? row.protocol.toLowerCase() : "";
    if (protocolRaw !== "socks5" && protocolRaw !== "http") continue;
    const ip = stringOrNull(row.ip);
    const port = finiteNumberOrNull(row.port);
    if (ip === null || net.isIP(ip) === 0) continue;
    if (port === null || !Number.isInteger(port) || port < 1 || port > 65_535) continue;
    const protocol = protocolRaw as ProxyProtocol;
    const key = `${protocol}:${ip}:${port}`;
    if (byKey.has(key)) continue;
    const proxy: ProxyConfig = { protocol, host: ip, port };
    const asnOrg = stringOrNull(row.asn_org);
    const asn = finiteNumberOrNull(row.asn) ?? 0;
    const asnClass = classifyAsn({ asn, prefix: "", country: null, name: asnOrg });
    byKey.set(key, {
      proxy,
      url: formatProxyLabel(proxy),
      protocol,
      country: stringOrNull(row.country),
      asnOrg,
      outIp: stringOrNull(row.out_ip),
      rttMs: finiteNumberOrNull(row.rtt_total_ms),
      uptimePct: finiteNumberOrNull(row.uptime_pct),
      asnClass,
    });
  }

  const candidates = [...byKey.values()];
  const socks = candidates.filter((candidate) => candidate.protocol === "socks5").sort(rankCandidates);
  const http = candidates.filter((candidate) => candidate.protocol === "http").sort(rankCandidates);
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

type SweepVerdict = "unbanned" | "banned" | "mismatch" | "no-verdict" | "error";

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
  host?: string;
  port?: number;
  verdictTimeoutMs?: number;
  stageTimeoutMs?: number;
  /** How long to keep watching for a late BANNED_IP_HOSTING after YOUR_IP. */
  settleMs?: number;
  /** Test seam: defaults to the real Tuxler session starter. */
  start?: typeof startSession;
}

function judgeUnbanned(
  candidate: SweepCandidate,
  observedIp: string,
  started: number,
): CandidateResult {
  if (candidate.outIp === null) {
    return {
      candidate,
      verdict: "mismatch",
      observedIp,
      ok: false,
      detail: "feed row has no out_ip to compare with YOUR_IP",
      ms: Date.now() - started,
    };
  }
  if (observedIp !== candidate.outIp) {
    return {
      candidate,
      verdict: "mismatch",
      observedIp,
      ok: false,
      detail: `YOUR_IP ${observedIp} does not equal advertised out_ip ${candidate.outIp}`,
      ms: Date.now() - started,
    };
  }
  return {
    candidate,
    verdict: "unbanned",
    observedIp,
    ok: true,
    detail: null,
    ms: Date.now() - started,
  };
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
  try {
    const start = options.start ?? startSession;
    const session = await start({
      host: options.host ?? "server1.ipsharkk.com",
      port: options.port ?? 29_990,
      email: options.email,
      password: options.password,
      proxy: candidate.proxy,
      stageTimeoutMs,
    });
    try {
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
            detail:
              snapshot.failure?.message ?? `session ended (${snapshot.state}) before a verdict`,
            ms: Date.now() - started,
          };
        }
        const ready =
          snapshot.frames.includes("LOGIN_FINISHED") &&
          snapshot.frames.includes("YOUR_IP") &&
          snapshot.clientIp !== null &&
          (snapshot.account.changesLimit !== null || snapshot.frames.includes("LIMITS_INFO"));
        if (ready) {
          clearSince ??= Date.now();
          if (Date.now() - clearSince >= settleMs) {
            return judgeUnbanned(candidate, snapshot.clientIp!, started);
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
}

/** Sweep sequentially and stop at the first passing candidate. */
export async function sweepCandidates(
  candidates: readonly SweepCandidate[],
  options: SweepOptions,
): Promise<{ winner: SweepCandidate | null; results: CandidateResult[] }> {
  const results: CandidateResult[] = [];
  for (let index = 0; index < candidates.length; index += 1) {
    const candidate = candidates[index]!;
    const result = await options.probe(candidate);
    results.push(result);
    options.log?.(formatCandidateResult(result, index + 1, candidates.length));
    if (result.ok) return { winner: candidate, results };
  }
  return { winner: null, results };
}
