/**
 * VPN Gate provider list client.
 *
 * The official VPN Gate API publishes a CSV with a preamble, a header line and
 * rows carrying node metadata plus a base64 OpenVPN configuration. This module
 * parses and validates those rows, deduplicates by node hostname, ranks US nodes
 * by quality, and keeps the last good list when a refresh fails.
 */
import net from "node:net";

/** Official VPN Gate CSV list endpoint. */
export const VPNGATE_CSV_URL = "https://www.vpngate.net/api/iphone/";
/** Per-fetch timeout for the VPN Gate list. */
const VPNGATE_FETCH_TIMEOUT_MS = 30_000;

export interface VpnGateNode {
  hostname: string;
  address: string;
  score: number;
  ping: number;
  speed: number;
  /** Country display name from the list. */
  country: string;
  /** ISO-2 country code from the list, uppercase. */
  countryCode: string;
  sessions: number;
  /** Node uptime from the list, in the list's own units. */
  uptime: number;
  users: number;
  traffic: number;
  logType: string;
  operator: string;
  message: string;
  /** Decoded OpenVPN configuration text. */
  openVpnConfig: string;
}

export type VpnGateListOutcome = "fresh" | "cached" | "empty";

export interface VpnGateListResult {
  /** The fresh list, the last good list on failure, or an empty list when none exists. */
  nodes: VpnGateNode[];
  outcome: VpnGateListOutcome;
  /** Failure reason when outcome is not `fresh`; null on success. */
  error: string | null;
  /** Epoch ms of the latest good list, or null when none was ever fetched. */
  lastGoodAt: number | null;
}

export interface VpnGateProviderClientOptions {
  /** Injected fetch seam; defaults to the global fetch. */
  fetchImpl?: typeof fetch;
  url?: string;
  timeoutMs?: number;
  /** Optional external abort signal. */
  signal?: AbortSignal;
  log?: (line: string) => void;
  /** Test seam for the last-good timestamp; defaults to Date.now. */
  now?: () => number;
}

const HEADER_COLUMNS = {
  hostname: "hostname",
  address: "ip",
  score: "score",
  ping: "ping",
  speed: "speed",
  country: "countrylong",
  countryCode: "countryshort",
  sessions: "numvpnsessions",
  uptime: "uptime",
  users: "totalusers",
  traffic: "totaltraffic",
  logType: "logtype",
  operator: "operator",
  message: "message",
  config: "openvpnconfigdatabase64",
} as const;

type HeaderKey = keyof typeof HEADER_COLUMNS;

function normalizeHeaderCell(value: string): string {
  return value
    .replace(/^\uFEFF/, "")
    .replace(/^[#*\s]+/, "")
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]/g, "");
}

function parseCsvLine(line: string): string[] {
  const fields: string[] = [];
  let field = "";
  let inQuotes = false;
  for (let index = 0; index < line.length; index += 1) {
    const char = line[index]!;
    if (inQuotes) {
      if (char === '"') {
        if (line[index + 1] === '"') {
          field += '"';
          index += 1;
        } else {
          inQuotes = false;
        }
      } else {
        field += char;
      }
    } else if (char === '"' && field === "") {
      inQuotes = true;
    } else if (char === ",") {
      fields.push(field);
      field = "";
    } else {
      field += char;
    }
  }
  fields.push(field);
  return fields;
}

function findHeader(line: string): { indices: Record<HeaderKey, number>; length: number } | null {
  const cells = parseCsvLine(line);
  const normalized = cells.map((cell) => normalizeHeaderCell(cell));
  const indices = {} as Record<HeaderKey, number>;
  for (const [key, column] of Object.entries(HEADER_COLUMNS) as [HeaderKey, string][]) {
    const index = normalized.indexOf(column);
    if (index === -1) return null;
    indices[key] = index;
  }
  return { indices, length: cells.length };
}

function parseNonNegativeNumber(value: string): number | null {
  const trimmed = value.trim();
  if (!/^\d+(?:\.\d+)?$/.test(trimmed)) return null;
  const parsed = Number(trimmed);
  return Number.isFinite(parsed) ? parsed : null;
}

function isValidHostname(value: string): boolean {
  return (
    value.length <= 253 &&
    /^[A-Za-z0-9](?:[A-Za-z0-9.-]*[A-Za-z0-9])?$/.test(value) &&
    !value.includes("..")
  );
}

/**
 * Decode the base64 OpenVPN configuration column. Missing, malformed base64,
 * non-UTF-8 bytes and text without any OpenVPN directive are rejected.
 */
export function decodeOpenVpnConfig(value: string): string | null {
  const trimmed = value.trim();
  if (
    trimmed === "" ||
    trimmed.length % 4 !== 0 ||
    !/^[A-Za-z0-9+/]+={0,2}$/.test(trimmed)
  ) {
    return null;
  }
  const bytes = Buffer.from(trimmed, "base64");
  if (bytes.length === 0) return null;
  let text: string;
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return null;
  }
  if (/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(text)) return null;
  if (!/^\s*(?:client|remote|dev)\b/m.test(text)) return null;
  return text;
}

/**
 * Parse the official VPN Gate CSV: skip the preamble until the header line,
 * validate each row, decode its OpenVPN configuration and deduplicate by node
 * hostname, keeping the first occurrence. Malformed rows are dropped without
 * discarding valid rows.
 */
