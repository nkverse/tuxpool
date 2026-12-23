/**
 * Stage 1 + workflow proxy picker: sweep the built-in open-source proxy feeds
 * best-effort with login-only Tuxler sessions (zero changes) and stop at the
 * first proxy Tuxler does not mark BANNED_IP_HOSTING.
 *
 *   npm run probe:sweep
 *   npm run probe:sweep -- --limit 20
 *   npm run probe:sweep -- --concurrency 6
 *   npm run probe:sweep -- --feeds url1,url2 --extra-feeds extra
 *   npm run probe:sweep -- --write-env   # export TUXLER_PROXY to $GITHUB_ENV
 *
 * Candidates are probed by a concurrent worker pool inside a hard time-box so
 * one dead feed or dead proxy does not spend the whole build window. Pass condition:
 * login and account frames arrived, no BANNED_IP_HOSTING arrived
 * through the settle window, YOUR_IP is not this runner's own direct egress IP
 * (the proxy actually carried the session), the bucket on that egress IP is
 * fresh (`changesUsed === 0`, matching the runner's spent-bucket check), and the
 * egress IP is not a running slot's previous bucket (read from the pool snapshot
 * when pool env is present). The login must also finish within `--max-probe-ms`
 * and the proxy must carry several fresh connections to the Tuxler entry host.
 * Feed `out_ip` is logged for visibility only. Exits 1 when no candidate passes,
 * so a workflow step can fail before any Tuxler change is spent. Proxy
 * credentials and the pool token are never logged.
 */
import { appendFileSync } from "node:fs";
import {
  SWEEP_DEFAULT_CONCURRENCY,
  SWEEP_DEFAULT_CONFIRM_CONNECTIONS,
  SWEEP_DEFAULT_CONFIRM_TIMEOUT_MS,
  SWEEP_DEFAULT_CONNECT_TIMEOUT_MS,
  SWEEP_DEFAULT_LIMIT,
  SWEEP_DEFAULT_MAX_CONNECT_ATTEMPTS,
  SWEEP_DEFAULT_MAX_PROBE_MS,
  SWEEP_DEFAULT_STAGE_TIMEOUT_MS,
  SWEEP_DEFAULT_TIME_BOX_MS,
  SWEEP_DEFAULT_VERDICT_TIMEOUT_MS,
  fetchOwnEgressIp,
  httpPoolProxyClient,
  probeCandidateViaTuxler,
  resolveSweepFeeds,
  sweepExclusionsFromSnapshot,
  sweepWithPool,
} from "../src/tuxler/sweep.ts";

/**
 * Previous bucket egress IPs of running slots plus active P2P Lease proxy keys
 * read from the Pool snapshot. Re-sweeping a previous bucket repeats a spent or
 * failed bucket, and picking an actively leased proxy would use a consumer's
 * exit as Tuxler login egress. Best effort: a missing or unreadable snapshot
 * leaves both sets empty.
 */
async function fetchSweepExclusions(): Promise<{
  excludeIps: Set<string>;
  excludeKeys: Set<string>;
}> {
  const empty = { excludeIps: new Set<string>(), excludeKeys: new Set<string>() };
  const poolUrl = process.env.TUXPOOL_POOL_URL;
  const poolToken = process.env.TUXPOOL_POOL_TOKEN;
  if (!poolUrl || !poolToken) return empty;
  try {
    const response = await fetch(`${poolUrl.replace(/\/+$/, "")}/v1/snapshot`, {
      headers: { authorization: `Bearer ${poolToken}` },
      signal: AbortSignal.timeout(10_000),
    });
    if (!response.ok) {
      console.log(`sweep: pool snapshot unavailable (HTTP ${response.status})`);
      return empty;
    }
    const exclusions = sweepExclusionsFromSnapshot(await response.json());
    if (exclusions.excludeIps.size > 0) {
      console.log(
        `sweep: excluding previous bucket egress IP(s)=${[...exclusions.excludeIps].sort().join(",")}`,
      );
    }
    if (exclusions.excludeKeys.size > 0) {
      console.log(
        `sweep: excluding active lease proxy key(s)=${[...exclusions.excludeKeys].sort().join(",")}`,
      );
    }
    return exclusions;
  } catch (error) {
    console.log(
      `sweep: pool snapshot unavailable (${error instanceof Error ? error.message : String(error)})`,
    );
    return empty;
  }
}

function arg(name: string, fallback: string): string {
  const index = process.argv.indexOf(name);
  return index === -1 ? fallback : (process.argv[index + 1] ?? fallback);
}

function argOptional(name: string): string | undefined {
  const index = process.argv.indexOf(name);
  if (index === -1) return undefined;
  const value = process.argv[index + 1];
  return value === undefined || value.startsWith("--") ? "" : value;
}

function positiveInt(name: string, fallback: number): number {
  const raw = arg(name, String(fallback));
  const value = Number(raw);
  if (!Number.isInteger(value) || value <= 0) {
    console.error(`${name} must be a positive integer, got ${raw}`);
    process.exit(1);
  }
  return value;
}

