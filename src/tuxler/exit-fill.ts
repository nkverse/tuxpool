/**
 * Runner exit-fill: turn US consumer-ASN free proxies into Slot-held P2P Exits.
 *
 * A pass asks Pool proxy memory for candidates, proves each through an active
 * CONNECT echo and the routing registry, and hands qualifying candidates to the
 * Slot, which registers them on its Gateway and in the Pool as they pass. The
 * per-probe timeout and connect limit reuse the sweep's existing values; the
 * pass budget is a five-minute box at concurrency 8 with no fixed Exit cap.
 *
 * Proxy credentials stay in the ProxyConfig handed to the dialers. Labels,
 * verdicts and log lines are credential-free.
 */
import net from "node:net";

import { exitIdentity, isValidProxyPort } from "@tuxpool/protocol";
import type { ExitRecord, ProxyCandidateRecord } from "../pool/protocol.ts";
import { oneLine } from "../oneline.ts";
import type { ProbeEndpoint, ProbeResult } from "../tree.ts";
import {
  ECHO_DEFAULT_URL,
  ECHO_PROBE_TIMEOUT_MS,
  probeEchoEndpoint,
} from "./echo.ts";
import {
  connectViaProxy,
  formatProxyKey,
  formatProxyLabel,
  formatProxyUrl,
  type ProxyConfig,
  type ProxyProtocol,
} from "./proxy.ts";
import {
  SWEEP_DEFAULT_CONNECT_TIMEOUT_MS,
  SWEEP_FEED_FETCH_TIMEOUT_MS,
  fetchSweepFeeds,
  poolRecordCandidate,
  rankSweepCandidates,
  resolveSweepFeeds,
  type PoolProxyResponse,
  type ProxyVerdictReport,
  type SweepCandidate,
  type SweepFeed,
  type SweepVerdict,
} from "./sweep.ts";
import {
  classifyAsn,
  validateExit,
  type AsnClass,
  type AsnLookup,
} from "./validate.ts";
import type { VpnGateListClient } from "../vpngate/egress-selection.ts";
import type { VpnGateListResult, VpnGateNode } from "../vpngate/provider.ts";
import type { VpnTunnel } from "../vpngate/tunnel-supervisor.ts";
import {
  runVpnGateUsExitPass,
  type VpnGateExitQualifyResult,
  type VpnGateExitSupervisor,
  type VpnGateExitVerdictReport,
} from "../vpngate/us-exits.ts";

/** Environment override for the per-pass time box, in milliseconds. */
export const EXIT_FILL_TIME_BOX_MS_ENV = "TUXPOOL_EXIT_FILL_TIME_BOX_MS";
/** Environment override for the pass probe concurrency. */
export const EXIT_FILL_CONCURRENCY_ENV = "TUXPOOL_EXIT_FILL_CONCURRENCY";
/** Environment override for the free-feed candidate window cap per pass. */
export const EXIT_FILL_FEED_CAP_ENV = "TUXPOOL_EXIT_FILL_FEED_CAP";
/** Environment override for the maximum verdicts sent per Pool report request. */
export const EXIT_FILL_VERDICT_BATCH_SIZE_ENV = "TUXPOOL_EXIT_FILL_VERDICT_BATCH_SIZE";

/** Five-minute default time box for one fill or refill pass. */
export const EXIT_FILL_DEFAULT_TIME_BOX_MS = 5 * 60_000;
/** Eight probes in flight at once, matching the sweep default. */
export const EXIT_FILL_DEFAULT_CONCURRENCY = 8;
/** Default free-feed candidate window per pass. */
export const EXIT_FILL_DEFAULT_FEED_CAP = 500;
/** Default maximum verdicts per Pool report request. */
export const EXIT_FILL_DEFAULT_VERDICT_BATCH_SIZE = 50;
/** Default IP echo endpoint; `EXIT_PROBE_URL` overrides it, as for Tuxler probes. */
export const EXIT_FILL_DEFAULT_ECHO_URL = ECHO_DEFAULT_URL;
/** Per-probe timeout for held P2P liveness, matching the Tuxler probe timeout. */
export const P2P_PROBE_TIMEOUT_MS = ECHO_PROBE_TIMEOUT_MS;

/** The one country exit-fill qualifies and echoes for. */
export const EXIT_FILL_COUNTRY = "US";

/** The exposed exit-fill candidate and verdict endpoints of Pool proxy memory. */
export interface ExitFillCandidateClient {
  fetchExitFillCandidates(
    egressProxyKey: string | null,
    signal?: AbortSignal,
  ): Promise<PoolProxyResponse>;
  reportVerdicts(verdicts: readonly ProxyVerdictReport[]): Promise<void>;
}

export interface ExitFillEchoInput {
  /** Present for a qualification probe; absent for a held P2P liveness probe. */
  candidate?: SweepCandidate;
  proxy: ProxyConfig;
  endpoint: ProbeEndpoint | null;
  timeoutMs: number;
  signal?: AbortSignal;
}

/** Opens a CONNECT through the candidate proxy to the IP echo endpoint. */
export type ExitFillEchoFn = (input: ExitFillEchoInput) => Promise<ProbeResult>;

export interface ExitFillQualified {
  candidate: SweepCandidate;
  echoedIp: string;
  registryCountry: string;
  asnOrg: string | null;
  asnClass: AsnClass;
  /** Present only for a VPN Gate US exit candidate reached through a tunnel. */
  vpnGate?: {
    node: VpnGateNode;
    tunnel: VpnTunnel;
    identity: string;
  };
}

