/**
 * Summarise the live pool from the consumer feed, read-only.
 *
 *   node --import tsx scripts/snapshot-summary.mts
 *   node --import tsx scripts/snapshot-summary.mts --json
 *
 * `scripts/snapshot.mts` reads the owner snapshot over HTTP, which the
 * locally available token cannot do, so this sampler joins as a consumer
 * instead: it trades the consumer token for a consumer ticket and reads the
 * snapshot the Pool pushes in the feed hello. The default output is one
 * summary — capture time, counts, config and one row per slot. `--json`
 * prints the raw consumer snapshot unchanged, mirroring `snapshot.mts`.
 *
 * It reads `TUXPOOL_POOL_URL` and `TUXPOOL_CONSUMER_TOKEN` from the
 * environment, falling back to the repo-root `.env` when a value is absent;
 * `TUXPOOL_POOL_TOKEN` is accepted as the consumer token's fallback name
 * because `live-proof` already uses it for the feed credential. Tokens are
 * never printed. A connect or auth failure exits non-zero with the status
 * line so a shell loop can see it.
 *
 * The Lease client does not expose the hello snapshot it receives, so a
 * `socketFactory` tap records feed snapshots while the client handles the
 * ticket, hello and demand. Demand is `parallel: 0`: no Lease is requested,
 * bought or held — this script only ever reads.
 *
 * Gateway hosts are truncated in the summary: an IPv4 host shows its first
 * octet only (`203.x.x`) and a hostname its first label (`server1.*`). The
 * port rides along, as it does for any consumer holding a Lease. A slot's
 * `spawnDecision.reason` is shown when the consumer snapshot carries one.
 */
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { connectLeaseClient, type WebSocketLike } from "@tuxpool/lease-client";

import type { PoolSnapshot } from "../packages/protocol/src/index.ts";

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const TIMEOUT_MS = 20_000;

