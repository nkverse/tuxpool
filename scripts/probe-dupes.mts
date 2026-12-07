/**
 * Does a fresh Root from a spent Bucket return a duplicate IP, and when?
 *
 *   npm run probe:dupes -- --buys 20
 *   npm run probe:dupes -- --buys 20 --liveness
 *
 * Each buy opens a *fresh* session and asks for one change, so every buy is a
 * fresh Root. A fresh session does not refresh the Bucket: a Bucket is
 * `(account, egress IP)`, and a new Root is metered on the same home Bucket. The
 * probe reads the Bucket before each buy (from the buying session, which spends
 * nothing to log in) and after it (a free login), and records the relay outcome,
 * the returned `ip:port`, whether that IP was already seen in this run, and the
 * depletion band the buy was spent from.
 *
 * Duplicate identity is IP-based across all buys, matching the ledger and the
 * registry: a new port on an address already seen is still a duplicate, and is
 * counted in its own column so port reuse is visible separately.
 *
 * The run is bounded: by `--buys` and by the home Bucket's remaining Allowance.
 * It stops on a `limit` or `not-available` reply, on relay silence, or at the
 * cap, and prints a summary with the Changes it spent. Every buy that delivers
 * an address costs one Change; one that gets no reply costs none that the probe
 * can count, so the Bucket's own counter is reported as the ground truth.
 *
 * `--liveness` is optional and costs no Change: it proves the latest delivered
 * address — when that address repeated an earlier buy — through the existing
 * exit probe. It is reported as skipped, never failed, when the probe endpoint is
 * unusable.
 *
 * Exit 0 means the measurement ran, including a negative or short result. Exit 2
 * means it could not start (missing credentials, or no Bucket read on buy 0).
 */
import {
  BucketUnreadableError,
  readBucket,
  readBucketFromSession,
  type BucketState,
} from "../src/bucket.ts";
import {
  classifyBuys,
  isRepeat,
  probeStopReason,
  remainingAllowance,
  type BuyObservation,
  type ClassifiedBuy,
} from "../src/duplicate-rate.ts";
import { classifyLifetime } from "../src/lifetime.ts";
import { defaultProbe, parseProbeEndpoint } from "../src/tree.ts";
import type { ChangeOutcome } from "../src/tuxler/change.ts";
import { startSession, type TuxlerSession } from "../src/tuxler/control.ts";
import { DEFAULT_RELAY_ENTRY_HOST } from "../src/tuxler/exit.ts";
import { exitTunnelDialer } from "../src/tuxler/transport.ts";

function arg(name: string, fallback: string): string {
  const index = process.argv.indexOf(name);
  return index === -1 ? fallback : (process.argv[index + 1] ?? fallback);
}

/** A flag counts when it is present, or when its value is `1`/`true`. */
function flag(name: string): boolean {
  if (!process.argv.includes(name)) return false;
  const value = arg(name, "1").toLowerCase();
  return value === "1" || value === "true";
}

const email = process.env.TUXLER_USERNAME ?? process.env.TUXLER_EMAIL ?? "";
const password = process.env.TUXLER_PASSWD ?? process.env.TUXLER_PASSWORD ?? "";
if (email === "" || password === "") {
  console.error(
    "missing TUXLER_USERNAME / TUXLER_PASSWD (or TUXLER_EMAIL / TUXLER_PASSWORD); no Change was spent",
  );
  process.exit(2);
}
const credentials = { email, password };

const entryHost = process.env.TUXLER_HOST ?? DEFAULT_RELAY_ENTRY_HOST;
const relayPort = 29_990;
/** How long one change may take before the relay is counted as silent. */
const changeTimeoutMs = 30_000;
/** The same pacing the pool uses: the relay ignores a change it sees too soon. */
const gapMs = Math.max(0, Number(arg("--gap", "5000")));
const cap = Math.max(1, Math.floor(Number(arg("--buys", "10"))));
const country = arg("--country", "US").trim().toUpperCase() || "US";
const wantLiveness = flag("--liveness");

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

function describe(error: unknown): string {
  return error instanceof Error ? `${error.name}: ${error.message}` : String(error);
}

function describeOutcome(outcome: ChangeOutcome): Record<string, unknown> {
  switch (outcome.kind) {
    case "changed":
      return {
        kind: outcome.kind,
        tag: outcome.tag,
        lastOfBucket: outcome.lastOfBucket,
      };
    case "no-change":
      return { kind: outcome.kind, tag: outcome.tag };
    case "incomplete":
      return { kind: outcome.kind, tag: outcome.tag, reason: outcome.reason };
    case "exit-unavailable":
      return { kind: outcome.kind, tag: outcome.tag, limitReached: outcome.limitReached };
    default:
      return { kind: outcome.kind, tag: outcome.tag };
  }
}

