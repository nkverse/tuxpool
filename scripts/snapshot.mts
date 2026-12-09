/**
 * Read the live pool snapshot from a running pool.
 *
 *   node --import tsx scripts/snapshot.mts
 *   node --import tsx scripts/snapshot.mts --json
 *
 * It reads `TUXPOOL_POOL_URL` and `TUXPOOL_POOL_TOKEN` from the environment,
 * falling back to the repo-root `.env` when a value is absent. The default
 * output is a readable table of the slots and the active leases. `--json`
 * prints the raw snapshot body unchanged.
 *
 * The token is sent as a bearer header and never printed. An HTTP failure exits
 * non-zero with the status line so a shell loop can see it.
 */
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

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
  console.error("usage: node --import tsx scripts/snapshot.mts [--json]");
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

function printSnapshot(snapshot: PoolSnapshot): void {
  const captured = new Date(snapshot.now).toISOString();
  console.log(`Snapshot at ${captured}, schema ${snapshot.schema}`);
  console.log(
    `${snapshot.slots.length} slot(s), ${snapshot.slots.filter(slot => slot.connected).length} connected, ${snapshot.leases.length} lease(s)`,
  );

  console.log("\nSlots");
  if (snapshot.slots.length === 0) {
    console.log("(none)");
  } else {
    console.log(
      table(
        ["slot", "connected", "leasable", "gateway", "runId"],
        snapshot.slots.map(slot => [
          slot.slot,
          slot.connected ? "yes" : "no",
          String(slot.leasable),
          slot.gateway === null ? "-" : `${slot.gateway.host}:${slot.gateway.port}`,
          cell(slot.runId),
        ]),
      ),
    );
  }

  console.log("\nLeases");
  if (snapshot.leases.length === 0) {
    console.log("(none)");
  } else {
    console.log(
      table(
        ["id", "slot", "exitIp", "consumer", "username"],
        snapshot.leases.map(lease => [
          lease.id,
          lease.slot,
          lease.exitIp,
          cell(lease.consumer),
          cell(lease.username),
        ]),
      ),
    );
  }
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  let json = false;
  for (const arg of args) {
    if (arg === "--json") {
      json = true;
    } else if (arg === "--help" || arg === "-h") {
      console.log("usage: node --import tsx scripts/snapshot.mts [--json]");
      return;
    } else {
      usage();
    }
  }

  loadEnvFile();

  const base = (process.env.TUXPOOL_POOL_URL ?? "").replace(/\/$/, "");
  const token = process.env.TUXPOOL_POOL_TOKEN ?? "";
  if (base === "") fail("configuration", "TUXPOOL_POOL_URL is not set");
  if (token === "") fail("configuration", "TUXPOOL_POOL_TOKEN is not set");

  let response: Response;
  try {
    response = await fetch(`${base}/v1/snapshot`, {
      headers: { authorization: `Bearer ${token}` },
      redirect: "follow",
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return fail("snapshot request", `${base}/v1/snapshot could not be reached: ${message}`);
  }

  if (!response.ok) {
    const body = (await response.text()).trim();
    const detail = body === "" ? "" : `: ${body.slice(0, 300)}`;
    return fail(
      "snapshot request",
      `HTTP ${response.status} ${response.statusText}${detail}`,
    );
  }

  const text = await response.text();
  if (json) {
    console.log(text);
    return;
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return fail("snapshot body", "expected JSON, got a different content type or malformed body");
  }
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
    return fail("snapshot body", "expected a JSON object");
  }
  const snapshot = parsed as PoolSnapshot;
  if (!Array.isArray(snapshot.slots)) fail("snapshot body", "slots is not an array");
  if (!Array.isArray(snapshot.leases)) fail("snapshot body", "leases is not an array");
  if (typeof snapshot.schema !== "number") fail("snapshot body", "schema is missing");

  printSnapshot(snapshot);
}

await main();
