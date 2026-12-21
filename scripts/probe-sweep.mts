/**
 * Stage 1 + workflow proxy picker: sweep the free stormsia proxy list with
 * login-only Tuxler sessions (zero changes) and stop at the first proxy Tuxler
 * does not mark BANNED_IP_HOSTING.
 *
 *   npm run probe:sweep
 *   npm run probe:sweep -- --limit 20
 *   npm run probe:sweep -- --concurrency 4
 *   npm run probe:sweep -- --write-env   # export TUXLER_PROXY to $GITHUB_ENV
 *
 * Candidates are probed in small concurrent batches so a 60-candidate sweep does
 * not spend ten minutes waiting on dead proxies one at a time. Pass condition:
 * login and account frames arrived, no BANNED_IP_HOSTING arrived
 * through the settle window, YOUR_IP is not this runner's own direct egress IP
 * (the proxy actually carried the session), and the bucket on that egress IP is
 * fresh (`changesUsed === 0`, matching the runner's spent-bucket check). The
 * login must also finish within `--max-probe-ms` and the proxy must carry one
 * fresh second connection to the Tuxler entry host. Feed `out_ip` is logged for
 * visibility only. Exits 1 when no candidate passes, so a workflow step can fail
 * before any Tuxler change is spent. Proxy credentials are never logged.
 */
import { appendFileSync } from "node:fs";
import {
  STORMSIA_FEED_URL,
  SWEEP_DEFAULT_CONCURRENCY,
  SWEEP_DEFAULT_CONFIRM_TIMEOUT_MS,
  SWEEP_DEFAULT_CONNECT_TIMEOUT_MS,
  SWEEP_DEFAULT_LIMIT,
  SWEEP_DEFAULT_MAX_CONNECT_ATTEMPTS,
  SWEEP_DEFAULT_MAX_PROBE_MS,
  SWEEP_DEFAULT_STAGE_TIMEOUT_MS,
  SWEEP_DEFAULT_VERDICT_TIMEOUT_MS,
  fetchOwnEgressIp,
  probeCandidateViaTuxler,
  selectSweepCandidates,
  sweepCandidates,
} from "../src/tuxler/sweep.ts";

function arg(name: string, fallback: string): string {
  const index = process.argv.indexOf(name);
  return index === -1 ? fallback : (process.argv[index + 1] ?? fallback);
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
const maxConnectAttempts = positiveInt(
  "--max-connect-attempts",
  SWEEP_DEFAULT_MAX_CONNECT_ATTEMPTS,
);
const connectTimeoutMs = positiveInt(
  "--connect-timeout-ms",
  SWEEP_DEFAULT_CONNECT_TIMEOUT_MS,
);
const feedUrl = arg("--feed", process.env.TUXLER_SWEEP_FEED ?? STORMSIA_FEED_URL);
const writeEnv = process.argv.includes("--write-env");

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

let response: Response;
try {
  response = await fetch(feedUrl, {
    headers: { accept: "application/json" },
    signal: AbortSignal.timeout(30_000),
  });
} catch (error) {
  console.error(`feed fetch failed: ${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
}
if (!response.ok) {
  console.error(`feed fetch failed: HTTP ${response.status}`);
  process.exit(1);
}
let feed: unknown;
try {
  feed = await response.json();
} catch {
  console.error("feed body was not JSON");
  process.exit(1);
}

const candidates = selectSweepCandidates(feed, limit);
console.log(
  `sweep: feed=${feedUrl} rows=${Array.isArray(feed) ? feed.length : "?"} ` +
    `selected=${candidates.length} limit=${limit} concurrency=${concurrency}`,
);
if (candidates.length === 0) {
  console.error("sweep: no usable SOCKS5/HTTP proxy candidate in the feed");
  process.exit(1);
}

const { winner, results } = await sweepCandidates(candidates, {
  probe: (candidate) =>
    probeCandidateViaTuxler(candidate, {
      email,
      password,
      ownIp,
      verdictTimeoutMs,
      stageTimeoutMs,
      maxProbeMs,
      confirmTimeoutMs,
      maxConnectAttempts,
      connectTimeoutMs,
    }),
  log: (line) => console.log(line),
  concurrency,
});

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
process.exit(0);
