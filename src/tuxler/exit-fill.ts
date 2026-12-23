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
import type { Duplex } from "node:stream";

import type { ExitRecord, ProxyCandidateRecord } from "../pool/protocol.ts";
import type { ProbeEndpoint, ProbeResult } from "../tree.ts";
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

/** Environment override for the per-pass time box, in milliseconds. */
export const EXIT_FILL_TIME_BOX_MS_ENV = "TUXPOOL_EXIT_FILL_TIME_BOX_MS";
/** Environment override for the pass probe concurrency. */
export const EXIT_FILL_CONCURRENCY_ENV = "TUXPOOL_EXIT_FILL_CONCURRENCY";

/** Five-minute default time box for one fill or refill pass. */
export const EXIT_FILL_DEFAULT_TIME_BOX_MS = 5 * 60_000;
/** Eight probes in flight at once, matching the sweep default. */
export const EXIT_FILL_DEFAULT_CONCURRENCY = 8;
/** Default IP echo endpoint; `EXIT_PROBE_URL` overrides it, as for Tuxler probes. */
export const EXIT_FILL_DEFAULT_ECHO_URL = "http://ipwho.is/";
/** Per-probe timeout for held P2P liveness, matching the Tuxler probe timeout. */
export const P2P_PROBE_TIMEOUT_MS = 5_000;

/** The exposed exit-fill candidate and verdict endpoints of Pool proxy memory. */
export interface ExitFillCandidateClient {
  fetchExitFillCandidates(
    egressProxyKey: string | null,
    signal?: AbortSignal,
  ): Promise<PoolProxyResponse>;
  reportVerdicts(verdicts: readonly ProxyVerdictReport[]): Promise<void>;
}

export interface ExitFillEchoInput {
  candidate: SweepCandidate;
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
}

type ExitFillPassStatus = "completed" | "time-box" | "aborted" | "unavailable";

export interface ExitFillPassOutcome {
  status: ExitFillPassStatus;
  candidates: number;
  probed: number;
  qualified: number;
  rejected: number;
}

export interface ExitFillPassOptions {
  client: ExitFillCandidateClient;
  egressProxyKey: string | null;
  echo: ExitFillEchoFn;
  lookup: AsnLookup;
  ownIps: ReadonlySet<string>;
  heldTuxlerIps: () => ReadonlySet<string>;
  heldProxyKeys: () => ReadonlySet<string>;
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
  now?: () => number;
  signal: AbortSignal;
  onQualified: (qualified: ExitFillQualified) => Promise<boolean> | boolean;
  onVerdict?: (report: ProxyVerdictReport) => Promise<void> | void;
  log?: (line: string) => void;
}