export function parseVpnGateCsv(csv: string): VpnGateNode[] {
  const lines = csv.replace(/^\uFEFF/, "").split(/\r?\n/);
  let header: { indices: Record<HeaderKey, number>; length: number } | null = null;
  let start = lines.length;
  for (let index = 0; index < lines.length; index += 1) {
    const found = findHeader(lines[index]!);
    if (found !== null) {
      header = found;
      start = index + 1;
      break;
    }
  }
  if (header === null) return [];

  const { indices, length: headerLength } = header;
  const byHostname = new Map<string, VpnGateNode>();
  for (let index = start; index < lines.length; index += 1) {
    const rawLine = lines[index]!;
    const trimmedLine = rawLine.trim();
    if (trimmedLine === "" || trimmedLine.startsWith("*") || trimmedLine.startsWith("#")) {
      continue;
    }
    const fields = parseCsvLine(rawLine);
    if (fields.length !== headerLength) continue;

    const hostname = fields[indices.hostname]!.trim();
    const address = fields[indices.address]!.trim();
    if (!isValidHostname(hostname) || net.isIP(address) === 0) continue;

    const score = parseNonNegativeNumber(fields[indices.score]!);
    const ping = parseNonNegativeNumber(fields[indices.ping]!);
    const speed = parseNonNegativeNumber(fields[indices.speed]!);
    const sessions = parseNonNegativeNumber(fields[indices.sessions]!);
    const uptime = parseNonNegativeNumber(fields[indices.uptime]!);
    const users = parseNonNegativeNumber(fields[indices.users]!);
    const traffic = parseNonNegativeNumber(fields[indices.traffic]!);
    if (
      score === null ||
      ping === null ||
      speed === null ||
      sessions === null ||
      uptime === null ||
      users === null ||
      traffic === null
    ) {
      continue;
    }

    const country = fields[indices.country]!.trim();
    const countryCodeRaw = fields[indices.countryCode]!.trim();
    if (country === "" || !/^[A-Za-z]{2}$/.test(countryCodeRaw)) continue;
    const openVpnConfig = decodeOpenVpnConfig(fields[indices.config]!);
    if (openVpnConfig === null) continue;

    const key = hostname.toLowerCase();
    if (byHostname.has(key)) continue;
    byHostname.set(key, {
      hostname,
      address,
      score,
      ping,
      speed,
      country,
      countryCode: countryCodeRaw.toUpperCase(),
      sessions,
      uptime,
      users,
      traffic,
      logType: fields[indices.logType]!.trim(),
      operator: fields[indices.operator]!.trim(),
      message: fields[indices.message]!.trim(),
      openVpnConfig,
    });
  }
  return [...byHostname.values()];
}

/**
 * Rank nodes by score descending, ping ascending, uptime descending and
 * hostname ascending. Quality is ordering only; no node is filtered by score.
 */
export function rankVpnGateNodes(nodes: readonly VpnGateNode[]): VpnGateNode[] {
  return [...nodes].sort((left, right) => {
    if (left.score !== right.score) return right.score - left.score;
    if (left.ping !== right.ping) return left.ping - right.ping;
    if (left.uptime !== right.uptime) return right.uptime - left.uptime;
    if (left.hostname < right.hostname) return -1;
    if (left.hostname > right.hostname) return 1;
    return 0;
  });
}

/**
 * Rank US nodes by score descending, ping ascending, uptime descending and
 * hostname ascending. Quality is ordering only; no node is filtered by score.
 */
export function rankUsVpnGateNodes(nodes: readonly VpnGateNode[]): VpnGateNode[] {
  return rankVpnGateNodes(
    nodes.filter((node) => node.countryCode.toUpperCase() === "US"),
  );
}

/** Fetch the VPN Gate list through an injected fetch seam and retain the last good list. */
export class VpnGateProviderClient {
  private readonly fetchImpl: typeof fetch;
  private readonly url: string;
  private readonly timeoutMs: number;
  private readonly signal: AbortSignal | undefined;
  private readonly log: ((line: string) => void) | undefined;
  private readonly now: () => number;
  private lastGoodNodes: VpnGateNode[] | null = null;
  private lastGoodAt: number | null = null;

  constructor(options: VpnGateProviderClientOptions = {}) {
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.url = options.url ?? VPNGATE_CSV_URL;
    this.timeoutMs = options.timeoutMs ?? VPNGATE_FETCH_TIMEOUT_MS;
    this.signal = options.signal;
    this.log = options.log;
    this.now = options.now ?? Date.now;
  }

  async fetchList(): Promise<VpnGateListResult> {
    let error: string;
    try {
      const timeoutSignal = AbortSignal.timeout(this.timeoutMs);
      const response = await this.fetchImpl(this.url, {
        headers: { accept: "text/csv, text/plain" },
        signal:
          this.signal === undefined
            ? timeoutSignal
            : AbortSignal.any([timeoutSignal, this.signal]),
      });
      if (!response.ok) {
        error = `HTTP ${response.status}`;
      } else {
        const text = await response.text();
        const nodes = parseVpnGateCsv(text);
        if (nodes.length === 0) {
          error = "no valid rows";
        } else {
          this.lastGoodNodes = nodes;
          this.lastGoodAt = this.now();
          this.log?.(`vpngate: list fresh nodes=${nodes.length}`);
          return {
            nodes: [...nodes],
            outcome: "fresh",
            error: null,
            lastGoodAt: this.lastGoodAt,
          };
        }
      }
    } catch (caught) {
      const name = caught instanceof Error ? caught.name : "";
      error = name === "TimeoutError" || name === "AbortError" ? "timed out" : "network error";
    }
    this.log?.(`vpngate: list fetch failed (${error})`);
    if (this.lastGoodNodes !== null) {
      return {
        nodes: [...this.lastGoodNodes],
        outcome: "cached",
        error,
        lastGoodAt: this.lastGoodAt,
      };
    }
    return { nodes: [], outcome: "empty", error, lastGoodAt: null };
  }
}