/** The bucket after a buy. An unreadable bucket is evidence, never a crash. */
async function readAfter(): Promise<BucketState | { unreadable: string }> {
  try {
    return await readBucket({ ...credentials, relayHost: entryHost });
  } catch (error) {
    return {
      unreadable:
        error instanceof BucketUnreadableError ? error.message : describe(error),
    };
  }
}

function stop(session: TuxlerSession | null): void {
  if (session === null) return;
  try {
    session.stop();
  } catch {
    /* closing a broken session must not stop the report */
  }
}

/** An exit held open for the liveness arm, so its address is still owned. */
interface Held {
  session: TuxlerSession;
  host: string;
  ip: string;
  port: number;
  /** The buy that delivered it, for the summary. */
  buy: number;
  /** Whether this address repeated an earlier buy. */
  repeated: boolean;
}

interface Run {
  records: BuyObservation[];
  homeBucket: string | null;
  usedStart: number | null;
  usedEnd: number | null;
  limit: number | null;
  stop: string;
  held: Held | null;
  /** True when the most recent buy could not read the Bucket afterwards. */
  afterUnreadable: boolean;
}

interface LivenessResult {
  verdict: string;
  ip?: string;
  port?: number;
  seenIp?: string | null;
  detail?: string | null;
}

/**
 * Prove the held address through the exit's own relay port, the existing probe
 * path. No Change is spent: the session that bought the exit is still alive.
 */
async function runLiveness(held: Held): Promise<LivenessResult> {
  if (!held.repeated) {
    return {
      verdict: "skipped",
      ip: held.ip,
      detail: "the latest delivered exit did not repeat an earlier address",
    };
  }
  const endpoint = parseProbeEndpoint(process.env.EXIT_PROBE_URL ?? "http://ipwho.is/");
  if (endpoint === null) {
    return {
      verdict: "skipped",
      ip: held.ip,
      detail: "EXIT_PROBE_URL is not a usable http:// URL; https:// needs a TLS client",
    };
  }

  try {
    const result = await defaultProbe({
      node: `dupe-${held.buy}`,
      ip: held.ip,
      country: "any",
      endpoint,
      timeoutMs: 10_000,
      dial: exitTunnelDialer({
        relayHosts: [held.host, entryHost],
        exitPort: held.port,
        label: `${held.host}:${held.port}`,
      }),
    });
    const verdict = classifyLifetime(result, held.ip);
    if (verdict === "not-measured") {
      return {
        verdict: "skipped",
        ip: held.ip,
        seenIp: result.ip ?? null,
        detail: result.detail ?? "the probe endpoint was unusable",
      };
    }
    return {
      verdict,
      ip: held.ip,
      port: held.port,
      seenIp: result.ip ?? null,
      detail: result.detail ?? null,
    };
  } catch (error) {
    // The machinery failed, not the exit: skip rather than fail the run.
    return { verdict: "skipped", ip: held.ip, detail: `probe threw: ${describe(error)}` };
  }
}