function oneLine(text: string): string {
  return text.replace(/\s+/g, " ").trim().slice(0, 240);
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

const HTTP_MAX_HEADER_BYTES = 16 * 1024;
const HTTP_MAX_BODY_BYTES = 64 * 1024;

/**
 * The default echo: connect through the candidate proxy to the existing IP echo
 * endpoint and read its JSON `{ success, ip, country_code }` answer. It returns
 * whatever the endpoint saw; qualification decides whether that proof passes.
 */
export async function defaultExitFillEcho(
  input: ExitFillEchoInput,
): Promise<ProbeResult> {
  const endpoint = input.endpoint;
  if (endpoint === null) {
    return {
      kind: "endpoint",
      detail: "EXIT_PROBE_URL must be an http:// URL; https:// needs a TLS client",
    };
  }
  if (input.signal?.aborted === true) {
    return { kind: "tunnel", detail: "connect aborted" };
  }
  let stream: Duplex;
  try {
    stream = await connectViaProxy(
      input.proxy,
      { host: endpoint.host, port: endpoint.port },
      Math.min(input.timeoutMs, SWEEP_DEFAULT_CONNECT_TIMEOUT_MS),
      input.signal,
    );
  } catch (error) {
    return { kind: "tunnel", detail: `dial: ${errorDetail(error, input.proxy)}` };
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
      input.signal?.removeEventListener("abort", onAbort);
      stream.destroy();
      resolve(result);
    };
    const onAbort = (): void => finish({ kind: "timeout", detail: "connect aborted" });
    input.signal?.addEventListener("abort", onAbort, { once: true });
    const timer = setTimeout(
      () => finish({ kind: "timeout", detail: "timeout" }),
      Math.max(1, input.timeoutMs),
    );

    const parse = (): void => {
      const headerEnd = buffer.indexOf("\r\n\r\n");
      if (headerEnd === -1) {
        if (buffer.length > HTTP_MAX_HEADER_BYTES) {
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
      if (length > HTTP_MAX_BODY_BYTES) {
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
      const seenIp = typeof record.ip === "string" ? record.ip.trim() : null;
      const seenCountry =
        typeof record.country_code === "string"
          ? record.country_code.trim().toUpperCase()
          : null;
      if (record.success !== true) {
        finish({
          kind: "mismatch",
          ip: seenIp,
          country: seenCountry,
          detail: "endpoint did not confirm success",
        });
        return;
      }
      if (seenIp === null || net.isIP(seenIp) === 0) {
        finish({
          kind: "mismatch",
          ip: seenIp,
          country: seenCountry,
          detail: "endpoint did not name a valid echoed IP",
        });
        return;
      }
      finish({ kind: "ok", ip: seenIp, country: seenCountry });
    };

    stream.on("data", (chunk: Buffer) => {
      buffer = Buffer.concat([buffer, chunk]);
      parse();
    });
    const closed = (): void =>
      finish({ kind: "tunnel", detail: "tunnel closed before the echo answered" });
    stream.on("end", closed);
    stream.on("close", closed);
    stream.on("error", (error: Error) =>
      finish({
        kind: "tunnel",
        detail: `tunnel read: ${errorDetail(error, input.proxy)}`,
      }),
    );
    try {
      stream.write(request);
    } catch (error) {
      finish({
        kind: "tunnel",
        detail: `tunnel write: ${errorDetail(error, input.proxy)}`,
      });
    }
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

function p2pProbeCandidate(record: P2pProbeInput["record"], proxy: ProxyConfig): SweepCandidate {
  return {
    proxy,
    url: formatProxyLabel(proxy),
    proxyUrl: "",
    protocol: proxy.protocol,
    country: record.country ?? "US",
    asnOrg: null,
    outIp: null,
    rttMs: null,
    uptimePct: null,
    asnClass: "consumer",
    source: record.feed ?? "p2p-residential",
  };
}

/**
 * Probe one held P2P Exit through its upstream proxy, using the existing echo
 * path. The probe only passes when the echo reports the held exit IP and US;
 * every detail is redacted so credentials never reach logs or records.
 */
export async function probeP2pExit(input: P2pProbeInput): Promise<ProbeResult> {
  const proxy = input.proxy;
  const candidate = p2pProbeCandidate(input.record, proxy);
  let result: ProbeResult;
  try {
    result = await input.echo({
      candidate,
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
  const echoedIp = typeof result.ip === "string" ? result.ip.trim() : "";
  const echoedCountry =
    typeof result.country === "string" ? result.country.trim().toUpperCase() : "";
  const heldIp = input.record.ip.trim();
  if (echoedIp === "" || net.isIP(echoedIp) === 0) {
    return {
      kind: "mismatch",
      ip: result.ip ?? null,
      country: result.country ?? null,
      detail: "the echo named no valid exit IP",
    };
  }
  if (echoedIp !== heldIp) {
    return {
      kind: "mismatch",
      ip: echoedIp,
      country: echoedCountry === "" ? null : echoedCountry,
      detail: `echoed exit IP ${echoedIp} does not match held exit IP ${heldIp}`,
    };
  }
  if (echoedCountry !== "US") {
    return {
      kind: "mismatch",
      ip: echoedIp,
      country: echoedCountry === "" ? null : echoedCountry,
      detail: `echoed country ${echoedCountry === "" ? "missing" : echoedCountry} is not US`,
    };
  }
  return { kind: "ok", ip: echoedIp, country: "US" };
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

function rejected(verdict: SweepVerdict, detail: string): Rejected {
  return { ok: false, verdict, detail, asnOrg: null, asnClass: null };
}

async function qualifyCandidate(
  candidate: SweepCandidate,
  options: ExitFillPassOptions,
): Promise<Accepted | Rejected | { aborted: true }> {
  const proxy = candidate.proxy;
  if (proxy.protocol !== "socks5" && proxy.protocol !== "http") {
    return rejected("error", "unsupported proxy protocol");
  }
  if (
    proxy.host.trim() === "" ||
    !Number.isInteger(proxy.port) ||
    proxy.port < 1 ||
    proxy.port > 65_535
  ) {
    return rejected("error", "proxy address is malformed");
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
    if (options.signal.aborted) return { aborted: true };
    return rejected("error", `echo failed: ${errorDetail(error, proxy)}`);
  }
  if (options.signal.aborted) return { aborted: true };
  if (echoResult.kind !== "ok") {
    return rejected(
      echoResult.kind === "mismatch" ? "mismatch" : "error",
      `reachability echo ${echoResult.kind}: ${
        echoResult.detail === null || echoResult.detail === undefined
          ? "no detail"
          : redactSecrets(echoResult.detail, proxy)
      }`,
    );
  }
  const echoedIp = typeof echoResult.ip === "string" ? echoResult.ip.trim() : "";
  if (echoedIp === "" || net.isIP(echoedIp) === 0) {
    return rejected("mismatch", "the echo named no valid exit IP");
  }
  const echoedCountry =
    typeof echoResult.country === "string"
      ? echoResult.country.trim().toUpperCase()
      : "";
  if (echoedCountry !== "US") {
    return rejected(
      "mismatch",
      `echoed country ${echoedCountry === "" ? "missing" : echoedCountry} is not US`,
    );
  }
  if (options.ownIps.has(echoedIp)) {
    return rejected(
      "mismatch",
      `echoed exit IP ${echoedIp} equals the runner's own egress IP`,
    );
  }
  if (options.heldTuxlerIps().has(echoedIp)) {
    return rejected(
      "mismatch",
      `echoed exit IP ${echoedIp} duplicates a Tuxler Exit held by the slot`,
    );
  }
  let verdict;
  try {
    verdict = await validateExit({
      ip: echoedIp,
      countryIso: echoedCountry,
      lookup: options.lookup,
      requiredCountry: "US",
    });
  } catch (error) {
    return rejected("error", `registry lookup failed: ${redactSecrets(String(error), proxy)}`);
  }
  if (!verdict.accepted) {
    const reason = verdict.reason;
    const detail = redactSecrets(verdict.detail, proxy);
    if (reason === "hosting") {
      return {
        ok: false,
        verdict: "banned",
        detail,
        asnOrg: verdict.detail,
        asnClass: "hosting",
      };
    }
    if (reason === "not-us") {
      return rejected("mismatch", detail);
    }
    return rejected("error", detail);
  }
  const asnClass = classifyAsn(verdict.asn);
  if (asnClass !== "consumer") {
    return {
      ok: false,
      verdict: asnClass === "hosting" ? "banned" : "error",
      detail: `AS${verdict.asn.asn} is ${asnClass}, not consumer residential`,
      asnOrg: verdict.asn.name,
      asnClass,
    };
  }
  const registryCountry = verdict.asn.country?.trim().toUpperCase() ?? "";
  return {
    ok: true,
    candidate,
    echoedIp,
    registryCountry,
    asnOrg: verdict.asn.name,
    asnClass,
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
  return {
    key: formatProxyKey(candidate.proxy),
    verdict,
    protocol: candidate.protocol,
    host: candidate.proxy.host,
    port: candidate.proxy.port,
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
  const deadline = clock() + timeBoxMs;
  const log = options.log;
  const outcome: ExitFillPassOutcome = {
    status: "completed",
    candidates: 0,
    probed: 0,
    qualified: 0,
    rejected: 0,
  };
  const reportVerdict = async (report: ProxyVerdictReport): Promise<void> => {
    try {
      if (options.onVerdict !== undefined) await options.onVerdict(report);
      else await options.client.reportVerdicts([report]);
    } catch {
      log?.("exit-fill: verdict report failed");
    }
  };

  let response: PoolProxyResponse;
  try {
    response = await options.client.fetchExitFillCandidates(
      options.egressProxyKey,
      options.signal,
    );
  } catch (error) {
    if (options.signal.aborted) {
      outcome.status = "aborted";
      return outcome;
    }
    log?.(
      `exit-fill: pool candidates unavailable (${
        error instanceof Error ? error.message : String(error)
      })`,
    );
    outcome.status = "unavailable";
    return outcome;
  }
  if (options.signal.aborted) {
    outcome.status = "aborted";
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
  const seen = new Set<string>();
  const excludedProxyKey = (key: string): boolean =>
    (options.egressProxyKey !== null && key === options.egressProxyKey) ||
    options.heldProxyKeys().has(key) ||
    coolingKeys.has(key);
  const memoryCandidates: SweepCandidate[] = [];
  for (const record of response.records as ProxyCandidateRecord[]) {
    if (record === null || typeof record !== "object") continue;
    const key = `${record.protocol}:${record.host}:${record.port}`;
    if (seen.has(key)) continue;
    seen.add(key);
    if (excludedProxyKey(key)) continue;
    memoryCandidates.push(poolRecordCandidate(record));
  }
  outcome.candidates = memoryCandidates.length;
  log?.(
    `exit-fill: candidates=${memoryCandidates.length} concurrency=${concurrency} ` +
      `timeBoxMs=${timeBoxMs} egress=${options.egressProxyKey ?? "direct"}`,
  );

  let aborted = false;
  let timedOut = false;
  const probedKeys = new Set<string>();
  const probeBatch = async (batch: readonly SweepCandidate[]): Promise<void> => {
    if (batch.length === 0) return;
    let cursor = 0;
    const workers = Array.from(
      { length: Math.min(concurrency, batch.length) },
      async () => {
        for (;;) {
          if (options.signal.aborted) {
            aborted = true;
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
          const result = await qualifyCandidate(candidate, options);
          if ("aborted" in result) {
            aborted = true;
            return;
          }
          if (options.signal.aborted) {
            aborted = true;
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
              country: kept ? "US" : candidate.country,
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
      outcome.status = "time-box";
      return outcome;
    }
    await probeBatch(memoryCandidates);
  }

  const canFetchFeeds =
    !aborted && !timedOut && !options.signal.aborted && clock() < deadline;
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
          signal: options.signal,
        });
        if (options.signal.aborted) {
          aborted = true;
        } else {
          const usableFeed = fetched.candidates.filter((candidate) => {
            const key = formatProxyKey(candidate.proxy);
            return (
              !seen.has(key) && !probedKeys.has(key) && !excludedProxyKey(key)
            );
          });
          // No fixed Exit cap: rank and interleave every remaining feed candidate.
          const rankedFeed = rankSweepCandidates(usableFeed, usableFeed.length);
          outcome.candidates += rankedFeed.length;
          if (rankedFeed.length > 0) {
            log?.(`exit-fill: feed candidates=${rankedFeed.length}`);
          }
          if (clock() >= deadline) {
            timedOut = true;
          } else {
            await probeBatch(rankedFeed);
          }
        }
      }
    }
  }

  if (options.signal.aborted || aborted) outcome.status = "aborted";
  else if (timedOut) outcome.status = "time-box";
  return outcome;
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
    requestedCountry: "US",
    relayCountryIso: "US",
    registryCountry: input.qualified.registryCountry || "US",
    probedCountry: "US",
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