function loadEnvFile(): void {
  let contents: string;
  try {
    contents = readFileSync(join(ROOT, ".env"), "utf8");
  } catch {
    return;
  }
  for (const raw of contents.split(/\r?\n/)) {
    const line = raw.trim();
    if (line === "" || line.startsWith("#")) continue;
    const assignment = line.startsWith("export ") ? line.slice(7) : line;
    const equals = assignment.indexOf("=");
    if (equals <= 0) continue;
    const key = assignment.slice(0, equals).trim();
    let value = assignment.slice(equals + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    if (process.env[key] === undefined || process.env[key] === "") {
      process.env[key] = value;
    }
  }
}

function fail(label: string, detail: string): never {
  console.error(`FAIL ${label}: ${detail}`);
  process.exit(1);
}

function usage(): never {
  console.error("usage: node --import tsx scripts/snapshot-summary.mts [--json]");
  process.exit(2);
}

/** Render plain columns with two spaces between them and no box characters. */
function table(headers: string[], rows: string[][]): string {
  const widths = headers.map((header, index) =>
    Math.max(header.length, ...rows.map(row => (row[index] ?? "").length)),
  );
  const line = (cells: string[]): string =>
    cells.map((cell, index) => cell.padEnd(widths[index] ?? 0)).join("  ").trimEnd();
  return [
    line(headers),
    widths.map(width => "-".repeat(width)).join("  "),
    ...rows.map(line),
  ].join("\n");
}

function cell(value: string | null | undefined): string {
  return value === null || value === undefined || value === "" ? "-" : value;
}

/** A compact age: `45s`, `12m03s` or `2h05m`. */
function formatAge(ms: number): string {
  const totalSeconds = Math.max(0, Math.floor(ms / 1_000));
  const hours = Math.floor(totalSeconds / 3_600);
  const minutes = Math.floor((totalSeconds % 3_600) / 60);
  const seconds = totalSeconds % 60;
  if (hours > 0) return `${hours}h${String(minutes).padStart(2, "0")}m`;
  if (minutes > 0) return `${minutes}m${String(seconds).padStart(2, "0")}s`;
  return `${seconds}s`;
}

/** The last six characters of a long run id, so rows stay scannable. */
function shortRunId(runId: string | null): string {
  if (runId === null || runId === "") return "-";
  return runId.length > 10 ? `...${runId.slice(-6)}` : runId;
}

/** First octet of an IPv4 host, first label of a hostname: see the header. */
function hostPrefix(host: string): string {
  const labels = host.split(".");
  const first = labels[0] ?? "";
  const isIpv4 = labels.length === 4 && labels.every(label => /^\d+$/.test(label));
  return isIpv4 ? `${first}.x.x` : `${first}.*`;
}

function printSummary(snapshot: PoolSnapshot): void {
  const captured = new Date(snapshot.now).toISOString();
  const gateways = snapshot.slots.filter(slot => slot.gateway !== null).length;
  console.log(`captured-at: ${captured} (schema ${snapshot.schema})`);
  console.log(
    `counts: exits=${snapshot.counts.exits} leasable=${snapshot.counts.leasable} ` +
      `leased=${snapshot.counts.leased} connectedSlots=${snapshot.counts.connectedSlots} ` +
      `gateways=${gateways} slots=${snapshot.counts.slots}`,
  );
  const defaults = snapshot.config?.defaults;
  console.log(
    `config: branch=${defaults?.branch ?? "unset"} ` +
      `runnerMinutesCeilingMinutes=${defaults?.runnerMinutesCeilingMinutes ?? "unset"}`,
  );

  // The protocol type carries `spawnDecision`; a payload from an older Pool
  // may omit the key entirely, which is reported once rather than per slot.
  const spawnExposed = snapshot.slots.some(slot =>
    Object.prototype.hasOwnProperty.call(slot, "spawnDecision"),
  );

  console.log("\nSlots");
  if (snapshot.slots.length === 0) {
    console.log("(none)");
  } else {
    console.log(
      table(
        ["slot", "runtime", "age", "run", "gateway", "spawn"],
        snapshot.slots.map(slot => {
          const showingAge =
            (slot.runtime === "awaiting-supervisor" || slot.runtime === "building") &&
            Number.isFinite(slot.runtimeSince);
          return [
            slot.slot,
            slot.runtime,
            showingAge ? formatAge(snapshot.now - slot.runtimeSince) : "-",
            shortRunId(slot.runId),
            slot.gateway === null
              ? "-"
              : `${hostPrefix(slot.gateway.host)}:${slot.gateway.port}`,
            spawnExposed ? cell(slot.spawnDecision?.reason) : "-",
          ];
        }),
      ),
    );
  }
  if (!spawnExposed) console.log("spawnDecision: not-exposed");
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  let json = false;
  for (const arg of args) {
    if (arg === "--json") {
      json = true;
    } else if (arg === "--help" || arg === "-h") {
      console.log("usage: node --import tsx scripts/snapshot-summary.mts [--json]");
      return;
    } else {
      usage();
    }
  }

  loadEnvFile();

  const base = (process.env.TUXPOOL_POOL_URL ?? "").trim().replace(/\/$/, "");
  const token =
    (process.env.TUXPOOL_CONSUMER_TOKEN ?? "").trim() ||
    (process.env.TUXPOOL_POOL_TOKEN ?? "").trim();
  if (base === "") fail("configuration", "TUXPOOL_POOL_URL is not set");
  if (token === "") fail("configuration", "TUXPOOL_CONSUMER_TOKEN is not set");

  // The tap: record every feed snapshot on the real socket while the Lease
  // client drives it. Registration happens before the client's own listener,
  // and the captured value is set before `ready` resolves either way.
  let captured: unknown;
  const socketFactory = (url: string): WebSocketLike => {
    const real = new WebSocket(url);
    real.addEventListener("message", event => {
      const data = (event as { data?: unknown }).data;
      if (typeof data !== "string") return;
      try {
        const parsed = JSON.parse(data) as { type?: string; snapshot?: unknown };
        if (parsed?.type === "hello" || parsed?.type === "snapshot") {
          captured = parsed.snapshot;
        }
      } catch {
        // Not a feed message this sampler reads; the client ignores it too.
      }
    });
    return real as unknown as WebSocketLike;
  };

  try {
    const client = await Promise.race([
      connectLeaseClient({ url: base, token, parallel: 0, socketFactory }),
      new Promise<never>((_resolve, reject) => {
        setTimeout(() => reject(new Error("connect timed out")), TIMEOUT_MS);
      }),
    ]);
    client.close();
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    const status = /ticket request failed: (\d+)/.exec(message)?.[1];
    const detail =
      status !== undefined
        ? `HTTP ${status} ticket request failed`
        : message.split(token).join("[redacted]").slice(0, 300);
    return fail("consumer connect", detail);
  }

  if (captured === null || typeof captured !== "object" || Array.isArray(captured)) {
    return fail("snapshot body", "no snapshot received on the consumer feed");
  }
  const snapshot = captured as PoolSnapshot;
  if (!Array.isArray(snapshot.slots)) fail("snapshot body", "slots is not an array");
  if (typeof snapshot.schema !== "number") fail("snapshot body", "schema is missing");
  if (typeof snapshot.now !== "number") fail("snapshot body", "now is missing");
  if (snapshot.counts === null || typeof snapshot.counts !== "object") {
    fail("snapshot body", "counts is missing");
  }

  if (json) {
    console.log(JSON.stringify(snapshot, null, 2));
    return;
  }

  printSummary(snapshot);
}

await main();