async function main(): Promise<number> {
  const run: Run = {
    records: [],
    homeBucket: null,
    usedStart: null,
    usedEnd: null,
    limit: null,
    stop: "cap",
    held: null,
    afterUnreadable: false,
  };
  let fatal = false;

  for (let buy = 1; buy <= cap; buy += 1) {
    if (buy > 1 && gapMs > 0) await sleep(gapMs);

    let session: TuxlerSession | null = null;
    try {
      session = await startSession({ host: entryHost, port: relayPort, ...credentials });
    } catch (error) {
      run.stop = "session-failed";
      fatal = run.records.length === 0;
      break;
    }

    let before: BucketState;
    try {
      before = await readBucketFromSession(session);
    } catch (error) {
      run.stop = "bucket-unreadable";
      fatal = run.records.length === 0;
      if (run.records.length === 0) {
        console.error(
          `no Bucket read on buy ${buy}: ${error instanceof Error ? error.message : describe(error)}; no Change was spent`,
        );
      }
      stop(session);
      break;
    }

    run.homeBucket ??= before.clientIp;
    run.usedStart ??= before.changesUsed;
    run.limit = before.changesLimit;

    const remaining = remainingAllowance(before.changesUsed, before.changesLimit);
    const capStop = probeStopReason(before.changesUsed, before.changesLimit);
    if (capStop !== null) {
      // A known, spent Allowance is the measurement: reading it is enough. An
      // unmetered Bucket has no figure, so only `--buys` bounds that run.
      run.usedEnd = before.changesUsed;
      run.stop = capStop;
      stop(session);
      break;
    }

    let outcome: ChangeOutcome | null = null;
    let silent: string | null = null;
    try {
      outcome = await session.requestChange(
        { country, city: "any", nearby: false },
        changeTimeoutMs,
      );
    } catch (error) {
      silent = describe(error);
    }

    const kind = outcome?.kind ?? "silent";
    const observation: BuyObservation = {
      index: buy,
      kind,
      ip: outcome?.kind === "changed" ? outcome.ip : null,
      port: outcome?.kind === "changed" ? outcome.port : null,
      changesUsed: before.changesUsed,
      changesLimit: before.changesLimit,
    };

    const after = await readAfter();
    const usedAfter = "unreadable" in after ? null : after.changesUsed;
    observation.changesUsedAfter = usedAfter;
    run.afterUnreadable = "unreadable" in after;
    if (!run.afterUnreadable && !("unreadable" in after)) {
      run.usedEnd = after.changesUsed;
    }

    run.records.push(observation);
    const classified: ClassifiedBuy = classifyBuys(run.records).buys[buy - 1];
    const repeated = isRepeat(classified.verdict);

    // Hold the last delivered exit only when the liveness arm will use it; any
    // earlier one is closed so the run does not accumulate live sessions.
    if (outcome?.kind === "changed") {
      const next: Held = {
        session,
        host: session.snapshot().host,
        ip: outcome.ip,
        port: outcome.port,
        buy,
        repeated,
      };
      if (run.held !== null) stop(run.held.session);
      run.held = wantLiveness ? next : null;
      if (!wantLiveness) stop(session);
    } else {
      stop(session);
    }

    console.log(
      JSON.stringify({
        buy,
        freshSession: true,
        freshRoot: true,
        homeBucket: before.clientIp,
        relayHost: outcome?.kind === "changed" ? session.snapshot().host : undefined,
        ...(outcome === null ? { kind, silent } : describeOutcome(outcome)),
        ip: observation.ip,
        port: observation.port,
        verdict: classified.verdict,
        band: classified.band,
        sameIpSamePort: classified.verdict === "repeat-same-port",
        bucket: {
          usedBefore: before.changesUsed,
          usedAfter,
          limit: before.changesLimit,
          remainingBefore: remaining,
        },
      }),
    );

    if (silent !== null) {
      run.stop = "silence";
      break;
    }
    if (outcome === null) {
      run.stop = "no-outcome";
      break;
    }
    if (outcome.kind === "limit") {
      run.stop = "limit";
      break;
    }
    if (outcome.kind === "not-available") {
      run.stop = "not-available";
      break;
    }
    if (outcome.kind === "not-entitled") {
      run.stop = "not-entitled";
      break;
    }
    if (outcome.kind === "changed" && outcome.lastOfBucket) {
      run.stop = "limit";
      break;
    }
  }

  const summary = classifyBuys(run.records);
  if (run.stop === "cap" && run.afterUnreadable) run.stop = "bucket-unreadable-after";
  let liveness: LivenessResult | string = "not-requested";
  if (run.held !== null) {
    liveness = await runLiveness(run.held);
    stop(run.held.session);
    run.held = null;
  }

  console.log(
    JSON.stringify({
      summary: true,
      homeBucket: run.homeBucket,
      freshRootPerBuy: true,
      requestedBuys: cap,
      buys: run.records.length,
      distinct: summary.distinct,
      repeats: summary.repeats,
      refusals: summary.refusals,
      sameIpSamePort: summary.sameIpSamePort,
      sameIpNewPort: summary.sameIpNewPort,
      duplicateRate: summary.duplicateRate,
      bands: summary.bands,
      unbanded: summary.unbanded,
      outcomes: summary.outcomes,
      changesSpent: summary.changesSpent,
      changesMetered: summary.changesMetered,
      changesLimit: summary.changesLimit,
      bucket: { usedStart: run.usedStart, usedEnd: run.usedEnd, limit: run.limit },
      stop: run.stop,
      liveness,
    }),
  );

  return fatal ? 2 : 0;
}

process.exitCode = await main();