interface ExitFillVpnGateOptions {
  provider: VpnGateListClient;
  supervisor: VpnGateExitSupervisor;
  /** The Slot's fixed egress identity, excluded from exit registration. */
  activeEgressIdentity?: string | null;
  /** Already-held or cooled node identities skipped by refresh/refill. */
  excludedIdentities?: () => ReadonlySet<string>;
  /** Observes each provider fetch with the ranked US nodes for inventory. */
  onList?: (list: VpnGateListResult, rankedUs: VpnGateNode[]) => Promise<void> | void;
}

type ExitFillPassStatus = "completed" | "time-box" | "aborted" | "unavailable";

export interface ExitFillPassOutcome {
  status: ExitFillPassStatus;
  candidates: number;
  probed: number;
  qualified: number;
  rejected: number;
}

/** Cursor shared between passes so each feed window advances through the ranked feed. */
export interface ExitFillFeedWindowState {
  /** Offset into the ranked free-feed candidate list for the next pass. */
  offset: number;
}

/**
 * Deterministic initial feed-window offset from a Runner process's persistent
 * identity. New Runner processes for the same Slot do not all start at the
 * ranked feed head; an absent run id keeps the historical head start for tests
 * and ad-hoc local runs.
 */
export function initialExitFillFeedWindowOffset(
  slot: string,
  runId: string | null | undefined,
): number {
  const identity = runId?.trim() ?? "";
  if (identity === "") return 0;
  const text = `${slot.trim()}\u0000${identity}`;
  let hash = 2166136261;
  for (let index = 0; index < text.length; index += 1) {
    hash ^= text.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 0;
}

export interface ExitFillPassOptions {
  client: ExitFillCandidateClient;
  egressProxyKey: string | null;
  echo: ExitFillEchoFn;
  lookup: AsnLookup;
  ownIps: ReadonlySet<string>;
  heldTuxlerIps: () => ReadonlySet<string>;
  /** IPs already held by P2P or VPN Gate Exits in this Slot. */
  heldExitIps?: () => ReadonlySet<string>;
  heldProxyKeys: () => ReadonlySet<string>;
  /** VPN Gate US exit source tried ahead of memory and sweep feeds. */
  vpnGate?: ExitFillVpnGateOptions;
  /**
   * Feed list for the lazy feed fallback. Absent resolves the sweep's
   * operator overrides and built-in feeds; an empty list disables fallback.
   */
  feeds?: readonly SweepFeed[];
  /** Test seam for feed fetching; defaults to global fetch. */
  feedFetch?: typeof fetch;
  endpoint: ProbeEndpoint | null;
  timeoutMs: number;
  timeBoxMs?: number;
  concurrency?: number;
  /** Maximum free-feed candidates probed in this pass; defaults to 500. */
  feedCap?: number;
  /** Shared rotation cursor advanced after each free-feed window. */
  feedWindow?: ExitFillFeedWindowState;
  /** Maximum verdicts sent per Pool report request; defaults to 50. */
  verdictBatchSize?: number;
  now?: () => number;
  signal: AbortSignal;
  onQualified: (qualified: ExitFillQualified) => Promise<boolean> | boolean;
  log?: (line: string) => void;
}

/** Remove any proxy credential text from an error or detail before it is logged. */
function redactSecrets(text: string, proxy: ProxyConfig): string {
  let out = text;
  const secrets = [
    proxy.password,
    proxy.username,
    proxy.username !== undefined || proxy.password !== undefined ? formatProxyUrl(proxy) : undefined,
  ];
  for (const secret of secrets) {
    if (secret === undefined || secret === "") continue;
    out = out.split(secret).join("[redacted]");
    const encoded = encodeURIComponent(secret);
    if (encoded !== secret) out = out.split(encoded).join("[redacted]");
  }
  return out;
}

function errorDetail(error: unknown, proxy: ProxyConfig): string {
  return redactSecrets(error instanceof Error ? error.message : String(error), proxy);
}

/**
 * The default echo: connect through the candidate proxy to the existing IP echo
 * endpoint and read its JSON `{ success, ip, country_code }` answer. It returns
 * whatever the endpoint saw; qualification decides whether that proof passes.
 */
export async function defaultExitFillEcho(
  input: ExitFillEchoInput,
): Promise<ProbeResult> {
  const endpoint = input.endpoint;
  return probeEchoEndpoint({
    endpoint,
    timeoutMs: input.timeoutMs,
    ...(input.signal === undefined ? {} : { signal: input.signal }),
    redact: (text) => redactSecrets(text, input.proxy),
    dial: (target) =>
      connectViaProxy(
        input.proxy,
        target,
        Math.min(input.timeoutMs, SWEEP_DEFAULT_CONNECT_TIMEOUT_MS),
        input.signal,
      ),
  });
}

export interface P2pProbeInput {
  record: Pick<
    ExitRecord,
    "ip" | "source" | "feed" | "protocol" | "host" | "port" | "country"
  >;
  proxy: ProxyConfig;
  echo: ExitFillEchoFn;
  endpoint: ProbeEndpoint | null;
  timeoutMs?: number;
  signal?: AbortSignal;
}

/** The shared decoded shape of one echo result before caller-specific checks. */
type DecodedEcho =
  | {
      status: "not-ok";
      kind: ProbeResult["kind"];
      detail: string | null;
      ip: string | null;
      country: string | null;
    }
  | { status: "invalid-ip"; ip: string | null; country: string | null }
  | { status: "non-us"; ip: string; country: string | null }
  | { status: "ok"; ip: string; country: string };

/** Decode and redact one echo result; both qualification and liveness share it. */
function decodeEchoResult(result: ProbeResult, proxy: ProxyConfig): DecodedEcho {
  if (result.kind !== "ok") {
    const detail =
      result.detail === null || result.detail === undefined
        ? (result.detail ?? null)
        : redactSecrets(result.detail, proxy);
    return {
      status: "not-ok",
      kind: result.kind,
      detail,
      ip: result.ip ?? null,
      country: result.country ?? null,
    };
  }
  const echoedIp = typeof result.ip === "string" ? result.ip.trim() : "";
  const echoedCountry =
    typeof result.country === "string" ? result.country.trim().toUpperCase() : "";
  if (echoedIp === "" || net.isIP(echoedIp) === 0) {
    return {
      status: "invalid-ip",
      ip: result.ip ?? null,
      country: result.country ?? null,
    };
  }
  if (echoedCountry !== EXIT_FILL_COUNTRY) {
    return {
      status: "non-us",
      ip: echoedIp,
      country: echoedCountry === "" ? null : echoedCountry,
    };
  }
  return { status: "ok", ip: echoedIp, country: EXIT_FILL_COUNTRY };
}

/**
 * Probe one held P2P Exit through its upstream proxy, using the existing echo
 * path. The probe only passes when the echo reports the held exit IP and US;
 * every detail is redacted so credentials never reach logs or records. Its echo
 * input carries the proxy only; there is no synthetic SweepCandidate.
 */
export async function probeP2pExit(input: P2pProbeInput): Promise<ProbeResult> {
  const proxy = input.proxy;
  let result: ProbeResult;
  try {
    result = await input.echo({
      proxy,
      endpoint: input.endpoint,
      timeoutMs: input.timeoutMs ?? P2P_PROBE_TIMEOUT_MS,
      ...(input.signal === undefined ? {} : { signal: input.signal }),
    });
  } catch (error) {
    return {
      kind: "endpoint",
      detail: `probe failed: ${errorDetail(error, proxy)}`,
    };
  }
  if (result.kind !== "ok") {
    const detail =
      result.detail === null || result.detail === undefined
        ? result.detail
        : redactSecrets(result.detail, proxy);
    return { ...result, ...(detail === undefined ? {} : { detail }) };
  }
  const decoded = decodeEchoResult(result, proxy);
  if (decoded.status === "invalid-ip") {
    return {
      kind: "mismatch",
      ip: decoded.ip,
      country: decoded.country,
      detail: "the echo named no valid exit IP",
    };
  }
  if (decoded.status === "non-us") {
    return {
      kind: "mismatch",
      ip: decoded.ip,
      country: decoded.country,
      detail: `echoed country ${decoded.country ?? "missing"} is not US`,
    };
  }
  if (decoded.status !== "ok") {
    return {
      kind: decoded.kind,
      ip: decoded.ip,
      country: decoded.country,
      ...(decoded.detail === null ? {} : { detail: decoded.detail }),
    };
  }
  const echoedIp = decoded.ip;
  const heldIp = input.record.ip.trim();
  if (echoedIp !== heldIp) {
    return {
      kind: "mismatch",
      ip: echoedIp,
      country: decoded.country,
      detail: `echoed exit IP ${echoedIp} does not match held exit IP ${heldIp}`,
    };
  }
  return { kind: "ok", ip: echoedIp, country: EXIT_FILL_COUNTRY };
}

interface Rejected {
  ok: false;
  verdict: SweepVerdict;
  detail: string;
  asnOrg: string | null;
  asnClass: AsnClass | null;
}

interface Accepted extends ExitFillQualified {
  ok: true;
}

type QualificationFailureCode =
  | "protocol"
  | "address"
  | "echo-error"
  | "echo-not-ok"
  | "echo-invalid-ip"
  | "echo-non-us"
  | "own-ip"
  | "held-tuxler-ip"
  | "held-exit-ip"
  | "registry-error"
  | "registry-hosted"
  | "registry-not-us"
  | "registry-unclassifiable"
  | "asn-not-consumer";

type QualificationCoreResult =
  | {
      status: "ok";
      echoedIp: string;
      registryCountry: string;
      asnOrg: string | null;
      asnClass: AsnClass;
    }
  | { status: "aborted" }
  | {
      status: "fail";
      code: QualificationFailureCode;
      detail: string;
      echoKind?: ProbeResult["kind"];
      echoCountry?: string | null;
      asnOrg?: string | null;
      asnClass?: AsnClass | null;
    };

/**
 * The shared echo, duplicate, registry and ASN proof both P2P and VPN Gate
 * candidates pass; callers only map the named failure into their own verdict
 * vocabulary. A candidate passes only through a US consumer-ASN exit.
 */
async function qualifyShared(
  candidate: SweepCandidate,
  options: ExitFillPassOptions,
): Promise<QualificationCoreResult> {
  const proxy = candidate.proxy;
  if (proxy.protocol !== "socks5" && proxy.protocol !== "http") {
    return { status: "fail", code: "protocol", detail: "unsupported proxy protocol" };
  }
  if (proxy.host.trim() === "" || !isValidProxyPort(proxy.port)) {
    return { status: "fail", code: "address", detail: "proxy address is malformed" };
  }
  let echoResult: ProbeResult;
  try {
    echoResult = await options.echo({
      candidate,
      proxy,
      endpoint: options.endpoint,
      timeoutMs: options.timeoutMs,
      signal: options.signal,
    });
  } catch (error) {
    if (options.signal.aborted) return { status: "aborted" };
    return {
      status: "fail",
      code: "echo-error",
      detail: `echo failed: ${errorDetail(error, proxy)}`,
    };
  }
  if (options.signal.aborted) return { status: "aborted" };
  const decoded = decodeEchoResult(echoResult, proxy);
  if (decoded.status === "not-ok") {
    return {
      status: "fail",
      code: "echo-not-ok",
      detail: `reachability echo ${decoded.kind}: ${decoded.detail ?? "no detail"}`,
      echoKind: decoded.kind,
      echoCountry: decoded.country,
    };
  }
  if (decoded.status === "invalid-ip") {
    return {
      status: "fail",
      code: "echo-invalid-ip",
      detail: "the echo named no valid exit IP",
    };
  }
  if (decoded.status === "non-us") {
    return {
      status: "fail",
      code: "echo-non-us",
      detail: `echoed country ${decoded.country ?? "missing"} is not US`,
    };
  }
  const echoedIp = decoded.ip;
  const echoedCountry = decoded.country;
  if (options.ownIps.has(echoedIp)) {
    return {
      status: "fail",
      code: "own-ip",
      detail: `echoed exit IP ${echoedIp} equals the runner's own egress IP`,
    };
  }
  if (options.heldTuxlerIps().has(echoedIp)) {
    return {
      status: "fail",
      code: "held-tuxler-ip",
      detail: `echoed exit IP ${echoedIp} duplicates a Tuxler Exit held by the slot`,
    };
  }
  if (options.heldExitIps?.().has(echoedIp) === true) {
    return {
      status: "fail",
      code: "held-exit-ip",
      detail: `echoed exit IP ${echoedIp} duplicates a P2P or VPN Gate Exit held by the slot`,
    };
  }
  let verdict;
  try {
    verdict = await validateExit({
      ip: echoedIp,
      countryIso: echoedCountry,
      lookup: options.lookup,
      requiredCountry: EXIT_FILL_COUNTRY,
    });
  } catch (error) {
    return {
      status: "fail",
      code: "registry-error",
      detail: `registry lookup failed: ${redactSecrets(String(error), proxy)}`,
    };
  }
  if (!verdict.accepted) {
    const detail = redactSecrets(verdict.detail, proxy);
    if (verdict.reason === "hosting") {
      return {
        status: "fail",
        code: "registry-hosted",
        detail,
        asnOrg: verdict.detail,
        asnClass: "hosting",
      };
    }
    if (verdict.reason === "not-us") {
      return { status: "fail", code: "registry-not-us", detail };
    }
    return { status: "fail", code: "registry-unclassifiable", detail };
  }
  const asnClass = classifyAsn(verdict.asn);
  if (asnClass !== "consumer") {
    return {
      status: "fail",
      code: "asn-not-consumer",
      detail: `AS${verdict.asn.asn} is ${asnClass}, not consumer residential`,
      asnOrg: verdict.asn.name,
      asnClass,
    };
  }
  const registryCountry = verdict.asn.country?.trim().toUpperCase() ?? "";
  return {
    status: "ok",
    echoedIp,
    registryCountry,
    asnOrg: verdict.asn.name,
    asnClass,
  };
}

function p2pVerdictForFailure(failure: Extract<QualificationCoreResult, { status: "fail" }>): SweepVerdict {
  switch (failure.code) {
    case "protocol":
    case "address":
    case "echo-error":
    case "registry-error":
    case "registry-unclassifiable":
      return "error";
    case "echo-not-ok":
      return failure.echoKind === "mismatch" ? "mismatch" : "error";
    case "echo-invalid-ip":
    case "echo-non-us":
    case "own-ip":
    case "held-tuxler-ip":
    case "held-exit-ip":
    case "registry-not-us":
      return "mismatch";
    case "registry-hosted":
      return "banned";
    case "asn-not-consumer":
      return failure.asnClass === "hosting" ? "banned" : "error";
  }
}

async function qualifyCandidate(
  candidate: SweepCandidate,
  options: ExitFillPassOptions,
): Promise<Accepted | Rejected | { aborted: true }> {
  const result = await qualifyShared(candidate, options);
  if (result.status === "aborted") return { aborted: true };
  if (result.status === "fail") {
    return {
      ok: false,
      verdict: p2pVerdictForFailure(result),
      detail: result.detail,
      asnOrg: result.asnOrg ?? null,
      asnClass: result.asnClass ?? null,
    };
  }
  return {
    ok: true,
    candidate,
    echoedIp: result.echoedIp,
    registryCountry: result.registryCountry,
    asnOrg: result.asnOrg,
    asnClass: result.asnClass,
  };
}

function vpnGateReject(
  verdict: Extract<VpnGateExitQualifyResult, { ok: false }>["verdict"],
  proxyVerdict: SweepVerdict,
  detail: string,
  extra: { asnOrg?: string | null; asnClass?: AsnClass | null } = {},
): Extract<VpnGateExitQualifyResult, { ok: false }> {
  return { ok: false, verdict, proxyVerdict, detail, ...extra };
}

async function qualifyVpnGateCandidate(
  node: VpnGateNode,
  tunnel: VpnTunnel,
  candidate: SweepCandidate,
  options: ExitFillPassOptions,
): Promise<VpnGateExitQualifyResult> {
  const result = await qualifyShared(candidate, options);
  if (result.status === "aborted") return { aborted: true };
  if (result.status === "fail") {
    const meta = {
      ...(result.asnOrg === undefined || result.asnOrg === null ? {} : { asnOrg: result.asnOrg }),
      ...(result.asnClass === undefined || result.asnClass === null
        ? {}
        : { asnClass: result.asnClass }),
    };
    switch (result.code) {
      case "protocol":
      case "address":
      case "echo-error":
        return vpnGateReject("echo-failed", "error", result.detail, meta);
      case "echo-not-ok":
        if (
          result.echoKind === "mismatch" &&
          result.echoCountry !== null &&
          result.echoCountry !== undefined &&
          result.echoCountry.toUpperCase() !== EXIT_FILL_COUNTRY
        ) {
          return vpnGateReject("non-us-echo", "mismatch", result.detail, meta);
        }
        return vpnGateReject("echo-failed", "error", result.detail, meta);
      case "echo-invalid-ip":
        return vpnGateReject("echo-failed", "error", result.detail, meta);
      case "echo-non-us":
        return vpnGateReject("non-us-echo", "mismatch", result.detail, meta);
      case "own-ip":
        return vpnGateReject("own-egress-ip", "mismatch", result.detail, meta);
      case "held-tuxler-ip":
      case "held-exit-ip":
        return vpnGateReject("duplicate-ip", "mismatch", result.detail, meta);
      case "registry-error":
        return vpnGateReject("registry-error", "error", result.detail, meta);
      case "registry-hosted":
        return vpnGateReject("hosting-asn", "banned", result.detail, meta);
      case "registry-not-us":
        return vpnGateReject("non-us-registry", "mismatch", result.detail, meta);
      case "registry-unclassifiable":
        return vpnGateReject("unclassifiable-asn", "error", result.detail, {
          ...meta,
          asnClass: "unclassifiable",
        });
      case "asn-not-consumer":
        return vpnGateReject(
          result.asnClass === "hosting" ? "hosting-asn" : "unclassifiable-asn",
          result.asnClass === "hosting" ? "banned" : "error",
          result.detail,
          meta,
        );
    }
  }
  return {
    ok: true,
    qualified: {
      candidate,
      echoedIp: result.echoedIp,
      registryCountry: result.registryCountry,
      asnOrg: result.asnOrg,
      asnClass: result.asnClass,
      vpnGate: {
        node,
        tunnel,
        identity: exitIdentity({
          ip: "",
          port: 0,
          source: "vpngate",
          protocol: "socks5",
          host: node.hostname,
        }),
      },
    },
  };
}

function exitFillVerdictReport(
  candidate: SweepCandidate,
  verdict: SweepVerdict,
  extra: {
    asnOrg?: string | null;
    asnClass?: AsnClass | null;
    country?: string | null;
  } = {},
): ProxyVerdictReport {
  const proxy = candidate.proxy;
  return {
    key: formatProxyKey(proxy),
    verdict,
    protocol: candidate.protocol,
    host: proxy.host,
    port: proxy.port,
    ...(proxy.username === undefined ? {} : { username: proxy.username }),
    ...(proxy.password === undefined ? {} : { password: proxy.password }),
    source: candidate.source ?? null,
    country: extra.country !== undefined ? extra.country : candidate.country,
    asnOrg: extra.asnOrg !== undefined ? extra.asnOrg : candidate.asnOrg,
    asnClass: extra.asnClass !== undefined ? extra.asnClass : candidate.asnClass,
    uptimePct: candidate.uptimePct,
    rttMs: candidate.rttMs,
    exitSource: "p2p-residential",
  };
}

/**
 * One memory-first exit-fill pass. Candidate records are deduped by their
 * credential-free proxy key; a candidate already held by this Slot is skipped.
 * Passing candidates are handed to `onQualified` as soon as they qualify.
 */
export async function runExitFillPass(
  options: ExitFillPassOptions,
): Promise<ExitFillPassOutcome> {
  const clock = options.now ?? Date.now;
  const timeBoxMs = Math.max(1, options.timeBoxMs ?? EXIT_FILL_DEFAULT_TIME_BOX_MS);
  const concurrency = Math.max(
    1,
    Math.floor(options.concurrency ?? EXIT_FILL_DEFAULT_CONCURRENCY),
  );
  const feedCap = Math.max(1, Math.floor(options.feedCap ?? EXIT_FILL_DEFAULT_FEED_CAP));
  const verdictBatchSize = Math.max(
    1,
    Math.floor(options.verdictBatchSize ?? EXIT_FILL_DEFAULT_VERDICT_BATCH_SIZE),
  );
  const log = options.log;
  const outcome: ExitFillPassOutcome = {
    status: "completed",
    candidates: 0,
    probed: 0,
    qualified: 0,
    rejected: 0,
  };
  const pendingVerdicts: ProxyVerdictReport[] = [];
  let verdictChain: Promise<void> = Promise.resolve();
  const drainVerdicts = async (force: boolean): Promise<void> => {
    while (
      pendingVerdicts.length >= verdictBatchSize ||
      (force && pendingVerdicts.length > 0)
    ) {
      const batch = pendingVerdicts.splice(0, verdictBatchSize);
      try {
        await options.client.reportVerdicts(batch);
      } catch {
        log?.("exit-fill: verdict report failed");
      }
    }
  };
  const reportVerdict = (report: ProxyVerdictReport): Promise<void> => {
    pendingVerdicts.push(report);
    if (pendingVerdicts.length < verdictBatchSize) return Promise.resolve();
    const run = (): Promise<void> => drainVerdicts(false);
    verdictChain = verdictChain.then(run, run);
    return verdictChain;
  };
  const flushVerdicts = async (): Promise<void> => {
    const run = (): Promise<void> => drainVerdicts(true);
    verdictChain = verdictChain.then(run, run);
    await verdictChain;
  };
  const parentAborted = (): boolean => options.signal.aborted;

  // Each source phase gets its own deadline signal and time box: a slow or
  // timing-out VPN Gate phase can never cancel or starve the P2P memory and
  // sweep phase, and a parent stop still reports as aborted rather than time-box.
  const makePhase = () => {
    const controller = new AbortController();
    let deadlineFired = false;
    const timer = setTimeout(() => {
      deadlineFired = true;
      controller.abort();
    }, timeBoxMs);
    const signal = AbortSignal.any([options.signal, controller.signal]);
    const phaseOptions: ExitFillPassOptions = { ...options, signal };
    const race = <T>(promise: Promise<T>): Promise<T> =>
      new Promise<T>((resolve, reject) => {
        if (signal.aborted) {
          reject(new Error("exit-fill phase aborted"));
          return;
        }
        const onAbort = (): void => reject(new Error("exit-fill phase aborted"));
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
    return { signal, options: phaseOptions, race, deadlineFired: () => deadlineFired, clear: () => clearTimeout(timer) };
  };

  try {
  let vpnTimedOut = false;
  if (options.vpnGate !== undefined) {
    const phase = makePhase();
    try {
      const reportVpnGateVerdict = async (
        report: VpnGateExitVerdictReport,
      ): Promise<void> => {
        await reportVerdict({
          key: report.identity,
          verdict: report.proxyVerdict,
          protocol: "socks5",
          host: report.node.hostname,
          port: report.tunnel?.proxy.port ?? 0,
          source: "vpngate",
          country:
            report.proxyVerdict === "unbanned"
              ? EXIT_FILL_COUNTRY
              : (report.country ?? report.node.country),
          asnOrg:
            report.asnOrg === undefined
              ? report.node.operator === ""
                ? null
                : report.node.operator
              : report.asnOrg,
          asnClass: report.asnClass ?? null,
          uptimePct: null,
          rttMs: report.node.ping,
          exitSource: "vpngate",
        });
      };
      try {
        const vpnGate = await phase.race(
          runVpnGateUsExitPass({
            provider: options.vpnGate.provider,
            supervisor: options.vpnGate.supervisor,
            activeEgressIdentity: options.vpnGate.activeEgressIdentity ?? null,
            ...(options.vpnGate.excludedIdentities === undefined
              ? {}
              : { excludedIdentities: options.vpnGate.excludedIdentities }),
            ...(options.vpnGate.onList === undefined ? {} : { onList: options.vpnGate.onList }),
            qualify: (input) =>
              phase.race(
                qualifyVpnGateCandidate(
                  input.node,
                  input.tunnel,
                  input.candidate,
                  phase.options,
                ),
              ),
            onQualified: options.onQualified,
            onVerdict: reportVpnGateVerdict,
            signal: phase.signal,
            ...(log === undefined ? {} : { log }),
          }),
        );
        outcome.candidates += vpnGate.candidates;
        outcome.probed += vpnGate.probed;
        outcome.qualified += vpnGate.qualified;
        outcome.rejected += vpnGate.rejected;
        if (parentAborted()) {
          outcome.status = "aborted";
          return outcome;
        }
        if (phase.deadlineFired() || phase.signal.aborted) {
          vpnTimedOut = true;
        }
      } catch (error) {
        if (parentAborted()) {
          outcome.status = "aborted";
          return outcome;
        }
        if (phase.deadlineFired() || phase.signal.aborted) {
          vpnTimedOut = true;
          log?.("exit-fill: vpngate phase hit its time box; continuing with P2P and sweep feeds");
        } else {
          log?.(
            `exit-fill: vpngate phase failed (${
              error instanceof Error ? error.message : String(error)
            })`,
          );
        }
      }
    } finally {
      phase.clear();
    }
  }
  if (parentAborted()) {
    outcome.status = "aborted";
    return outcome;
  }

  const phase = makePhase();
  const { signal: passSignal, options: passOptions, race: raceAbort } = phase;
  const deadline = clock() + timeBoxMs;
  const deadlineFired = (): boolean => phase.deadlineFired();
  try {
    let response: PoolProxyResponse;
    try {
      response = await raceAbort(
        options.client.fetchExitFillCandidates(options.egressProxyKey, passSignal),
      );
    } catch (error) {
      if (parentAborted()) {
        outcome.status = "aborted";
        return outcome;
      }
      if (deadlineFired()) {
        outcome.status = "time-box";
        return outcome;
      }
      log?.(
        `exit-fill: pool candidates unavailable (${
          error instanceof Error ? error.message : String(error)
        })`,
      );
      outcome.status = vpnTimedOut ? "time-box" : "unavailable";
      return outcome;
    }
    if (parentAborted()) {
      outcome.status = "aborted";
      return outcome;
    }
    if (deadlineFired()) {
      outcome.status = "time-box";
      return outcome;
    }

    const coolingKeys = new Set<string>();
    const nowAtFetch = clock();
    for (const entry of response.cooling ?? []) {
      if (
        entry !== null &&
        typeof entry === "object" &&
        typeof entry.key === "string" &&
        entry.cooldownUntil > nowAtFetch
      ) {
        coolingKeys.add(entry.key);
      }
    }
    // Pool-side role exclusions (active Lease, running Slot egress, own egress)
    // are credential-free keys in the additive response; feed fallback skips
    // them before probing rather than waiting for registration to refuse.
    const excludedKeys = new Set<string>();
    for (const key of response.excluded ?? []) {
      if (typeof key === "string" && key !== "") excludedKeys.add(key);
    }
    const seen = new Set<string>();
    const excludedProxyKey = (key: string): boolean =>
      (options.egressProxyKey !== null && key === options.egressProxyKey) ||
      options.heldProxyKeys().has(key) ||
      coolingKeys.has(key) ||
      excludedKeys.has(key);
    const memoryCandidates: SweepCandidate[] = [];
    for (const record of response.records as ProxyCandidateRecord[]) {
      if (record === null || typeof record !== "object") continue;
      const key = `${record.protocol}:${record.host}:${record.port}`;
      if (seen.has(key)) continue;
      seen.add(key);
      if (excludedProxyKey(key)) continue;
      memoryCandidates.push(poolRecordCandidate(record));
    }
    outcome.candidates += memoryCandidates.length;
    log?.(
      `exit-fill: candidates=${memoryCandidates.length} concurrency=${concurrency} ` +
        `timeBoxMs=${timeBoxMs} egress=${options.egressProxyKey ?? "direct"}`,
    );

    let aborted = false;
    let timedOut = false;
    const noteAbort = (): void => {
      if (parentAborted()) aborted = true;
      else if (deadlineFired() || passSignal.aborted) timedOut = true;
    };
    const probedKeys = new Set<string>();
    const probeBatch = async (batch: readonly SweepCandidate[]): Promise<void> => {
      if (batch.length === 0) return;
      let cursor = 0;
      const workers = Array.from(
        { length: Math.min(concurrency, batch.length) },
        async () => {
          for (;;) {
            if (passSignal.aborted) {
              noteAbort();
              return;
            }
            if (cursor >= batch.length) return;
            if (clock() >= deadline) {
              timedOut = true;
              return;
            }
            const index = cursor;
            cursor += 1;
            const candidate = batch[index]!;
            const key = formatProxyKey(candidate.proxy);
            if (probedKeys.has(key)) continue;
            if (excludedProxyKey(key)) continue;
            probedKeys.add(key);
            const result = await qualifyCandidate(candidate, passOptions);
            if ("aborted" in result) {
              noteAbort();
              return;
            }
            if (passSignal.aborted) {
              noteAbort();
              return;
            }
            outcome.probed += 1;
            if (!result.ok) {
              outcome.rejected += 1;
              log?.(
                `exit-fill ${index + 1}/${batch.length} ${candidate.url} ` +
                  `verdict=${result.verdict} detail="${oneLine(result.detail)}"`,
              );
              await reportVerdict(
                exitFillVerdictReport(candidate, result.verdict, {
                  ...(result.asnOrg === null ? {} : { asnOrg: result.asnOrg }),
                  ...(result.asnClass === null ? {} : { asnClass: result.asnClass }),
                }),
              );
              continue;
            }
            let kept = false;
            try {
              kept = await options.onQualified(result);
            } catch (error) {
              log?.(
                `exit-fill: register ${formatProxyLabel(candidate.proxy)} failed (${errorDetail(
                  error,
                  candidate.proxy,
                )})`,
              );
            }
            if (kept) {
              outcome.qualified += 1;
              log?.(
                `exit-fill ${index + 1}/${batch.length} ${candidate.url} ` +
                  `qualified ip=${result.echoedIp} feed=${candidate.source ?? "?"}`,
              );
            } else {
              outcome.rejected += 1;
              log?.(
                `exit-fill ${index + 1}/${batch.length} ${candidate.url} ` +
                  `verdict=excluded detail="not kept by the slot"`,
              );
            }
            await reportVerdict(
              exitFillVerdictReport(candidate, kept ? "unbanned" : "excluded", {
                ...(result.asnOrg === null ? {} : { asnOrg: result.asnOrg }),
                asnClass: result.asnClass,
                country: kept ? EXIT_FILL_COUNTRY : candidate.country,
              }),
            );
          }
        },
      );
      await Promise.all(workers);
    };

    // Memory candidates always run to exhaustion (or the pass deadline) before
    // the feed fallback is fetched: no feed work may jump ahead of memory.
    if (memoryCandidates.length > 0) {
      if (clock() >= deadline) {
        outcome.status = vpnTimedOut ? "time-box" : "time-box";
        return outcome;
      }
      await probeBatch(memoryCandidates);
    }

    const canFetchFeeds =
      !aborted && !timedOut && !passSignal.aborted && clock() < deadline;
    if (canFetchFeeds) {
      const feeds = options.feeds ?? resolveSweepFeeds({ env: process.env });
      if (feeds.length > 0) {
        const remaining = deadline - clock();
        if (remaining <= 0) {
          timedOut = true;
        } else {
          const fetched = await fetchSweepFeeds(feeds, {
            ...(options.feedFetch === undefined ? {} : { fetchImpl: options.feedFetch }),
            timeoutMs: Math.min(
              SWEEP_FEED_FETCH_TIMEOUT_MS,
              Math.max(1, Math.floor(remaining)),
            ),
            ...(log === undefined ? {} : { log }),
            signal: passSignal,
          });
          if (parentAborted()) {
            aborted = true;
          } else if (deadlineFired()) {
            timedOut = true;
          } else {
            const usableFeed = fetched.candidates.filter((candidate) => {
              const key = formatProxyKey(candidate.proxy);
              return (
                !seen.has(key) && !probedKeys.has(key) && !excludedProxyKey(key)
              );
            });
            // Rank all usable feed candidates, then probe only the pass's capped
            // rotating window over that ranking. The cursor lives at the pass
            // caller so later passes advance through the rest of the feed.
            const rankedFeed = rankSweepCandidates(usableFeed, usableFeed.length);
            const total = rankedFeed.length;
            const rawOffset = options.feedWindow?.offset ?? 0;
            const start =
              total === 0
                ? 0
                : ((Math.trunc(Number.isFinite(rawOffset) ? rawOffset : 0) % total) + total) %
                  total;
            const count = Math.min(feedCap, total);
            const feedCandidates: SweepCandidate[] = [];
            for (let index = 0; index < count; index += 1) {
              feedCandidates.push(rankedFeed[(start + index) % total]!);
            }
            if (options.feedWindow !== undefined) {
              options.feedWindow.offset = total === 0 ? 0 : (start + count) % total;
            }
            outcome.candidates += feedCandidates.length;
            if (total > 0) {
              log?.(
                `exit-fill: feed candidates=${feedCandidates.length} available=${total} ` +
                  `offset=${start} cap=${feedCap}`,
              );
            }
            if (clock() >= deadline) {
              timedOut = true;
            } else {
              await probeBatch(feedCandidates);
            }
          }
        }
      }
    }

    if (parentAborted() || aborted) outcome.status = "aborted";
    else if (timedOut || deadlineFired() || vpnTimedOut) outcome.status = "time-box";
    return outcome;
  } finally {
    phase.clear();
  }
  } finally {
    await flushVerdicts();
  }
}

/** Build the VPN Gate ExitRecord a qualifying US node registers. */
export function buildVpnGateExitRecord(input: {
  qualified: ExitFillQualified;
  slot: string;
  bucket: string | null;
  probeExpiresAt: number;
  now: number;
}): ExitRecord {
  const vpnGate = input.qualified.vpnGate;
  if (vpnGate === undefined) {
    throw new Error("buildVpnGateExitRecord requires a VPN Gate qualified candidate");
  }
  const proxy = input.qualified.candidate.proxy;
  return {
    ip: input.qualified.echoedIp,
    relayHost: null,
    port: proxy.port,
    depth: 0,
    via: [],
    country: "United States",
    city: null,
    slot: input.slot,
    source: "vpngate",
    feed: null,
    protocol: "socks5",
    host: vpnGate.node.hostname,
    bucket: input.bucket,
    live: true,
    requestedCountry: EXIT_FILL_COUNTRY,
    relayCountryIso: EXIT_FILL_COUNTRY,
    registryCountry: input.qualified.registryCountry || EXIT_FILL_COUNTRY,
    probedCountry: EXIT_FILL_COUNTRY,
    probedIp: input.qualified.echoedIp,
    probeOk: true,
    lastProbeAt: input.now,
    probeExpiresAt: input.probeExpiresAt,
    probeFailure: null,
    firstSeen: input.now,
    lastSeen: input.now,
  };
}

/** Build the P2P ExitRecord a qualifying candidate registers. Credentials omitted. */
export function buildExitFillRecord(input: {
  qualified: ExitFillQualified;
  slot: string;
  bucket: string | null;
  probeExpiresAt: number;
  now: number;
}): ExitRecord {
  const proxy = input.qualified.candidate.proxy;
  const record: ExitRecord = {
    ip: input.qualified.echoedIp,
    relayHost: null,
    port: proxy.port,
    depth: 0,
    via: [],
    country: "United States",
    city: null,
    slot: input.slot,
    source: "p2p-residential",
    feed: input.qualified.candidate.source ?? null,
    protocol: proxy.protocol as ProxyProtocol,
    host: proxy.host,
    bucket: input.bucket,
    live: true,
    requestedCountry: EXIT_FILL_COUNTRY,
    relayCountryIso: EXIT_FILL_COUNTRY,
    registryCountry: input.qualified.registryCountry || EXIT_FILL_COUNTRY,
    probedCountry: EXIT_FILL_COUNTRY,
    probedIp: input.qualified.echoedIp,
    probeOk: true,
    lastProbeAt: input.now,
    probeExpiresAt: input.probeExpiresAt,
    probeFailure: null,
    firstSeen: input.now,
    lastSeen: input.now,
  };
  return record;
}