const email = process.env.TUXLER_USERNAME ?? process.env.TUXLER_EMAIL;
const password = process.env.TUXLER_PASSWD ?? process.env.TUXLER_PASSWORD;
if (!email || !password) {
  console.error("missing TUXLER_USERNAME / TUXLER_PASSWD");
  process.exit(1);
}

const limit = positiveInt("--limit", SWEEP_DEFAULT_LIMIT);
const concurrency = positiveInt("--concurrency", SWEEP_DEFAULT_CONCURRENCY);
const verdictTimeoutMs = positiveInt("--verdict-timeout-ms", SWEEP_DEFAULT_VERDICT_TIMEOUT_MS);
const stageTimeoutMs = positiveInt("--stage-timeout-ms", SWEEP_DEFAULT_STAGE_TIMEOUT_MS);
const maxProbeMs = positiveInt("--max-probe-ms", SWEEP_DEFAULT_MAX_PROBE_MS);
const confirmTimeoutMs = positiveInt(
  "--confirm-timeout-ms",
  SWEEP_DEFAULT_CONFIRM_TIMEOUT_MS,
);
const confirmConnections = positiveInt(
  "--confirm-connections",
  SWEEP_DEFAULT_CONFIRM_CONNECTIONS,
);
const maxConnectAttempts = positiveInt(
  "--max-connect-attempts",
  SWEEP_DEFAULT_MAX_CONNECT_ATTEMPTS,
);
const connectTimeoutMs = positiveInt(
  "--connect-timeout-ms",
  SWEEP_DEFAULT_CONNECT_TIMEOUT_MS,
);
const timeBoxMs = positiveInt("--time-box-ms", SWEEP_DEFAULT_TIME_BOX_MS);
const feeds = resolveSweepFeeds({
  ...(argOptional("--feed") === undefined ? {} : { feed: argOptional("--feed") }),
  ...(argOptional("--feeds") === undefined ? {} : { feeds: argOptional("--feeds") }),
  ...(argOptional("--extra-feeds") === undefined ? {} : { extraFeeds: argOptional("--extra-feeds") }),
  env: process.env,
});
const writeEnv = process.argv.includes("--write-env");
const requirePartiallySpent = process.argv.includes("--require-partially-spent");
const partialMinRemaining = positiveInt("--min-remaining-changes", 1);

if (writeEnv && (process.env.GITHUB_ENV ?? "") === "") {
  console.error("--write-env requires GITHUB_ENV");
  process.exit(1);
}

let ownIp: string;
try {
  ownIp = await fetchOwnEgressIp();
} catch (error) {
  console.error(`sweep: ${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
}
console.log(`sweep: direct egress ip=${ownIp}`);
const { excludeIps: excludedIps, excludeKeys } = await fetchSweepExclusions();

const poolUrl = process.env.TUXPOOL_POOL_URL ?? "";
const poolToken = process.env.TUXPOOL_POOL_TOKEN ?? "";
const poolClient =
  poolUrl !== "" && poolToken !== ""
    ? httpPoolProxyClient({ url: poolUrl, token: poolToken })
    : null;
console.log(
  `sweep: excluded=${excludedIps.size > 0 ? [...excludedIps].sort().join(",") : "none"} ` +
    `excludedKeys=${excludeKeys.size} ` +
    `poolMemory=${poolClient === null ? "off" : "on"}`,
);

const { winner, results, candidates } = await sweepWithPool({
  feeds,
  pool: poolClient,
  limit,
  concurrency,
  timeBoxMs,
  excludeIps: excludedIps,
  excludeKeys,
  probe: (candidate) =>
    probeCandidateViaTuxler(candidate, {
      email,
      password,
      ownIp,
      verdictTimeoutMs,
      stageTimeoutMs,
      maxProbeMs,
      confirmTimeoutMs,
      confirmConnections,
      maxConnectAttempts,
      connectTimeoutMs,
      excludeIps: excludedIps,
      bucketPolicy: requirePartiallySpent ? "partially-spent" : "fresh",
      ...(requirePartiallySpent ? { partialMinRemaining } : {}),
    }),
  log: (line) => console.log(line),
});
if (candidates.length === 0) {
  console.error("sweep: no usable SOCKS5/HTTP proxy candidate in the active feeds or pool memory");
  process.exit(1);
}

if (winner === null) {
  const counts = new Map<string, number>();
  for (const result of results) counts.set(result.verdict, (counts.get(result.verdict) ?? 0) + 1);
  const summary = [...counts.entries()].map(([verdict, count]) => `${verdict}=${count}`).join(" ");
  console.error(`sweep: no passing proxy after ${results.length} candidate(s) (${summary})`);
  process.exit(1);
}

if (writeEnv) {
  // Full URL (with credentials when present) goes silently to GITHUB_ENV; only
  // the credential-free label is printed.
  appendFileSync(process.env.GITHUB_ENV!, `TUXLER_PROXY=${winner.proxyUrl}\n`);
  console.log(`selected proxy=${winner.url} (exported TUXLER_PROXY)`);
} else {
  console.log(`winner: ${winner.url}`);
}
if (requirePartiallySpent) {
  console.log("sweep: selected a partially spent bucket for the gate-relaxation experiment");
}
process.exit(0);
