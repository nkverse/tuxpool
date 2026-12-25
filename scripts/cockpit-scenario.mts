/**
 * Cockpit browser scenario.
 *
 *   npm run e2e:browser
 *
 *   npm run e2e:browser -- --list-steps                # step names only
 *   npm run e2e:browser -- --only login,exits-picker   # named-step subset
 *   npm run e2e:browser -- --help                      # usage
 *   TUXPOOL_SCENARIO_ONLY=login,config npm run e2e:browser
 *
 * With no selection every step runs in the order below. login always
 * runs (it opens the browser and signs in); a selected step also runs
 * its prerequisites (drawer needs slot-commands, lease-errors needs
 * exits-release), in the listed order.
 *
 * Local (default) builds the cockpit, starts a throwaway `wrangler dev` on free
 * ports with a fresh persist directory, points dispatch at a local GitHub stub,
 * seeds one running slot and one exit, drives the real UI with `agent-browser`,
 * then tears everything down. Nothing is left running and the token never
 * appears in a log line.
 *
 * Production (operator-run after a deploy):
 *
 *   TUXPOOL_URL=https://pool.example TUXPOOL_POOL_TOKEN=... npm run e2e:browser
 *
 * Production starts no worker, seeds nothing and stubs nothing. It mutates the
 * chosen slot (stop, then start), so the operator picks a real slot to exercise.
 *
 * Read-only production verification (operator-run after a deploy, no mutation):
 *
 *   TUXPOOL_URL=https://pool.example TUXPOOL_POOL_TOKEN=... npm run e2e:browser -- --read-only
 *
 * Read-only mode requires production, starts no worker, seeds nothing and
 * issues no Pool commands. It signs in, checks the Slots per-source summary and
 * the Exits source tags with no source filter, and may open a slot inspector
 * without clicking any Slot control.
 *
 * Assertions are made only through what the browser can see: the login form,
 * the slot and exit tables, the per-slot command status, and the desired-state
 * cell. Any page error, console error, missing ack or missing row fails the run
 * with a non-zero exit.
 */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import { mkdirSync, readFileSync, rmSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import http from "node:http";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { inflateSync } from "node:zlib";

import { exitIdentity } from "../src/pool/protocol.ts";

/* --- step selection ---------------------------------------------------- */

// Named steps partition driveBrowser below in run order. login always runs
// (it opens the browser and signs in); selecting a step also runs its
// prerequisites, transitively, in this order.
const STEP_NAMES = [
  "login",
  "hash-nav",
  "slots-table",
  "exits-table",
  "exits-lease",
  "exits-picker",
  "exits-release",
  "exits-fit",
  "destinations",
  "slot-commands",
  "config",
  "drawer",
  "lease-errors",
] as const;
type StepName = (typeof STEP_NAMES)[number];
const STEP_PREREQUISITES: Partial<Record<StepName, readonly StepName[]>> = {
  drawer: ["slot-commands"],
  "lease-errors": ["exits-release"],
};

function stepSelectionError(message: string): never {
  console.error(message);
  console.error(`valid steps: ${STEP_NAMES.join(", ")}`);
  process.exit(1);
}

function requestedStepNames(argv: string[]): string[] {
  const onlyIndex = argv.indexOf("--only");
  const onlyEquals = argv.find(arg => arg.startsWith("--only="));
  let raw: string | undefined;
  if (onlyIndex >= 0) {
    raw = argv[onlyIndex + 1];
    if (raw === undefined || raw.startsWith("--") || raw.trim() === "") {
      stepSelectionError("--only needs a comma-separated step list");
    }
  } else if (onlyEquals !== undefined) {
    raw = onlyEquals.slice("--only=".length);
    if (raw.trim() === "") stepSelectionError("--only needs a comma-separated step list");
  } else {
    raw = process.env.TUXPOOL_SCENARIO_ONLY;
  }
  if (raw === undefined || raw.trim() === "") return [...STEP_NAMES];
  return raw
    .split(",")
    .map(name => name.trim())
    .filter(name => name !== "");
}

function printHelp(): void {
  console.log(`Cockpit browser scenario.

Usage:
  npm run e2e:browser
  npm run e2e:browser -- --list-steps
  npm run e2e:browser -- --only login,exits-picker
  TUXPOOL_URL=https://pool.example TUXPOOL_POOL_TOKEN=... npm run e2e:browser
  TUXPOOL_URL=https://pool.example TUXPOOL_POOL_TOKEN=... npm run e2e:browser -- --read-only

Modes:
  Local (default) builds the cockpit, starts a throwaway wrangler dev, seeds one
  slot and exits, drives the browser scenario, and tears everything down.
  Production mutates the chosen slot (stop, then start); pick a real slot.
  --read-only is production-only and issues no Pool commands or Slot mutations:
  it signs in and checks the Slots per-source summary and Exits source tags.

Options:
  --list-steps   Print the step names, one per line, and exit.
  --only <list>  Run a comma-separated subset of steps and their prerequisites.
  --read-only    Non-mutating production verification. Requires TUXPOOL_URL and
                 TUXPOOL_POOL_TOKEN; refuses local or unset configuration.
  --help, -h     Show this help.

Environment:
  TUXPOOL_URL             Production base URL; unset or empty selects local mode.
  TUXPOOL_POOL_TOKEN      Production operator bearer; required with TUXPOOL_URL.
  TUXPOOL_SCENARIO_SLOT   Slot the ordinary production run exercises (default slot-0).
  TUXPOOL_SCENARIO_ONLY   Step selection when --only is absent.
`);
}

if (process.argv.includes("--help") || process.argv.includes("-h")) {
  printHelp();
  process.exit(0);
}

if (process.argv.includes("--list-steps")) {
  console.log(STEP_NAMES.join("\n"));
  process.exit(0);
}

const READ_ONLY = process.argv.includes("--read-only");
const requestedSteps = requestedStepNames(process.argv.slice(2));
const unknownSteps = requestedSteps.filter(
  name => !(STEP_NAMES as readonly string[]).includes(name),
);
if (unknownSteps.length > 0) {
  stepSelectionError(`unknown cockpit scenario step(s): ${unknownSteps.join(", ")}`);
}

function resolveStepNames(requestedNames: readonly string[]): StepName[] {
  const wanted = new Set<string>(["login", ...requestedNames]);
  const addPrerequisites = (name: StepName): void => {
    for (const prerequisite of STEP_PREREQUISITES[name] ?? []) {
      if (!wanted.has(prerequisite)) {
        wanted.add(prerequisite);
        addPrerequisites(prerequisite);
      }
    }
  };
  for (const name of [...wanted] as StepName[]) addPrerequisites(name);
  return STEP_NAMES.filter(name => wanted.has(name));
}

const ACTIVE_STEPS: readonly StepName[] = resolveStepNames(requestedSteps);

/* --- configuration ------------------------------------------------------- */

const production = (process.env.TUXPOOL_URL ?? "") !== "";
const SLOT = process.env.TUXPOOL_SCENARIO_SLOT ?? "slot-0";
const SESSION = `cockpit-scenario-${process.pid}-${Date.now()}`;
const SCREENSHOT = production
  ? "/tmp/opencode/cockpit-run/t15-scenario-production.png"
  : "/tmp/opencode/cockpit-run/t15-scenario.png";
const NOTES_SCREENS = "/tmp/opencode/cockpit-ui-redo-notes/screens";
const DESKTOP_SCREENSHOT = path.join(NOTES_SCREENS, "05-inspector-desktop.png");
const NARROW_SCREENSHOT = path.join(NOTES_SCREENS, "05-inspector-narrow.png");
const SLOTS_DESKTOP_SCREENSHOT = path.join(
  NOTES_SCREENS,
  "slots-desktop.png",
);
const SLOTS_NARROW_SCREENSHOT = path.join(NOTES_SCREENS, "slots-narrow.png");
const EXITS_DESKTOP_SCREENSHOT = path.join(NOTES_SCREENS, "exits-desktop.png");
const EXITS_NARROW_SCREENSHOT = path.join(NOTES_SCREENS, "exits-390.png");
const ACCEPTANCE_DESKTOP_SCREENSHOT = path.join(NOTES_SCREENS, "10-desktop.png");
const ACCEPTANCE_DRAWER_SCREENSHOT = path.join(NOTES_SCREENS, "10-narrow-drawer.png");
const CONFIG_DESKTOP_SCREENSHOT = path.join(NOTES_SCREENS, "config-desktop.png");
const CONFIG_NARROW_SCREENSHOT = path.join(NOTES_SCREENS, "config-390.png");
const CONFIG_PROXY_SCREENSHOT = path.join(NOTES_SCREENS, "config-proxy-health.png");
const CONFIG_REMOVE_SCREENSHOT = path.join(NOTES_SCREENS, "config-remove-dialog.png");
const FIX_DESKTOP_SCREENSHOT = path.join(NOTES_SCREENS, "fix-desktop.png");
const CONFIG_HOLD_MINUTES = "61";
const DRAWER_LABEL = "Navigation";
const RUN_ID = "scenario-run";
const EXIT = {
  ip: "198.51.100.10",
  relayHost: "server1.ipsharkk.com",
  port: 31_001,
  // A root is a tunnel and, since schema 4, a lease of its own.
  depth: 0,
  country: "US",
  city: "Ashburn",
  bucket: "203.0.113.7",
  source: "tuxler",
  live: true,
  requestedCountry: "US",
  registryCountry: "US",
  probedCountry: "US",
  probeOk: true,
  lastProbeAt: Date.now(),
  probeExpiresAt: Date.now() + 2 * 60_000,
};
// A child is labelled as such and is not a standalone lease: it has no passing
// probe of its own, so the row reads held.
const CHILD_EXIT = {
  ip: "198.51.100.11",
  relayHost: "server1.ipsharkk.com",
  port: 31_002,
  depth: 1,
  via: [{ relayHost: "server1.ipsharkk.com", port: 31_001, ip: "198.51.100.10" }],
  country: "US",
  city: "Ashburn",
  bucket: "203.0.113.7",
  live: false,
  requestedCountry: "US",
  registryCountry: "US",
};
// A P2P residential Exit with a free-feed attribution. It is held rather than
// live so the existing Lease checks still have one live root Exit to allocate.
const P2P_EXIT = {
  ip: "198.51.100.12",
  port: 31_004,
  source: "p2p-residential",
  protocol: "socks5",
  host: "proxy.example.test",
  feed: "stormsia",
  country: "US",
  city: "Ashburn",
  bucket: "203.0.113.7",
  live: false,
  requestedCountry: "US",
  relayCountryIso: "US",
  registryCountry: "US",
  probedCountry: "US",
  probeOk: false,
};
const P2P_ADDRESS = exitIdentity({
  ...P2P_EXIT,
  source: "p2p-residential",
  protocol: "socks5",
  host: P2P_EXIT.host,
});
// A VPN Gate Exit is live and identified by its node hostname, independent of
// its local tunnel port; its firstSeen is later than the root so the seeded
// consumer Lease still lands on the root Exit.
const VPN_EXIT = {
  ip: "198.51.100.13",
  port: 41_001,
  source: "vpngate",
  protocol: "socks5",
  host: "public-vpn-1.opengw.net",
  country: "US",
  city: "Ashburn",
  bucket: "203.0.113.7",
  live: true,
  requestedCountry: "US",
  relayCountryIso: "US",
  registryCountry: "US",
  probedCountry: "US",
  probeOk: true,
};
const VPN_ADDRESS = exitIdentity({
  ...VPN_EXIT,
  source: "vpngate",
  protocol: "socks5",
  host: VPN_EXIT.host,
});
// A synthetic Exit whose address is long enough that its signed token cannot
// fit the SOCKS5 password field. The Pool counts the refusal instead of
// issuing it, and the cockpit must expose that count.
const LEASE_ERROR_EXIT = {
  ...EXIT,
  ip: `${EXIT.ip}${"1".repeat(220)}`,
  port: 31_003,
};
const ACK_RESULT = "stopped by scenario";
const ACK_DELAY_MS = 1_500;
const DISPATCH_DELAY_MS = 1_500;
const ACK_TIMEOUT_MS = production ? 45_000 : 15_000;
const DISPATCH_TIMEOUT_MS = 30_000;

let base = production ? (process.env.TUXPOOL_URL ?? "").replace(/\/+$/, "") : "";
let token = production ? (process.env.TUXPOOL_POOL_TOKEN ?? "") : crypto.randomUUID();
// The local worker needs the other two Worker secrets. Production holds them
// server-side, so the scenario never reads them there.
const leaseSecret = production ? "" : crypto.randomUUID();
const ticketSecret = production ? "" : crypto.randomUUID();
// The consumer is a third role with its own bearer. The local run mints one so
// a real consumer socket can hold a Lease while the browser watches it.
const consumerToken = production
  ? (process.env.TUXPOOL_CONSUMER_TOKEN ?? "")
  : crypto.randomUUID();

/* --- run state ----------------------------------------------------------- */

let browserOpened = false;
let wrangler: ChildProcess | null = null;
let wranglerExit: { code: number | null; signal: string | null } | null = null;
let wranglerLog = "";
let stubDispatches = 0;
let runner: WebSocket | null = null;
let autoRunner: WebSocket | null = null;
let consumer: WebSocket | null = null;
/** The Lease the consumer socket holds, so the browser step can release it. */
let consumerLease: { id: string; exit: string } | null = null;
/** The signed token the consumer received; it must never reach the cockpit. */
let consumerLeaseToken: { id: string; token: string } | null = null;
let persistDir: string | null = null;
let workerPorts: number[] = [];
const cleanups: { label: string; run: () => Promise<void> }[] = [];

/* --- small utilities ----------------------------------------------------- */

const delay = (ms: number): Promise<void> =>
  new Promise(resolve => setTimeout(resolve, ms));

function redact(value: string): string {
  return token === "" ? value : value.split(token).join("[redacted]");
}

function tail(value: string, max = 4_000): string {
  const text = redact(value).trim();
  return text.length <= max ? text : `…${text.slice(-max)}`;
}

function stamp(label: string, startedAt: number): void {
  console.log(`  ok  ${label} (${((Date.now() - startedAt) / 1000).toFixed(1)}s)`);
}

function run(command: string, args: string[]): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { stdio: "inherit" });
    child.on("error", reject);
    child.on("exit", (code, signal) => {
      if (code === 0) resolve();
      else reject(new Error(`${command} ${args[0] ?? ""} exited ${code ?? signal}`));
    });
  });
}

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      if (address === null || typeof address === "string") {
        server.close(() => reject(new Error("could not allocate a port")));
        return;
      }
      const port = address.port;
      server.close(error => (error ? reject(error) : resolve(port)));
    });
  });
}

async function portIsFree(port: number): Promise<boolean> {
  return new Promise(resolve => {
    const server = net.createServer();
    server.once("error", () => resolve(false));
    server.listen(port, "127.0.0.1", () => server.close(() => resolve(true)));
  });
}

function waitForExit(child: ChildProcess, ms: number): Promise<boolean> {
  return new Promise(resolve => {
    if (child.exitCode !== null || child.signalCode !== null) {
      resolve(true);
      return;
    }
    const onExit = (): void => {
      clearTimeout(timer);
      resolve(true);
    };
    const timer = setTimeout(() => {
      child.removeListener("exit", onExit);
      resolve(false);
    }, ms);
    child.once("exit", onExit);
  });
}

/* --- agent-browser ------------------------------------------------------- */

function ab(args: string[], stdin?: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = spawn("agent-browser", ["--session", SESSION, ...args], {
      stdio: ["pipe", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      reject(new Error(`agent-browser ${args[0] ?? ""} timed out`));
    }, 60_000);

    child.stdout?.on("data", chunk => (stdout += String(chunk)));
    child.stderr?.on("data", chunk => (stderr += String(chunk)));
    child.on("error", error => {
      clearTimeout(timer);
      reject(error);
    });
    child.on("close", code => {
      clearTimeout(timer);
      if (code === 0) {
        resolve(stdout);
        return;
      }
      const detail = tail(stderr || stdout, 1_200).replace(/\s+/g, " ");
      reject(
        new Error(
          `agent-browser ${args[0] ?? ""} failed (exit ${code}): ${detail}`,
        ),
      );
    });
    child.stdin?.end(stdin ?? "");
  });
}

async function browserText(selector: string): Promise<string> {
  return (await ab(["get", "text", selector])).trim();
}

/** Whether the rendered document carries a value anywhere, visible or not. */
async function pageContains(value: string): Promise<boolean> {
  const script = `document.documentElement.outerHTML.includes(${JSON.stringify(value)})`;
  return JSON.parse(await ab(["eval", "--stdin"], script)) as boolean;
}

async function browserWait(
  selector: string,
  label: string,
  timeoutMs = 25_000,
): Promise<void> {
  try {
    await ab(["wait", selector, "--timeout", String(timeoutMs)]);
  } catch (error) {
    throw new Error(`${label}: ${(error as Error).message}`);
  }
}

async function browserWaitFn(
  expression: string,
  timeoutMs: number,
  label: string,
): Promise<void> {
  try {
    await ab(["wait", "--fn", expression, "--timeout", String(timeoutMs)]);
  } catch (error) {
    throw new Error(`${label}: ${(error as Error).message}`);
  }
}

/** Set one controlled input through the native setter, as a real edit does. */
async function fillInput(selector: string, value: string): Promise<void> {
  const script = `
    (() => {
      const input = document.querySelector(${JSON.stringify(selector)});
      if (!(input instanceof HTMLInputElement)) {
        throw new Error(${JSON.stringify(`input not found: ${selector}`)});
      }
      const setter = Object.getOwnPropertyDescriptor(
        HTMLInputElement.prototype,
        "value",
      ).set;
      setter.call(input, ${JSON.stringify(value)});
      input.dispatchEvent(new Event("input", { bubbles: true }));
      input.dispatchEvent(new Event("change", { bubbles: true }));
      return input.value;
    })()
  `;
  await ab(["eval", "--stdin"], script);
}

/**
 * A screenshot an operator can review is not a flat rectangle. Decode the
 * PNG's scanlines (they are filtered, so the IDAT bytes are not the pixels),
 * then require more than a sliver of pixels to differ from the frame's own
 * top-left colour.
 */
function assertScreenshotHasPixels(file: string): void {
  const png = readFileSync(file);
  assert.ok(
    png.length > 10_000,
    `${file} is too small to be a cockpit screenshot (${png.length} bytes)`,
  );

  const idat: Buffer[] = [];
  let width = 0;
  let height = 0;
  let depth = 0;
  let colourType = 0;
  let offset = 8;
  while (offset + 8 <= png.length) {
    const length = png.readUInt32BE(offset);
    const type = png.toString("ascii", offset + 4, offset + 8);
    const data = png.subarray(offset + 8, offset + 8 + length);
    if (type === "IHDR") {
      width = data.readUInt32BE(0);
      height = data.readUInt32BE(4);
      depth = data[8];
      colourType = data[9];
    } else if (type === "IDAT") {
      idat.push(data);
    } else if (type === "IEND") {
      break;
    }
    offset += 12 + length;
  }

  const channels = colourType === 6 ? 4 : colourType === 2 ? 3 : 0;
  assert.ok(channels > 0, `${file} has unsupported PNG colour type ${colourType}`);
  assert.equal(depth, 8, `${file} is not an 8-bit PNG`);

  const raw = inflateSync(Buffer.concat(idat));
  const stride = width * channels + 1;
  assert.equal(
    raw.length,
    height * stride,
    `${file} pixel data is truncated`,
  );

  // Undo the per-scanline filter (PNG spec 9.2) so the bytes are pixels again.
  const pixels = Buffer.alloc(height * width * channels);
  let previous = Buffer.alloc(width * channels);
  for (let row = 0; row < height; row += 1) {
    const filter = raw[row * stride];
    const line = raw.subarray(row * stride + 1, row * stride + stride);
    const current = Buffer.alloc(width * channels);
    for (let index = 0; index < current.length; index += 1) {
      const left = index >= channels ? current[index - channels] : 0;
      const above = previous[index] ?? 0;
      const aboveLeft = index >= channels ? previous[index - channels] : 0;
      let value = line[index] ?? 0;
      if (filter === 1) value += left;
      else if (filter === 2) value += above;
      else if (filter === 3) value += (left + above) >> 1;
      else if (filter === 4) {
        const estimate = left + above - aboveLeft;
        const toLeft = Math.abs(estimate - left);
        const toAbove = Math.abs(estimate - above);
        const toAboveLeft = Math.abs(estimate - aboveLeft);
        value +=
          toLeft <= toAbove && toLeft <= toAboveLeft
            ? left
            : toAbove <= toAboveLeft
              ? above
              : aboveLeft;
      }
      current[index] = value & 0xff;
    }
    current.copy(pixels, row * current.length);
    previous = current;
  }

  const [backR, backG, backB] = [pixels[0], pixels[1], pixels[2]];
  let painted = 0;
  for (let pixel = 0; pixel < width * height; pixel += 1) {
    const at = pixel * channels;
    if (
      pixels[at] !== backR ||
      pixels[at + 1] !== backG ||
      pixels[at + 2] !== backB
    ) {
      painted += 1;
    }
  }
  assert.ok(
    painted > width * height * 0.01,
    `${file} looks blank (${painted} painted pixels)`,
  );
}

/* --- HTTP helpers -------------------------------------------------------- */

async function api<T>(
  route: string,
  body?: unknown,
  method = body === undefined ? "GET" : "POST",
): Promise<T> {
  const response = await fetch(`${base}${route}`, {
    method,
    headers: {
      authorization: `Bearer ${token}`,
      ...(body === undefined ? {} : { "content-type": "application/json" }),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const text = await response.text();
  assert.equal(
    response.status,
    200,
    `${route} returned ${response.status}: ${tail(text, 300)}`,
  );
  return (text === "" ? null : JSON.parse(text)) as T;
}

/* --- local worker, stub and seed ----------------------------------------- */

async function startStub(): Promise<string> {
  const port = await freePort();
  const server = http.createServer(async (request, response) => {
    const dispatch =
      request.method === "POST" &&
      /^\/repos\/[^/]+\/[^/]+\/actions\/workflows\/[^/]+\/dispatches$/.test(
        request.url ?? "",
      );
    if (dispatch) {
      stubDispatches += 1;
      // A real GitHub dispatch is not instantaneous. Hold the response so the
      // cockpit's submitting state is observable before the pool accepts.
      await delay(DISPATCH_DELAY_MS);
    }
    response.writeHead(dispatch ? 204 : 404).end();
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, "127.0.0.1", () => resolve());
  });
  cleanups.push({
    label: "github stub",
    run: () =>
      new Promise<void>(resolve => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  });

  return `http://127.0.0.1:${port}`;
}

async function startWrangler(stubBase: string): Promise<void> {
  const port = await freePort();
  const inspectorPort = await freePort();
  const executable = path.resolve("node_modules/.bin/wrangler");

  base = `http://127.0.0.1:${port}`;
  workerPorts = [port, inspectorPort];

  const child = spawn(
    executable,
    [
      "dev",
      "--ip",
      "127.0.0.1",
      "--port",
      String(port),
      "--local",
      "--persist-to",
      persistDir ?? "",
      "--inspector-port",
      String(inspectorPort),
      "--var",
      `POOL_TOKEN:${token}`,
      "--var",
      `LEASE_SECRET:${leaseSecret}`,
      "--var",
      `TICKET_SECRET:${ticketSecret}`,
      "--var",
      `CONSUMER_TOKEN:${consumerToken}`,
      "--var",
      "GITHUB_REPO:nkverse/tuxpool",
      "--var",
      "TUXPOOL_SLOT_LAUNCHER:github",
      "--var",
      "GITHUB_DISPATCH_TOKEN:scenario-dispatch-token",
      "--var",
      `GITHUB_API_BASE:${stubBase}`,
      "--show-interactive-dev-session=false",
      "--log-level",
      "error",
    ],
    { stdio: ["ignore", "pipe", "pipe"], env: process.env },
  );
  wrangler = child;
  wranglerLog = "";
  child.stdout?.on("data", chunk => (wranglerLog += String(chunk)));
  child.stderr?.on("data", chunk => (wranglerLog += String(chunk)));
  child.on("exit", (code, signal) => (wranglerExit = { code, signal }));
  child.on("error", error => (wranglerLog += `\n${error.message}`));

  cleanups.push({ label: "wrangler dev", run: stopWrangler });

  const deadline = Date.now() + 90_000;
  while (Date.now() < deadline) {
    if (wranglerExit !== null) {
      throw new Error(
        `wrangler dev exited (${wranglerExit.code ?? wranglerExit.signal})\n${tail(wranglerLog)}`,
      );
    }
    try {
      const response = await fetch(`${base}/health`, {
        signal: AbortSignal.timeout(1_500),
      });
      const health = (await response.json()) as { ok?: unknown };
      if (response.ok && health.ok === true) return;
    } catch {
      // Not up yet.
    }
    await delay(250);
  }
  throw new Error(`wrangler dev did not become healthy at ${base}\n${tail(wranglerLog)}`);
}

async function stopWrangler(): Promise<void> {
  if (wrangler === null || wrangler.exitCode !== null) return;
  wrangler.kill("SIGINT");
  if (await waitForExit(wrangler, 20_000)) return;
  wrangler.kill("SIGTERM");
  if (await waitForExit(wrangler, 5_000)) return;
  wrangler.kill("SIGKILL");
  await waitForExit(wrangler, 5_000);
}

interface SeedSnapshot {
  slots: {
    slot: string;
    auto?: boolean;
    runtime: string;
    connected: boolean;
    desired: string;
    tunnelHealth?: { onlineUsNodes: number; egressNode: string | null };
  }[];
  exits: { ip: string; port: number; source?: string; feed?: string | null }[];
}

interface SeedLeaseSnapshot {
  counts: { leased: number };
  leases: { id: string; exit: string; consumer: string }[];
}

async function seedPool(): Promise<void> {
  // The local scenario needs a second, config-only slot: the default inventory
  // is one slot, and the inspector checks use the waiting slot-1.
  await api(
    "/v1/config",
    {
      slots: Array.from(new Set([SLOT, "slot-1"])),
      defaults: { country: "US", roots: 10, branch: 10, holdMinutes: 30, maxCycles: 500 },
    },
    "PUT",
  );

  const ticket = await api<{ ticket: string }>("/v1/ticket", {
    role: "runner",
    slot: SLOT,
    runId: RUN_ID,
  });

  const socket = new WebSocket(
    `${base.replace(/^http/, "ws")}/v1/socket?ticket=${encodeURIComponent(ticket.ticket)}`,
  );
  runner = socket;
  await new Promise<void>((resolve, reject) => {
    socket.addEventListener("open", () => resolve(), { once: true });
    socket.addEventListener("error", () => reject(new Error("runner socket failed")), {
      once: true,
    });
  });
  socket.addEventListener("message", event => {
    let message: { type?: string; command?: { id?: string; slot?: string } };
    try {
      message = JSON.parse(String(event.data)) as typeof message;
    } catch {
      return;
    }
    if (message.type !== "command") return;
    if (message.command?.slot !== SLOT || typeof message.command.id !== "string") return;
    const id = message.command.id;
    // Hold the ack briefly so the UI's `delivered` state is observable, as it
    // would be with a real runner round-trip.
    setTimeout(() => {
      if (socket.readyState !== WebSocket.OPEN) return;
      socket.send(
        JSON.stringify({ type: "ack", id, ok: true, result: ACK_RESULT }),
      );
    }, ACK_DELAY_MS);
  });

  const seededAt = Date.now();
  socket.send(
    JSON.stringify({
      type: "report",
      report: {
        slot: SLOT,
        bucket: EXIT.bucket,
        country: EXIT.country,
        phase: "holding",
        leasable: 2,
        uniqueIps: 2,
        changesSpent: 1,
        allowance: 50,
        runId: RUN_ID,
        // The allocator issues a Lease only for a Slot that published a Gateway.
        gateway: { host: "127.0.0.1", port: await freePort() },
        tunnelHealth: {
          egressNode: "vpngate:egress-vpngate-1.opengw.net",
          activeUsExitTunnels: 1,
          lastRefreshAt: seededAt,
          onlineUsNodes: 7,
          cap: 32,
          usExitCapacity: 31,
          status: {
            active: 2,
            usExits: 1,
            stopped: false,
            egress: {
              identity: "vpngate:egress-vpngate-1.opengw.net",
              state: "ready",
              detail: null,
            },
            cleanup: { state: "done", at: seededAt, detail: "stopped 1 tunnel(s)" },
          },
          skip: null,
          lastFailure: {
            identity: "vpngate:dead-vpngate-1.opengw.net",
            reason: "openvpn-exited",
            detail: "openvpn exit 1",
            at: seededAt - 1_000,
          },
        },
      },
    }),
  );

  // The fixture's probe stamps are taken at import, before the cockpit build;
  // stamp fresh evidence at register time so the exit starts live and verified.
  await api("/v1/register", {
    record: {
      ...EXIT,
      slot: SLOT,
      firstSeen: seededAt,
      lastSeen: seededAt,
      lastProbeAt: seededAt,
      probeExpiresAt: seededAt + 2 * 60_000,
    },
  });
  await api("/v1/register", {
    record: {
      ...CHILD_EXIT,
      slot: SLOT,
      firstSeen: seededAt + 1,
      lastSeen: seededAt + 1,
    },
  });
  await api("/v1/register", {
    record: {
      ...P2P_EXIT,
      slot: SLOT,
      firstSeen: seededAt + 2,
      lastSeen: seededAt + 2,
    },
  });
  await api("/v1/register", {
    record: {
      ...VPN_EXIT,
      slot: SLOT,
      firstSeen: seededAt + 3,
      lastSeen: seededAt + 3,
      lastProbeAt: seededAt + 3,
      probeExpiresAt: seededAt + 3 + 2 * 60_000,
    },
  });

  // Seed one live ephemeral auto slot through the runner socket path: it is
  // absent from config.slots and carries the auto marker the cockpit shows.
  const autoTicket = await api<{ ticket: string }>("/v1/ticket", {
    role: "runner",
    slot: "auto-0",
    runId: "scenario-auto-run",
  });
  const autoSocket = new WebSocket(
    `${base.replace(/^http/, "ws")}/v1/socket?ticket=${encodeURIComponent(autoTicket.ticket)}`,
  );
  autoRunner = autoSocket;
  await new Promise<void>((resolve, reject) => {
    autoSocket.addEventListener("open", () => resolve(), { once: true });
    autoSocket.addEventListener("error", () => reject(new Error("auto runner socket failed")), {
      once: true,
    });
  });
  autoSocket.send(
    JSON.stringify({
      type: "report",
      report: {
        slot: "auto-0",
        bucket: EXIT.bucket,
        country: EXIT.country,
        phase: "holding",
        leasable: 0,
        uniqueIps: 0,
        changesSpent: 0,
        allowance: 50,
        runId: "scenario-auto-run",
        gateway: { host: "127.0.0.1", port: await freePort() },
      },
    }),
  );

  // The socket report and the HTTP register reach the same Durable Object; wait
  // until the snapshot the browser will read already has the seeded rows.
  const deadline = Date.now() + 15_000;
  while (Date.now() < deadline) {
    const snapshot = await api<SeedSnapshot>("/v1/snapshot");
    const slot = snapshot.slots.find(entry => entry.slot === SLOT);
    const autoSlot = snapshot.slots.find(entry => entry.slot === "auto-0");
    const exit = snapshot.exits.find(
      entry => entry.ip === EXIT.ip && entry.port === EXIT.port,
    );
    const child = snapshot.exits.find(
      entry => entry.ip === CHILD_EXIT.ip && entry.port === CHILD_EXIT.port,
    );
    const p2p = snapshot.exits.find(
      entry =>
        entry.ip === P2P_EXIT.ip &&
        entry.port === P2P_EXIT.port &&
        entry.source === "p2p-residential" &&
        entry.feed === P2P_EXIT.feed,
    );
    const vpn = snapshot.exits.find(
      entry =>
        entry.ip === VPN_EXIT.ip &&
        entry.port === VPN_EXIT.port &&
        entry.source === "vpngate",
    );
    if (
      slot?.connected === true &&
      slot.runtime === "holding" &&
      slot.tunnelHealth?.onlineUsNodes === 7 &&
      autoSlot?.auto === true &&
      autoSlot.connected === true &&
      autoSlot.runtime === "holding" &&
      exit !== undefined &&
      child !== undefined &&
      p2p !== undefined &&
      vpn !== undefined
    ) {
      return;
    }
    await delay(200);
  }
  throw new Error(
    `seeded slot ${SLOT} and exits ${EXIT.ip}:${EXIT.port}, ${CHILD_EXIT.ip}:${CHILD_EXIT.port}, ${P2P_ADDRESS}, ${VPN_ADDRESS} did not appear`,
  );
}

/**
 * A consumer, not the operator, opens its own feed and asks for one Lease.
 * The only live Exit is the seeded root, so the allocator must hand it over;
 * the browser step then sees a real Lease in the snapshot and releases it.
 */
async function seedLease(): Promise<void> {
  const response = await fetch(`${base}/v1/ticket`, {
    method: "POST",
    headers: {
      authorization: `Bearer ${consumerToken}`,
      "content-type": "application/json",
    },
    body: JSON.stringify({ role: "consumer" }),
  });
  const text = await response.text();
  assert.equal(
    response.status,
    200,
    `consumer ticket returned ${response.status}: ${tail(text, 300)}`,
  );
  const { ticket } = JSON.parse(text) as { ticket: string };

  const socket = new WebSocket(
    `${base.replace(/^http/, "ws")}/v1/socket?ticket=${encodeURIComponent(ticket)}`,
  );
  consumer = socket;
  await new Promise<void>((resolve, reject) => {
    socket.addEventListener("open", () => resolve(), { once: true });
    socket.addEventListener("error", () => reject(new Error("consumer socket failed")), {
      once: true,
    });
  });
  // The consumer is the only role that sees the signed token. Keep it for the
  // browser step, which proves it never reaches the cockpit.
  socket.addEventListener("message", event => {
    let message: { type?: string; lease?: { id?: string; password?: string } };
    try {
      message = JSON.parse(String(event.data)) as typeof message;
    } catch {
      return;
    }
    if (message.type !== "lease") return;
    const id = message.lease?.id;
    const password = message.lease?.password;
    if (typeof id !== "string" || typeof password !== "string") return;
    consumerLeaseToken = { id, token: password };
  });

  socket.send(JSON.stringify({ type: "demand", parallel: 1 }));

  const deadline = Date.now() + 15_000;
  while (Date.now() < deadline) {
    const snapshot = await api<SeedLeaseSnapshot>("/v1/snapshot");
    const lease = snapshot.leases[0];
    if (lease !== undefined && snapshot.counts.leased === 1) {
      assert.equal(
        lease.consumer,
        "consumer-1",
        `the first consumer was labelled ${JSON.stringify(lease.consumer)}`,
      );
      assert.equal(
        lease.exit,
        `${EXIT.ip}:${EXIT.port}`,
        "the only live Exit is the one the consumer holds",
      );
      consumerLease = { id: lease.id, exit: lease.exit };
      const tokenDeadline = Date.now() + 5_000;
      while (
        (consumerLeaseToken === null ||
          consumerLeaseToken.id !== lease.id) &&
        Date.now() < tokenDeadline
      ) {
        await delay(100);
      }
      assert.equal(
        consumerLeaseToken?.id,
        lease.id,
        "the consumer never received the token for the snapshot's Lease",
      );
      return;
    }
    await delay(200);
  }
  throw new Error(
    `consumer demand did not lease ${EXIT.ip}:${EXIT.port}; snapshot counts.leased stayed at 0`,
  );
}

/**
 * Open a fresh runner socket for the scenario slot and report it holding. The
 * stop/start steps close the original runner, so the Lease checks at the end
 * need the slot connected again before it can supply a Lease.
 */
async function reconnectRunner(): Promise<void> {
  const ticket = await api<{ ticket: string }>("/v1/ticket", {
    role: "runner",
    slot: SLOT,
    runId: RUN_ID,
  });
  const socket = new WebSocket(
    `${base.replace(/^http/, "ws")}/v1/socket?ticket=${encodeURIComponent(ticket.ticket)}`,
  );
  runner = socket;
  await new Promise<void>((resolve, reject) => {
    socket.addEventListener("open", () => resolve(), { once: true });
    socket.addEventListener("error", () => reject(new Error("runner reconnect failed")), {
      once: true,
    });
  });
  socket.send(
    JSON.stringify({
      type: "report",
      report: {
        slot: SLOT,
        bucket: EXIT.bucket,
        country: EXIT.country,
        phase: "holding",
        leasable: 2,
        uniqueIps: 2,
        changesSpent: 1,
        allowance: 50,
        runId: RUN_ID,
        gateway: { host: "127.0.0.1", port: await freePort() },
      },
    }),
  );
  const deadline = Date.now() + 15_000;
  while (Date.now() < deadline) {
    const snapshot = await api<SeedSnapshot>("/v1/snapshot");
    const slot = snapshot.slots.find(entry => entry.slot === SLOT);
    if (slot?.connected === true && slot.runtime === "holding") return;
    await delay(200);
  }
  throw new Error(`runner ${SLOT} did not reconnect`);
}

/**
 * Register an Exit whose address overflows the Lease token, under the connected
 * slot, and wait until the snapshot holds it.
 */
async function seedLeaseErrorExit(): Promise<void> {
  const now = Date.now();
  await api("/v1/register", {
    record: {
      ...LEASE_ERROR_EXIT,
      slot: SLOT,
      firstSeen: now,
      lastSeen: now,
      lastProbeAt: now,
      probeExpiresAt: now + 2 * 60_000,
    },
  });
  const deadline = Date.now() + 15_000;
  while (Date.now() < deadline) {
    const snapshot = await api<SeedSnapshot>("/v1/snapshot");
    const exit = snapshot.exits.find(
      entry =>
        entry.ip === LEASE_ERROR_EXIT.ip && entry.port === LEASE_ERROR_EXIT.port,
    );
    if (exit !== undefined) return;
    await delay(200);
  }
  throw new Error(
    `the overlong exit ${LEASE_ERROR_EXIT.ip}:${LEASE_ERROR_EXIT.port} did not appear`,
  );
}

/* --- browser steps ------------------------------------------------------- */

async function typeToken(value: string): Promise<void> {
  // The eval script is passed on stdin, so the token never appears in argv or
  // in this process's output.
  const script = `
    (() => {
      const input = document.querySelector('input[type="password"]');
      if (!input) throw new Error("login token input not found");
      const setter = Object.getOwnPropertyDescriptor(
        HTMLInputElement.prototype,
        "value",
      ).set;
      setter.call(input, ${JSON.stringify(value)});
      input.dispatchEvent(new Event("input", { bubbles: true }));
      input.dispatchEvent(new Event("change", { bubbles: true }));
      return true;
    })()
  `;
  await ab(["eval", "--stdin"], script);
}

async function assertConsoleClean(): Promise<void> {
  const consoleLog = JSON.parse(await ab(["console", "--json"])) as {
    data?: { messages?: { type?: string; text?: string }[] };
  };
  const pageErrors = JSON.parse(await ab(["errors", "--json"])) as {
    data?: { errors?: { text?: string }[] };
  };

  const errors = (pageErrors.data?.errors ?? []).map(error => error.text ?? "unknown");
  assert.equal(
    errors.length,
    0,
    `page error(s): ${errors.join(" | ")}`,
  );

  const consoleErrors = (consoleLog.data?.messages ?? [])
    .filter(message => message.type === "error")
    .map(message => message.text ?? "unknown");
  assert.equal(
    consoleErrors.length,
    0,
    `console error(s): ${consoleErrors.join(" | ")}`,
  );
}

interface SourceTagText {
  testId: string;
  text: string;
}

async function sourceTagTexts(prefix: string): Promise<SourceTagText[]> {
  const selector = `[data-testid^="${prefix}"]`;
  const script = `JSON.stringify(Array.from(document.querySelectorAll(${JSON.stringify(selector)}), node => ({ testId: node.getAttribute("data-testid") ?? "", text: (node.innerText ?? node.textContent ?? "").replace(/\\s+/g, " ").trim() })))`;
  const raw = await ab(["eval", script]);
  return JSON.parse(JSON.parse(raw) as string) as SourceTagText[];
}

function assertValidSourceTag(tag: SourceTagText, context: string): void {
  const text = tag.text.trim();
  assert.ok(
    text.startsWith("tuxler") ||
      text.startsWith("p2p-residential") ||
      text.startsWith("vpngate"),
    `${context} ${tag.testId} is not a known source tag: ${JSON.stringify(text)}`,
  );
  if (text.startsWith("p2p-residential")) {
    const feed = text.slice("p2p-residential".length).trim();
    assert.ok(
      feed !== "",
      `${context} ${tag.testId} is a P2P source tag without feed attribution: ${JSON.stringify(text)}`,
    );
  }
  if (text.startsWith("vpngate")) {
    assert.equal(
      text,
      "vpngate",
      `${context} ${tag.testId} is not a plain vpngate source tag: ${JSON.stringify(text)}`,
    );
  }
}

async function assertSourceSummaryRows(): Promise<void> {
  await browserWait(
    '[data-testid="pool-summary"]',
    "the Pool summary did not render",
    20_000,
  );
  for (const [source, label] of [
    ["tuxler", "Tuxler"],
    ["p2p-residential", "P2P residential"],
    ["vpngate", "VPN Gate"],
  ] as const) {
    await browserWait(
      `[data-testid="totals-source-${source}"]`,
      `the Pool summary did not render the ${source} row`,
      20_000,
    );
    const sourceRow = (
      await browserText(`[data-testid="totals-source-${source}"]`)
    ).replace(/\s+/g, " ");
    assert.ok(
      sourceRow.includes(label),
      `the ${source} summary row does not show its label ${JSON.stringify(label)}: ${sourceRow}`,
    );
    assert.ok(
      /\blive \d+\b/.test(sourceRow),
      `the ${source} summary row does not show a live count: ${sourceRow}`,
    );
    assert.ok(
      sourceRow.includes("avg lifetime"),
      `the ${source} summary row does not show an average lifetime: ${sourceRow}`,
    );
    assert.ok(
      /\bno samples\b|\b\d+ samples\b/.test(sourceRow),
      `the ${source} summary row does not show lifetime samples: ${sourceRow}`,
    );
  }
}

async function assertExitSourceTags(): Promise<void> {
  const tags = await sourceTagTexts("exit-source-");
  assert.ok(tags.length > 0, "the Exits table rendered no source tags");
  for (const tag of tags) assertValidSourceTag(tag, "the Exits table");
}

async function assertNoSourceFilter(): Promise<void> {
  const sourceFilterCount = JSON.parse(
    JSON.parse(
      await ab([
        "eval",
        `JSON.stringify(document.querySelectorAll('[data-testid*="source-filter"], [data-testid*="sourceFilter"]').length)`,
      ]),
    ) as string,
  ) as number;
  assert.equal(sourceFilterCount, 0, "a source filter control appeared on Exits");
}

async function assertProductionExitRowsAndSourceTags(): Promise<void> {
  // Production inventory is whatever the pool holds; require at least one row
  // and a valid read-only source tag on every rendered row.
  await browserWait(
    '[data-testid^="exit-row-"]',
    "exit table rendered no rows",
    20_000,
  );
  const count = Number((await ab(["get", "count", '[data-testid^="exit-row-"]'])).trim());
  assert.ok(count > 0, "the exit table rendered no rows");
  await assertExitSourceTags();
  await assertNoSourceFilter();
}

async function assertHeldExitSourceTags(): Promise<void> {
  const heldCount = (await ab(["get", "count", '[data-testid="slot-exits"]'])).trim();
  if (heldCount === "0") return;
  const tags = await sourceTagTexts("slot-exit-source-");
  assert.ok(tags.length > 0, "the slot inspector listed held exits with no source tags");
  for (const tag of tags) assertValidSourceTag(tag, "the slot inspector");
}

interface BrowserOutcome {
  delivered: string;
  acked: string;
  dispatched: string;
  desired: string;
}

async function driveBrowser(): Promise<BrowserOutcome> {
  mkdirSync(path.dirname(SCREENSHOT), { recursive: true });
  mkdirSync(NOTES_SCREENS, { recursive: true });
  // Remove retired Commands screenshots so the refreshed set cannot carry a
  // stale Commands Destination or Recent commands capture.
  for (const retired of ["commands-desktop.png", "commands-390.png", "fix-inspector-timeline.png"]) {
    rmSync(path.join(NOTES_SCREENS, retired), { force: true });
  }

  // State shared across steps: the outcome lines main() reports, the stamp
  // anchors whose stamps land in a later step, and the lease cells the
  // exits steps share. Hoisting them changes no assertion or order.
  let delivered = "";
  let acked = "";
  let dispatched = "";
  let desiredRunning = "";
  let loginStart = Date.now();
  let tablesStart = 0;
  let leaseStart = 0;
  const statusSelector = `[data-testid="command-status-${SLOT}"]`;
  const rootAddress = `${EXIT.ip}:${EXIT.port}`;
  const childAddress = `${CHILD_EXIT.ip}:${CHILD_EXIT.port}`;
  const p2pAddress = P2P_ADDRESS;
  const vpnAddress = VPN_ADDRESS;
  const rootLeaseCell = `[data-testid="exit-lease-${rootAddress}"]`;
  const childLeaseCell = `[data-testid="exit-lease-${childAddress}"]`;
  const rootRowId = `exit-row-${rootAddress}`;
  const childRowId = `exit-row-${childAddress}`;
  const p2pRowId = `exit-row-${p2pAddress}`;
  const vpnRowId = `exit-row-${vpnAddress}`;
  const heldLease = consumerLease;
  const heldToken = consumerLeaseToken;

    const rowOrder = async (): Promise<string[]> =>
      JSON.parse(
        JSON.parse(
          await ab([
            "eval",
            `JSON.stringify(Array.from(document.querySelectorAll('[data-testid^="exit-row-"]'), row => row.getAttribute("data-testid")))`,
          ]),
        ) as string,
      ) as string[];
    const clickExitHeader = async (columnKey = "address"): Promise<void> => {
      await ab([
        "eval",
        `(() => {
          const header = document.querySelector('[data-testid="exit-sort-${columnKey}"] button');
          if (header === null) throw new Error("sort control missing: " + ${JSON.stringify(columnKey)});
          header.click();
          return true;
        })()`,
      ]);
    };
    const waitForRowOrder = async (
      expected: string[],
      label: string,
    ): Promise<void> => {
      const deadline = Date.now() + 10_000;
      while (Date.now() < deadline) {
        const order = await rowOrder();
        if (
          order.length === expected.length &&
          order.every((id, index) => id === expected[index])
        ) {
          return;
        }
        await delay(100);
      }
      assert.deepEqual(await rowOrder(), expected, label);
    };

  // A step picked on its own starts from wherever login landed (#/commands
  // falls back to Slots), not from the previous step's destination. Navigating
  // only when the step's marker is absent keeps the full run's path untouched.
  const ensureOnDestination = async (
    destination: string,
    presentSelector: string,
    markerSelector: string,
  ): Promise<void> => {
    const count = (await ab(["get", "count", presentSelector])).trim();
    if (count !== "0") return;
    await ab(["find", "testid", `destination-${destination}`, "click"]);
    await browserWait(
      markerSelector,
      `the ${destination} destination did not render for a standalone step`,
      20_000,
    );
  };
  const ensureSlots = (): Promise<void> =>
    ensureOnDestination(
      "slots",
      `[data-testid="slot-row-${SLOT}"]`,
      `[data-testid="slot-row-${SLOT}"]`,
    );
  const ensureExits = (): Promise<void> =>
    ensureOnDestination(
      "exits",
      '[data-testid^="exit-row-"]',
      '[data-testid="exit-slot-filter"]',
    );

  async function stepLogin(): Promise<void> {
  // A named session keeps this run out of every other browser on the machine;
  // the name is unique per run, so there is no stale session to close first.
  // Open on the retired #/commands deep link: after login the cockpit must
  // fall back to Slots, and the signed-out screen is measured first at phone
  // width (tickets 15/06).
  await ab(["open", `${base}/#/commands`]);
  await ab(["set", "viewport", "390", "844"]);
  browserOpened = true;
  await browserWait(
    '[data-testid="login-submit"]',
    "login screen did not render",
    60_000,
  );

  const signedOutStart = Date.now();
  const signedOut = JSON.parse(
    JSON.parse(
      await ab([
        "eval",
        `JSON.stringify((() => {
          const main = document.querySelector('[role="main"]');
          const card = document.querySelector('[data-testid="login-card"]');
          if (main === null || card === null) {
            return { ok: false, mains: document.querySelectorAll('[role="main"]').length };
          }
          const mainStyle = getComputedStyle(main);
          const cardStyle = getComputedStyle(card);
          const rect = card.getBoundingClientRect();
          return {
            ok: true,
            mains: document.querySelectorAll('[role="main"]').length,
            cardWidth: rect.width,
            ground: mainStyle.backgroundColor,
            cardBackground: cardStyle.backgroundColor,
            borderTopWidth: cardStyle.borderTopWidth,
            borderTopStyle: cardStyle.borderTopStyle,
          };
        })())`,
      ]),
    ) as string,
  ) as {
    ok: boolean;
    mains: number;
    cardWidth?: number;
    ground?: string;
    cardBackground?: string;
    borderTopWidth?: string;
    borderTopStyle?: string;
  };
  assert.ok(signedOut.ok, `the signed-out screen did not render a login card: ${JSON.stringify(signedOut)}`);
  assert.equal(
    signedOut.mains,
    1,
    `the signed-out screen exposes ${signedOut.mains} main elements, not one`,
  );
  assert.equal(
    Math.round(signedOut.cardWidth ?? 0),
    342,
    `the login card is not 342px at 390 viewport: ${JSON.stringify(signedOut)}`,
  );
  assert.equal(
    signedOut.cardBackground,
    signedOut.ground,
    `the login card background does not equal the shell ground: ${JSON.stringify(signedOut)}`,
  );
  assert.equal(
    signedOut.borderTopWidth,
    "1px",
    `the login card has no 1px border: ${JSON.stringify(signedOut)}`,
  );
  assert.equal(
    signedOut.borderTopStyle,
    "solid",
    `the login card border is not solid: ${JSON.stringify(signedOut)}`,
  );
  stamp("signed-out: one main, 342px card on the shell ground with its border", signedOutStart);
  await ab(["set", "viewport", "1280", "900"]);

  loginStart = Date.now();
  // Empty submit: the message attaches to the token field (ticket 17), with
  // no card banner, and typing clears it immediately.
  await ab(["find", "testid", "login-submit", "click"]);
  await browserWaitFn(
    `document.querySelector('[data-testid="login-token"]')?.getAttribute('aria-invalid') === 'true'`,
    15_000,
    "the empty-token submit did not mark the token field invalid",
  );
  assert.equal(
    (await ab(["get", "count", '[data-testid="login-error"]'])).trim(),
    "0",
    "the empty-token submit showed a card banner instead of the field error",
  );
  await typeToken("x");
  await browserWaitFn(
    `document.querySelector('[data-testid="login-token"]')?.getAttribute('aria-invalid') !== 'true'`,
    15_000,
    "typing did not clear the token field error",
  );
  // Wrong token: the request outcome stays in the card banner, cleared on type.
  await typeToken("incorrect-pool-token");
  await ab(["find", "testid", "login-submit", "click"]);
  await browserWait(
    '[data-testid="login-error"]',
    "the wrong-token submit did not show the login banner",
    15_000,
  );
  assert.ok(
    (await browserText('[data-testid="login-error"]')).includes(
      "Incorrect pool token.",
    ),
    "the login banner did not show the server 401 words",
  );
  await typeToken(token);
  await browserWaitFn(
    `document.querySelector('[data-testid="login-error"]') === null`,
    15_000,
    "typing did not clear the login error banner",
  );
  await ab(["find", "testid", "login-submit", "click"]);
  // The retired #/commands deep link lands on Slots instead of a Commands screen.
  await browserWait(
    `[data-testid="slot-row-${SLOT}"]`,
    "the #/commands deep link did not fall back to the Slots destination",
    30_000,
  );
  assert.equal(
    JSON.parse(await ab(["eval", "String(location.hash)"])) as string,
    "#/commands",
    "the unknown #/commands hash did not stay unknown while Slots rendered",
  );
  assert.equal(
    (await ab(["get", "count", '[data-testid="destination-commands"]'])).trim(),
    "0",
    "the retired Commands destination still exists in navigation",
  );
  assert.equal(
    (await ab(["get", "count", '[data-testid="commands-empty"]'])).trim(),
    "0",
    "the retired Commands screen rendered",
  );
  }

  async function stepHashNav(): Promise<void> {
  // A reload with the unknown #/commands hash still falls back to Slots (the
  // harness reloads the real page; the session cookie keeps it signed in).
  const hashStart = Date.now();
  await ab(["reload"]);
  await browserWait(
    `[data-testid="slot-row-${SLOT}"]`,
    "reloading with #/commands did not land on the Slots destination",
    30_000,
  );
  assert.equal(
    JSON.parse(await ab(["eval", "String(location.hash)"])) as string,
    "#/commands",
    "reloading with the hash did not retain #/commands",
  );
  // Clicking a rail destination updates the hash...
  await ab(["find", "testid", "destination-exits", "click"]);
  await browserWait(
    '[data-testid="exit-slot-filter"]',
    "the Exits destination did not render from the rail",
    30_000,
  );
  assert.equal(
    JSON.parse(await ab(["eval", "String(location.hash)"])) as string,
    "#/exits",
    "clicking the Exits rail destination did not set the #/exits hash",
  );
  // ...and the harness's real Back/Forward moves between the destinations.
  await ab(["back"]);
  await browserWait(
    `[data-testid="slot-row-${SLOT}"]`,
    "browser Back did not return to the Slots fallback for #/commands",
    30_000,
  );
  assert.equal(
    JSON.parse(await ab(["eval", "String(location.hash)"])) as string,
    "#/commands",
    "browser Back did not restore the #/commands hash",
  );
  await ab(["forward"]);
  await browserWait(
    '[data-testid="exit-slot-filter"]',
    "browser Forward did not return to the Exits destination",
    30_000,
  );
  assert.equal(
    JSON.parse(await ab(["eval", "String(location.hash)"])) as string,
    "#/exits",
    "browser Forward did not restore the #/exits hash",
  );
  await ab(["find", "testid", "destination-slots", "click"]);
  await browserWait(
    `[data-testid="slot-row-${SLOT}"]`,
    `slot table did not render a row for ${SLOT}`,
    30_000,
  );
  assert.equal(
    JSON.parse(await ab(["eval", "String(location.hash)"])) as string,
    "#/slots",
    "clicking the Slots rail destination did not set the #/slots hash",
  );
  stamp("log in", loginStart);
  stamp("hash deep link, reload retention, and Back/Forward", hashStart);
  await ab(["screenshot", SLOTS_DESKTOP_SCREENSHOT]);
  assertScreenshotHasPixels(SLOTS_DESKTOP_SCREENSHOT);
  }

  async function stepSlotsTable(): Promise<void> {
  await ensureSlots();
  // Live slot data: the seeded runner's phase, bucket and allowance.
  tablesStart = Date.now();
  const slotRow = await browserText(`[data-testid="slot-row-${SLOT}"]`);
  for (const expected of [SLOT, "holding", EXIT.bucket, "50"]) {
    assert.ok(
      slotRow.includes(expected),
      `slot row for ${SLOT} does not show live data ${JSON.stringify(expected)}: ${slotRow.replace(/\s+/g, " ")}`,
    );
  }
  if (!production) {
    for (const [source, expected] of [
      ["tuxler", ["Tuxler", "live 1", "no samples", "0 samples"]],
      ["p2p-residential", ["P2P residential", "live 0", "no samples", "0 samples"]],
      ["vpngate", ["VPN Gate", "live 1", "no samples", "0 samples"]],
    ] as const) {
      await browserWait(
        `[data-testid="totals-source-${source}"]`,
        `the Pool summary did not render the ${source} row`,
        20_000,
      );
      const sourceRow = (
        await browserText(`[data-testid="totals-source-${source}"]`)
      ).replace(/\s+/g, " ");
      for (const text of expected) {
        assert.ok(
          sourceRow.includes(text),
          `the ${source} summary row does not show ${JSON.stringify(text)}: ${sourceRow}`,
        );
      }
    }
  } else {
    await assertSourceSummaryRows();
  }

  if (!production) {
    await browserWait(
      '[data-testid="slot-row-auto-0"]',
      "the Slots table did not render the auto slot row",
      20_000,
    );
    await browserWait(
      '[data-testid="slot-auto-marker-auto-0"]',
      "the auto slot row is missing its auto marker",
      20_000,
    );
    assert.equal(
      (await browserText('[data-testid="slot-auto-marker-auto-0"]')).trim().toLowerCase(),
      "auto",
      "the auto marker text changed",
    );
    await ab(["find", "testid", "slot-row-auto-0", "click"]);
    await browserWait(
      '[data-testid="slot-detail-kind"]',
      "the auto slot inspector did not render its kind",
      20_000,
    );
    assert.equal(
      (await browserText('[data-testid="slot-detail-kind"]')).trim(),
      "Auto slot",
      "the auto slot is not distinguishable in the inspector",
    );
    for (const control of ["drain-auto-0", "stop-auto-0", "open-exits-rotate"]) {
      await browserWait(
        `[data-testid="${control}"]`,
        `the auto slot inspector is missing its ${control} control`,
        20_000,
      );
    }
    for (const control of ["drain-auto-0", "stop-auto-0"]) {
      await browserWaitFn(
        `document.querySelector('[data-testid="${control}"]') !== null && document.querySelector('[data-testid="${control}"]')?.getAttribute('aria-disabled') !== 'true'`,
        10_000,
        `the auto slot ${control} control is not enabled`,
      );
    }
    await ab(["find", "testid", `slot-row-${SLOT}`, "click"]);
    await browserWait(
      `[data-testid="desired-${SLOT}"]`,
      "the inspector did not return to the declared slot",
      20_000,
    );
  }

  }

  async function stepExitsTable(): Promise<void> {
  await ab(["find", "testid", "destination-exits", "click"]);
  if (production) {
    await assertProductionExitRowsAndSourceTags();
  } else {
    await browserWait(
      `[data-testid="exit-row-${EXIT.ip}:${EXIT.port}"]`,
      `exit table did not render the seeded row ${EXIT.ip}:${EXIT.port}`,
      30_000,
    );
    const exitRow = await browserText(
      `[data-testid="exit-row-${EXIT.ip}:${EXIT.port}"]`,
    );
    for (const expected of [
      `${EXIT.ip}:${EXIT.port}`,
      EXIT.country,
      "leasable",
    ]) {
      assert.ok(
        exitRow.includes(expected),
        `exit row does not show live data ${JSON.stringify(expected)}: ${exitRow.replace(/\s+/g, " ")}`,
      );
    }
    // Country is the relay claim. Probe and Verified are not default columns
    // (the five defaults fit beside the Inspector); the Lease block below
    // switches them on in the picker and reads those cells there.
    // The lease type is readable without the IP: a root lease reads Root and a
    // child reads Child, so the operator never has to know the address order.
    const roleCell = (
      await browserText(`[data-testid="exit-role-${EXIT.ip}:${EXIT.port}"]`)
    ).trim();
    assert.equal(
      roleCell,
      "Root",
      `the root exit row's Role cell is ${JSON.stringify(roleCell)}, not Root`,
    );
    const childRoleCell = (
      await browserText(`[data-testid="exit-role-${CHILD_EXIT.ip}:${CHILD_EXIT.port}"]`)
    ).trim();
    assert.equal(
      childRoleCell,
      "Child",
      `the child exit row's Role cell is ${JSON.stringify(childRoleCell)}, not Child`,
    );

    // Both source labels are visible read-only, with the P2P feed name as
    // secondary text, and no source filter control is added.
    const rootSource = (await browserText(`[data-testid="exit-source-${rootAddress}"]`)).trim();
    assert.ok(
      rootSource.includes("tuxler"),
      `the Tuxler exit source tag is missing: ${JSON.stringify(rootSource)}`,
    );
    await browserWait(
      `[data-testid="exit-row-${p2pAddress}"]`,
      `exit table did not render the seeded P2P row ${p2pAddress}`,
      20_000,
    );
    const p2pSource = (await browserText(`[data-testid="exit-source-${p2pAddress}"]`)).trim();
    assert.ok(
      p2pSource.includes("p2p-residential"),
      `the P2P exit source tag is missing: ${JSON.stringify(p2pSource)}`,
    );
    assert.ok(
      p2pSource.includes("stormsia"),
      `the P2P feed attribution is missing: ${JSON.stringify(p2pSource)}`,
    );
    await browserWait(
      `[data-testid="exit-row-${vpnAddress}"]`,
      `exit table did not render the seeded VPN Gate row ${vpnAddress}`,
      20_000,
    );
    const vpnRow = await browserText(`[data-testid="exit-row-${vpnAddress}"]`);
    assert.ok(
      vpnRow.includes(vpnAddress) && vpnRow.includes("leasable"),
      `the VPN Gate row does not show its live identity: ${vpnRow.replace(/\s+/g, " ")}`,
    );
    const vpnSource = (await browserText(`[data-testid="exit-source-${vpnAddress}"]`)).trim();
    assert.equal(
      vpnSource,
      "vpngate",
      `the VPN Gate exit source tag is missing: ${JSON.stringify(vpnSource)}`,
    );
    const sourceFilterCount = JSON.parse(
      JSON.parse(
        await ab([
          "eval",
          `JSON.stringify(document.querySelectorAll('[data-testid*="source-filter"], [data-testid*="sourceFilter"]').length)`,
        ]),
      ) as string,
    ) as number;
    assert.equal(sourceFilterCount, 0, "a source filter control appeared on Exits");
  }

  }

  async function stepExitsLease(): Promise<void> {
  // The consumer is a third role: the seeded root Exit is leased, so its row
  // names the holder and the leased total counts it. Sorting and the existing
  // exit total must keep reading the same rows. Then the consumer gives the
  // Lease back and the next snapshot returns the row to the offered view.
  if (!production) {
    await ensureExits();
    leaseStart = Date.now();

    await browserWait(
      rootLeaseCell,
      "the Exits table did not render the lease column",
      20_000,
    );
    assert.ok(
      heldLease !== null &&
        heldToken !== null &&
        heldToken.id === heldLease.id,
      "the scenario did not record the Lease and its signed token",
    );
    const leaseCell = (await browserText(rootLeaseCell)).trim();
    assert.ok(
      leaseCell.includes(heldLease.id),
      `the leased row does not name the Lease id: ${JSON.stringify(leaseCell)}`,
    );
    assert.ok(
      leaseCell.includes("consumer-1"),
      `the leased row does not name the consumer holding its Exit: ${JSON.stringify(leaseCell)}`,
    );
    assert.equal(
      leaseCell.includes(heldToken.token),
      false,
      "the Lease cell rendered the signed token",
    );
    assert.equal(
      await pageContains(heldToken.token),
      false,
      "the signed token appears in the rendered page",
    );
    const snapshotResponse = await fetch(`${base}/v1/snapshot`, {
      headers: { authorization: `Bearer ${token}` },
    });
    assert.equal(snapshotResponse.status, 200, "the snapshot could not be read");
    assert.equal(
      (await snapshotResponse.text()).includes(heldToken.token),
      false,
      "the signed token appears in the snapshot payload the cockpit reads",
    );
    assert.equal(
      (await ab(["get", "count", '[data-testid="totals-lease-errors"]'])).trim(),
      "0",
      "a zero Lease error count is rendered",
    );
    assert.equal(
      (await browserText(childLeaseCell)).trim(),
      "Unleased",
      "the unleased child Exit does not read as offered",
    );
    assert.equal(
      (await browserText('[data-testid="totals-leased"]')).trim(),
      "1",
      "the leased total does not match the snapshot's one Lease",
    );
    assert.ok(
      (await browserText('[data-testid="exit-count"]')).includes("4 exits"),
      "the existing exit total stopped counting rows while a Lease is shown",
    );

  }
  }

  async function stepExitsPicker(): Promise<void> {
  if (!production) {
    await ensureExits();
    // The column picker cannot empty the table: Exit is always visible, its
    // checkbox is disabled, and Reset to default restores the five defaults.
    // One scoped finder for every column-picker checkbox: each picker item
    // carries `exit-column-<key>`, and the input is inside that item. Both
    // helpers below embed this same snippet instead of duplicated searches.
    const columnCheckboxFinder = (key: string): string =>
      `document.querySelector('[data-testid="exit-column-${key}"]')?.querySelector('input[type="checkbox"]')`;
    const columnCheckboxState = async (
      key: string,
    ): Promise<{ found: boolean; checked: boolean; disabled: boolean }> =>
      JSON.parse(
        JSON.parse(
          await ab([
            "eval",
            `JSON.stringify((() => {
              const input = ${columnCheckboxFinder(key)};
              if (input === undefined || input === null) return {found: false, checked: false, disabled: false};
              return {found: true, checked: input.checked, disabled: input.disabled || input.getAttribute("aria-disabled") === "true"};
            })())`,
          ]),
        ) as string,
      ) as { found: boolean; checked: boolean; disabled: boolean };
    const setColumnChecked = async (
      key: string,
      checked: boolean,
    ): Promise<void> => {
      await ab([
        "eval",
        `(() => {
          const input = ${columnCheckboxFinder(key)};
          if (input === undefined || input === null) throw new Error("column picker checkbox missing: " + ${JSON.stringify(key)});
          if (input.checked !== ${JSON.stringify(checked)}) input.click();
          return input.checked;
        })()`,
      ]);
    };
    const openColumnPicker = async (): Promise<void> => {
      await ab(["find", "testid", "exit-view-options", "click"]);
      await browserWaitFn(
        `document.querySelectorAll('[data-testid^="exit-column-"] input[type="checkbox"]').length === 10`,
        10_000,
        "the column picker did not open",
      );
    };
    const closeColumnPicker = async (): Promise<void> => {
      await ab(["press", "Escape"]);
      // A closed Astryx popover surface stays mounted but hidden, so wait
      // for no visible checkbox rather than no checkbox in the DOM.
      await browserWaitFn(
        `(() => {
          const inputs = Array.from(document.querySelectorAll('[data-testid^="exit-column-"] input[type="checkbox"]'));
          return inputs.every(input => {
            let element = input;
            while (element !== null) {
              const style = getComputedStyle(element);
              if (style.display === "none" || style.visibility === "hidden") return true;
              element = element.parentElement;
            }
            return false;
          });
        })()`,
        10_000,
        "the column picker did not close",
      );
    };

    await openColumnPicker();
    const exitCheckbox = await columnCheckboxState("address");
    assert.equal(
      exitCheckbox.disabled,
      true,
      "the Exit column checkbox is not disabled in the picker",
    );
    for (const key of ["live", "lease", "country", "role"]) {
      await setColumnChecked(key, false);
    }
    await closeColumnPicker();
    assert.equal(
      (await ab(["get", "count", '[data-testid^="exit-row-"]'])).trim(),
      "4",
      "hiding every toggleable column emptied the exits table",
    );
    assert.equal(
      (await ab(["get", "count", rootLeaseCell])).trim(),
      "0",
      "the Lease column stayed visible after hiding it in the picker",
    );
    await openColumnPicker();
    await ab(["find", "testid", "exit-columns-reset", "click"]);
    await closeColumnPicker();
    await browserWait(
      rootLeaseCell,
      "Reset to default did not restore the default Lease column",
      10_000,
    );

    // Switch City, Probe and Verified back on to read the cells the defaults
    // no longer show; Probe is the probe evidence, Verified its verdict.
    await openColumnPicker();
    await setColumnChecked("city", true);
    await setColumnChecked("probe", true);
    await setColumnChecked("verified", true);
    await closeColumnPicker();
    assert.ok(
      (await browserText(`[data-testid="exit-row-${rootAddress}"]`)).includes(
        EXIT.city,
      ),
      "the exit row does not show its City once the column is switched on",
    );
    const probeCell = (
      await browserText(`[data-testid="exit-probe-${rootAddress}"]`)
    ).trim();
    assert.equal(
      probeCell,
      EXIT.probedCountry,
      `the exit row's Probe cell is ${JSON.stringify(probeCell)}, not the probed country`,
    );
    const verifiedCell = (
      await browserText(`[data-testid="exit-verified-${rootAddress}"]`)
    ).trim();
    assert.equal(
      verifiedCell,
      "Verified",
      `the exit row's verification state is ${JSON.stringify(verifiedCell)}, not Verified`,
    );

    assert.ok(
      heldLease !== null,
      "the scenario did not record the Lease to release",
    );

    // Sorting by Exit still reorders the rows, and the holder travels with its
    // row rather than staying at a fixed position. The default sort already
    // names the address, so the first press reverses it and the second clears
    // the sort, restoring the list's own slot/address order.
    await clickExitHeader();
    await waitForRowOrder(
      [vpnRowId, p2pRowId, childRowId, rootRowId],
      "sorting by Exit did not reverse the rows while a Lease is shown",
    );
    assert.ok(
      (await browserText(rootLeaseCell)).includes(heldLease.id),
      "the Lease identity left its row after sorting by Exit",
    );
    await clickExitHeader();
    await waitForRowOrder(
      [rootRowId, childRowId, p2pRowId, vpnRowId],
      "clearing the Exit sort did not restore the default order",
    );

    // Sorting by Probe orders by the probed country: one click establishes
    // ascending, a second click must reverse the order. The two US rows tie,
    // so assert the direction change rather than a byte-exact reversal.
    await clickExitHeader("probe");
    await delay(500);
    const probeAscending = await rowOrder();
    await clickExitHeader("probe");
    await delay(500);
    const probeDescending = await rowOrder();
    assert.notDeepEqual(
      probeDescending,
      probeAscending,
      "sorting by Probe a second time did not reverse the ascending order",
    );
    assert.notEqual(
      probeDescending[0],
      probeAscending[0],
      "sorting by Probe a second time kept the same first row",
    );
    await openColumnPicker();
    await ab(["find", "testid", "exit-columns-reset", "click"]);
    await closeColumnPicker();
  }
  }

  async function stepExitsRelease(): Promise<void> {
  if (!production) {
    await ensureExits();
    const held = consumerLease;
    assert.ok(held !== null, "the scenario did not record the Lease to release");
    consumer?.send(JSON.stringify({ type: "demand", parallel: 0 }));
    consumer?.send(JSON.stringify({ type: "release", id: held.id }));
    await browserWaitFn(
      `document.querySelector('[data-testid="totals-leased"]')?.textContent?.trim() === '0'`,
      15_000,
      "the leased total did not return to zero after the release",
    );
    assert.equal(
      (await browserText(rootLeaseCell)).trim(),
      "Unleased",
      "the released Exit did not return to the offered view",
    );
    assert.equal(
      (await ab(["get", "count", `[data-testid="${rootRowId}"]`])).trim(),
      "1",
      "the released Exit lost its row instead of returning to offered",
    );
    const settled = await api<SeedLeaseSnapshot>("/v1/snapshot");
    assert.equal(
      settled.counts.leased,
      0,
      "the snapshot still counts the released Lease",
    );
    // Following the feed must not reload the document: one navigation entry.
    const navigations = JSON.parse(
      await ab([
        "eval",
        "String(performance.getEntriesByType('navigation').length)",
      ]),
    ) as string;
    assert.equal(
      navigations,
      "1",
      "the release reloaded the page instead of following the next snapshot",
    );

    // Free-text search narrows by address, and a query with no matches still
    // offers the way out through Clear filters.
    const searchSelector =
      '[data-testid="exit-search"] input, input[data-testid="exit-search"]';
    await fillInput(searchSelector, childAddress);
    await browserWaitFn(
      `document.querySelector('[data-testid="exit-count"]')?.textContent?.includes('1 of 4') === true`,
      10_000,
      "the exit search did not narrow the count to the matching exit",
    );
    assert.equal(
      (await ab(["get", "count", `[data-testid="${childRowId}"]`])).trim(),
      "1",
      "the exit search hid the matching row",
    );
    assert.equal(
      (await ab(["get", "count", `[data-testid="${rootRowId}"]`])).trim(),
      "0",
      "the exit search kept the non-matching row",
    );
    await fillInput(searchSelector, "zzz-no-such-exit");
    await browserWait(
      '[data-testid="exits-empty"]',
      "the no-match state did not render for a search with no matches",
      10_000,
    );
    await ab(["find", "testid", "clear-exit-filters", "click"]);
    await browserWaitFn(
      `document.querySelector('[data-testid="exit-count"]')?.textContent?.trim() === '4 exits'`,
      10_000,
      "Clear filters did not reset the exit search",
    );
    stamp("leased Exit names its consumer and returns to offered", leaseStart || Date.now());
  }
  }

  async function stepExitsFit(): Promise<void> {
  await ensureExits();
  await ab(["screenshot", EXITS_DESKTOP_SCREENSHOT]);
  assertScreenshotHasPixels(EXITS_DESKTOP_SCREENSHOT);

  // The five default columns fit beside the open Inspector at 1280 and 1440
  // with Status reachable: the table must end at the panel and not scroll.
  if (!production) {
    const exitsFitStart = Date.now();
    const assertExitsFit = async (width: string): Promise<void> => {
      const fit = JSON.parse(
        JSON.parse(
          await ab([
            "eval",
            `JSON.stringify((() => {
              const table = document.querySelector('table[aria-label="Exits"]');
              const panel = document.querySelector('[data-testid="exit-inspector"]');
              if (!table || !panel) return {ok: false, why: 'table or inspector missing'};
              const t = table.getBoundingClientRect();
              const p = panel.getBoundingClientRect();
              const statusHeader = Array.from(table.querySelectorAll('th')).find(cell => (cell.textContent ?? '').trim().startsWith('Status'));
              const s = statusHeader?.getBoundingClientRect();
              const statusVisible = s !== undefined && s.left >= t.left - 1 && s.right <= p.left + 1;
              return {ok: t.right <= p.left + 1 && table.scrollWidth <= table.clientWidth + 1 && statusVisible, tableRight: t.right, panelLeft: p.left, scrollWidth: table.scrollWidth, clientWidth: table.clientWidth, statusVisible};
            })())`,
          ]),
        ) as string,
      ) as { ok: boolean; why?: string };
      assert.ok(
        fit.ok,
        `the exits table does not fit beside the inspector at ${width}: ${JSON.stringify(fit)}`,
      );
    };
    await ab(["find", "testid", `exit-row-${EXIT.ip}:${EXIT.port}`, "click"]);
    await browserWait(
      '[data-testid="exit-inspector"]',
      "the exit inspector did not open for the fit check",
      10_000,
    );
    await assertExitsFit("1280");
    await ab(["set", "viewport", "1440", "900"]);
    await delay(300);
    await assertExitsFit("1440");
    await ab(["find", "testid", "inspector-close", "click"]);
    await ab(["set", "viewport", "1280", "900"]);
    stamp("exits fit beside the inspector at 1280 and 1440", exitsFitStart);
  }
  }

  async function stepDestinations(): Promise<void> {
  // Only Slots, Exits and Config remain; every one is one click from the rail.
  assert.equal(
    (await ab(["get", "count", '[data-testid="destination-commands"]'])).trim(),
    "0",
    "the retired Commands destination is still in the navigation",
  );
  assert.equal(
    (await ab(["get", "count", '[data-testid^="destination-"]'])).trim(),
    "3",
    "more than Slots, Exits and Config are in the navigation",
  );
  await ab(["find", "testid", "destination-exits", "click"]);
  await browserWait(
    '[data-testid="exit-slot-filter"]',
    "the Exits destination did not render",
    20_000,
  );
  await ab(["find", "testid", "destination-config", "click"]);
  await browserWait(
    '[data-testid="config-add-slot"]',
    "the Config destination did not render",
    20_000,
  );
  await ab(["find", "testid", "destination-slots", "click"]);
  await browserWait(
    `[data-testid="slot-row-${SLOT}"]`,
    `the Slots destination did not come back to ${SLOT}`,
    20_000,
  );
  stamp("slot and exit tables render live data", tablesStart || Date.now());
  }

  async function stepSlotCommands(): Promise<void> {
  await ensureSlots();
  // Open the slot inspector; every command is issued from inside it.
  await ab(["find", "testid", `slot-row-${SLOT}`, "click"]);
  await browserWait(
    `[data-testid="desired-${SLOT}"]`,
    `the slot inspector for ${SLOT} did not show its desired state`,
    20_000,
  );
  const inspectorStart = Date.now();
  assert.equal(
    (await browserText(`[data-testid="desired-${SLOT}"]`)).toLowerCase(),
    "running",
    "the inspector did not show the seeded desired state",
  );
  if (!production) {
    await browserWait(
      '[data-testid="slot-exits"]',
      "the slot inspector did not list the slot's held exits",
      20_000,
    );
    const heldText = await browserText('[data-testid="slot-exits"]');
    assert.ok(
      heldText.includes("tuxler"),
      `the slot inspector is missing the Tuxler source tag: ${heldText.replace(/\s+/g, " ")}`,
    );
    assert.ok(
      heldText.includes("p2p-residential"),
      `the slot inspector is missing the P2P residential source tag: ${heldText.replace(/\s+/g, " ")}`,
    );
    assert.ok(
      heldText.includes("stormsia"),
      `the slot inspector is missing the P2P feed attribution: ${heldText.replace(/\s+/g, " ")}`,
    );
    const p2pHeld = (
      await browserText(`[data-testid="slot-exit-source-${p2pAddress}"]`)
    ).trim();
    assert.ok(
      p2pHeld.includes("p2p-residential") && p2pHeld.includes("stormsia"),
      `the slot inspector P2P exit source is incomplete: ${JSON.stringify(p2pHeld)}`,
    );
    assert.ok(
      heldText.includes("vpngate"),
      `the slot inspector is missing the VPN Gate source tag: ${heldText.replace(/\s+/g, " ")}`,
    );
    const vpnHeld = (
      await browserText(`[data-testid="slot-exit-source-${vpnAddress}"]`)
    ).trim();
    assert.equal(
      vpnHeld,
      "vpngate",
      `the slot inspector VPN Gate exit source is incomplete: ${JSON.stringify(vpnHeld)}`,
    );
    const egressNode = (
      await browserText('[data-testid="slot-detail-egress-node"]')
    ).trim();
    assert.equal(
      egressNode,
      "vpngate:egress-vpngate-1.opengw.net",
      `the slot inspector egress node is incomplete: ${JSON.stringify(egressNode)}`,
    );
    const exitTunnels = (
      await browserText('[data-testid="slot-detail-exit-tunnels"]')
    ).trim();
    assert.equal(
      exitTunnels,
      "1",
      `the slot inspector exit tunnel count is incomplete: ${JSON.stringify(exitTunnels)}`,
    );
    const lastRefresh = (
      await browserText('[data-testid="slot-detail-last-refresh"]')
    ).trim();
    assert.ok(
      lastRefresh !== "" && lastRefresh !== "—",
      `the slot inspector last refresh is missing: ${JSON.stringify(lastRefresh)}`,
    );
    const onlineUs = (
      await browserText('[data-testid="slot-detail-online-us"]')
    ).trim();
    assert.equal(
      onlineUs,
      "7",
      `the slot inspector online US count is incomplete: ${JSON.stringify(onlineUs)}`,
    );
    const tunnelCap = (
      await browserText('[data-testid="slot-detail-tunnel-cap"]')
    ).trim();
    assert.equal(
      tunnelCap,
      "32",
      `the slot inspector tunnel cap is incomplete: ${JSON.stringify(tunnelCap)}`,
    );
    const tunnelStatus = (
      await browserText('[data-testid="slot-detail-tunnel-status"]')
    ).trim();
    assert.equal(
      tunnelStatus,
      "running · 2 active · 1 US exits · egress ready",
      `the slot inspector tunnel status is incomplete: ${JSON.stringify(tunnelStatus)}`,
    );
    assert.equal(
      (await browserText('[data-testid="slot-detail-tunnel-skip"]')).trim(),
      "—",
      "the slot inspector tunnel skip default is missing",
    );
    const tunnelFailure = (
      await browserText('[data-testid="slot-detail-tunnel-failure"]')
    ).trim();
    assert.equal(
      tunnelFailure,
      "vpngate:dead-vpngate-1.opengw.net openvpn-exited: openvpn exit 1",
      `the slot inspector tunnel failure is incomplete: ${JSON.stringify(tunnelFailure)}`,
    );
    const tunnelCleanup = (
      await browserText('[data-testid="slot-detail-tunnel-cleanup"]')
    ).trim();
    assert.equal(
      tunnelCleanup,
      "done: stopped 1 tunnel(s)",
      `the slot inspector tunnel cleanup is incomplete: ${JSON.stringify(tunnelCleanup)}`,
    );
  }
  stamp("open slot inspector", inspectorStart);

  // The table template has no Actions column: the inspector is the only place
  // slot commands live, and a row click is the way in.
  const revealStart = Date.now();
  const rowSelector = `[data-testid="slot-row-${SLOT}"]`;
  const tableText = await browserText('table[aria-label="Slots"]');
  assert.ok(
    !tableText.includes("Actions"),
    `the slot table still renders an Actions column: ${tableText.replace(/\s+/g, " ")}`,
  );
  await ab(["hover", rowSelector]);
  await ab(["screenshot", DESKTOP_SCREENSHOT]);
  stamp("slot commands live in the inspector", revealStart);

  // The default columns and the compact action column must fit beside the
  // open inspector, and the longest phase must stay legible without scrolling.
  const layoutFit = JSON.parse(
    JSON.parse(
      await ab([
        "eval",
        `JSON.stringify((() => {
          const table = document.querySelector('table[aria-label="Slots"]');
          const panel = document.querySelector('[data-testid="slot-detail"]');
          if (!table || !panel) return {ok: false, why: 'table or inspector missing'};
          const t = table.getBoundingClientRect();
          const p = panel.getBoundingClientRect();
          return {ok: t.right <= p.left + 1 && table.scrollWidth <= table.clientWidth + 1, tableRight: t.right, panelLeft: p.left, scrollWidth: table.scrollWidth, clientWidth: table.clientWidth};
        })())`,
      ]),
    ) as string,
  ) as { ok: boolean; why?: string };
  assert.ok(
    layoutFit.ok,
    `the table does not fit beside the inspector: ${JSON.stringify(layoutFit)}`,
  );
  if (!production) {
    const waitingRow = await browserText('[data-testid="slot-row-slot-1"]');
    assert.ok(
      waitingRow.includes("waiting for supervisor"),
      `the longest phase is not legible: ${waitingRow.replace(/\s+/g, " ")}`,
    );
  }

  await ab(["set", "viewport", "700", "800"]);
  await browserWait(
    `[data-testid="desired-${SLOT}"]`,
    "the compact slot inspector did not render",
    10_000,
  );
  await ab(["screenshot", NARROW_SCREENSHOT]);
  await ab(["set", "viewport", "1280", "900"]);
  // The compact sheet closes when the docked panel returns; reopen the row.
  await delay(400);
  await ab(["find", "testid", `slot-row-${SLOT}`, "click"]);
  await browserWait(
    `[data-testid="desired-${SLOT}"]`,
    `the slot inspector for ${SLOT} did not reopen after the compact sheet`,
    10_000,
  );

  // Stop: confirm by accessible name (the test id is on the dialog root), see
  // `delivered` before the runner acknowledges, then `acked` with its result.
  const stopStart = Date.now();
  await ab(["find", "testid", `stop-${SLOT}`, "click"]);
  await browserWait(
    '[data-testid="confirm-stop"]',
    `the stop confirmation for ${SLOT} did not open`,
    30_000,
  );
  await ab(["find", "role", "button", "click", "--name", "Stop slot"]);

  await browserWaitFn(
    `document.querySelector('${statusSelector}')?.textContent?.includes('delivered') === true`,
    15_000,
    `stop ${SLOT} never showed delivered`,
  );
  delivered = await browserText(statusSelector);
  assert.match(delivered, /delivered/, `stop status was not delivered: ${delivered}`);

  await browserWaitFn(
    `document.querySelector('${statusSelector}')?.textContent?.includes('acked') === true`,
    ACK_TIMEOUT_MS,
    `stop ${SLOT} never showed an ack`,
  );
  acked = await browserText(statusSelector);
  assert.match(acked, /acked/, `stop status was not acked: ${acked}`);
  if (!production) {
    assert.ok(
      acked.includes(ACK_RESULT),
      `ack did not carry the runner's result: ${acked}`,
    );
  }

  await browserWaitFn(
    `document.querySelector('[data-testid="desired-${SLOT}"]')?.textContent?.trim().toLowerCase() === 'stopped'`,
    15_000,
    `desired state for ${SLOT} did not read stopped`,
  );
  const desiredStopped = await browserText(`[data-testid="desired-${SLOT}"]`);
  assert.equal(desiredStopped.toLowerCase(), "stopped");
  await ab(["screenshot", SCREENSHOT]);
  stamp("stop delivered then acked, desired stopped", stopStart);

  // Start: a connected slot is refused by design, so with a local seed close
  // the runner first. On production the real runner leaves after the stop.
  const startStart = Date.now();
  if (!production) {
    runner?.close();
    runner = null;
  }
  // Astryx disables a Button with `aria-disabled`, not the native `disabled`
  // property, so wait on the attribute the Popover trigger actually checks.
  await browserWaitFn(
    `document.querySelector('[data-testid="start-${SLOT}"]') !== null && document.querySelector('[data-testid="start-${SLOT}"]')?.getAttribute('aria-disabled') !== 'true'`,
    production ? 60_000 : 20_000,
    `start for ${SLOT} never became enabled`,
  );

  await ab(["find", "testid", `start-${SLOT}`, "click"]);
  await browserWait(
    '[data-testid="confirm-start"]',
    `the start popover for ${SLOT} did not open`,
    30_000,
  );

  // Refusal: the pool, not the browser, refuses an invalid country. The
  // popover must stay open with the server's exact words and nothing moves.
  await fillInput(`[data-testid="start-country-${SLOT}"]`, "USA");
  await ab(["find", "testid", "confirm-start", "click"]);
  await browserWait(
    `[data-testid="start-error-${SLOT}"]`,
    `the refused start for ${SLOT} did not show its reason`,
    20_000,
  );
  const refusal = await browserText(`[data-testid="start-error-${SLOT}"]`);
  assert.ok(
    refusal.includes('country must be "any" or a two-letter code'),
    `the refused start did not carry the server's reason: ${refusal}`,
  );
  assert.equal(
    (await browserText(`[data-testid="desired-${SLOT}"]`)).trim().toLowerCase(),
    "stopped",
    "a refused start moved the desired state",
  );
  const refusalRow = await browserText(`[data-testid="slot-row-${SLOT}"]`);
  assert.ok(
    refusalRow.includes("stopped"),
    `a refused start moved the slot row: ${refusalRow.replace(/\s+/g, " ")}`,
  );
  assert.equal(
    (await ab(["get", "count", '[data-testid="confirm-start"]'])).trim(),
    "1",
    "the start popover closed on a refusal",
  );
  stamp("refused start keeps the popover open and the row unchanged", startStart);

  // Retry from the same popover. The local dispatch stub holds its response so
  // the busy state is observable before the pool accepts the start.
  await fillInput(`[data-testid="start-country-${SLOT}"]`, "any");
  await ab(["find", "testid", "confirm-start", "click"]);
  if (!production) {
    // The trigger and the dialog's confirm share one request actor: both must
    // show the request instead of the trigger looking idle behind the dialog.
    await browserWaitFn(
      `(() => {
        const button = document.querySelector('[data-testid="confirm-start"]');
        const trigger = document.querySelector('[data-testid="start-${SLOT}"]');
        if (button === null || trigger === null) return false;
        const confirmBusy = button.getAttribute('aria-busy') === 'true' ||
          button.getAttribute('aria-disabled') === 'true';
        return confirmBusy &&
          trigger.getAttribute('aria-busy') === 'true' &&
          trigger.textContent?.includes('Starting…') === true;
      })()`,
      2_000,
      `start ${SLOT} did not show progress on both the trigger and the dialog before the response`,
    );
    assert.equal(
      (await browserText(`[data-testid="desired-${SLOT}"]`)).trim().toLowerCase(),
      "stopped",
      "the desired state moved before the server accepted the start",
    );
    stamp("start trigger and dialog are busy before the row moves", startStart);
  }

  await browserWaitFn(
    `document.querySelector('${statusSelector}')?.textContent?.includes('workflow dispatched') === true`,
    DISPATCH_TIMEOUT_MS,
    `start ${SLOT} never showed a dispatched result`,
  );
  dispatched = await browserText(statusSelector);
  assert.match(dispatched, /workflow dispatched/, `start result: ${dispatched}`);
  if (!production) {
    assert.ok(stubDispatches > 0, "the GitHub stub received no dispatch");
  }

  await browserWaitFn(
    `document.querySelector('[data-testid="desired-${SLOT}"]')?.textContent?.trim().toLowerCase() === 'running'`,
    15_000,
    `desired state for ${SLOT} did not read running after start`,
  );
  desiredRunning = await browserText(`[data-testid="desired-${SLOT}"]`);
  assert.equal(desiredRunning.toLowerCase(), "running");
  if (!production) {
    // A slot the supervisor already wants running and that has no runner is
    // waiting for that dispatch, not offering the start the operator just made.
    await browserWaitFn(
      `(() => {
        const trigger = document.querySelector('[data-testid="start-${SLOT}"]');
        if (trigger === null) return false;
        return trigger.getAttribute('aria-busy') !== 'true' &&
          trigger.textContent?.includes('Dispatch again') === true;
      })()`,
      10_000,
      `start ${SLOT} trigger did not settle into the re-dispatch wording`,
    );
    stamp("start trigger settles into Dispatch again", startStart);
  }
  const inspectorText = await browserText('[data-testid="slot-detail"]');
  assert.equal(
    inspectorText.includes("Recent commands"),
    false,
    `the Slot Inspector still shows Recent commands: ${inspectorText.replace(/\s+/g, " ")}`,
  );
  if (!production) {
    const commandLog = await api<{
      commands: Array<{
        action: string;
        slot: string | null;
        status: string;
        result: string | null;
      }>;
    }>("/v1/snapshot");
    assert.ok(
      commandLog.commands.some(
        command =>
          command.slot === SLOT &&
          command.action === "stop" &&
          command.status === "acked" &&
          command.result === ACK_RESULT,
      ),
      "the server Command log is missing the acked stop",
    );
    assert.ok(
      commandLog.commands.some(
        command =>
          command.slot === SLOT &&
          command.action === "start" &&
          command.result === "workflow dispatched",
      ),
      "the server Command log is missing the dispatched start",
    );
  }
  stamp("start dispatched, desired running, server Command log recorded", startStart);

  // Ticket 30 mechanism: Enter in a Start field submits exactly once, with
  // the value typed into that field. The snapshot's command log is the count:
  // one new start record, carrying the entered roots, and no duplicate row.
  if (!production) {
    const enterProofStart = Date.now();
    interface StartRecord {
      action: string;
      slot: string | null;
      params: { roots?: number } | null;
    }
    const startRecords = async (): Promise<StartRecord[]> =>
      (await api<{ commands: StartRecord[] }>("/v1/snapshot")).commands.filter(
        command => command.action === "start" && command.slot === SLOT,
      );
    const startsBefore = (await startRecords()).length;
    await ab(["find", "testid", `start-${SLOT}`, "click"]);
    await browserWait(
      '[data-testid="confirm-start"]',
      `the start popover for ${SLOT} did not reopen for the Enter check`,
      20_000,
    );
    await fillInput(`[data-testid="start-roots-${SLOT}"]`, "7");
    await ab(["focus", `[data-testid="start-roots-${SLOT}"]`]);
    await ab(["press", "Enter"]);
    await browserWaitFn(
      `document.querySelector('[data-testid="confirm-start"]') === null`,
      20_000,
      "Enter in the Roots Start field did not submit and close the popover",
    );
    const enterDeadline = Date.now() + 20_000;
    let entered: StartRecord[] = await startRecords();
    while (
      (entered.length !== startsBefore + 1 ||
        entered[entered.length - 1]?.params?.roots !== 7) &&
      Date.now() < enterDeadline
    ) {
      await delay(250);
      entered = await startRecords();
    }
    assert.equal(
      entered.length,
      startsBefore + 1,
      `Enter in a Start field recorded ${entered.length - startsBefore} starts, not exactly one`,
    );
    assert.equal(
      entered[entered.length - 1]?.params?.roots,
      7,
      `the Enter-submitted start did not carry the entered roots: ${JSON.stringify(entered[entered.length - 1])}`,
    );
    await delay(1_000);
    assert.equal(
      (await startRecords()).length,
      startsBefore + 1,
      "a second start arrived after the Enter submission settled",
    );
    assert.equal(
      (await ab(["get", "count", `[data-testid="slot-row-${SLOT}"]`])).trim(),
      "1",
      "the Enter submission duplicated the slot row",
    );
    stamp("Enter in a Start field submits once with the entered value", enterProofStart);
  }

  // The start popover's fields belong to one slot. Editing slot-0 and then
  // opening slot-1 must show slot-1's prefill, not the previous edit.
  if (!production) {
    const prefillStart = Date.now();
    await ab(["find", "testid", `start-${SLOT}`, "click"]);
    await browserWait(
      '[data-testid="confirm-start"]',
      `the start popover for ${SLOT} did not reopen for the prefill check`,
      20_000,
    );
    await fillInput(`[data-testid="start-country-${SLOT}"]`, "ZZ");
    await ab(["find", "role", "button", "click", "--name", "Cancel"]);
    await ab(["find", "testid", "slot-row-slot-1", "click"]);
    await browserWait(
      '[data-testid="start-slot-1"]',
      "the slot-1 inspector did not render its start control",
      20_000,
    );
    await ab(["find", "testid", "start-slot-1", "click"]);
    await browserWait(
      '[data-testid="start-country-slot-1"]',
      "the slot-1 start popover did not open",
      20_000,
    );
    const resetCountry = (
      await ab(["get", "value", '[data-testid="start-country-slot-1"]'])
    ).trim();
    assert.notEqual(
      resetCountry,
      "ZZ",
      "opening another slot's start popover reused the previous slot's edit",
    );
    await ab(["find", "role", "button", "click", "--name", "Cancel"]);
    await ab(["find", "testid", `slot-row-${SLOT}`, "click"]);
    await browserWait(
      `[data-testid="desired-${SLOT}"]`,
      `the ${SLOT} inspector did not reopen after the prefill check`,
      20_000,
    );
    stamp("start prefill resets when the slot changes", prefillStart);
  }

  // Rotate is exit-scoped: the slot inspector links to Exits with this slot
  // already filtered, and a plain rail click returns to all exits.
  const rotateStart = Date.now();
  await ab(["find", "testid", "open-exits-rotate", "click"]);
  await browserWait(
    '[data-testid="exit-slot-filter"]',
    "the rotate link did not open the Exits destination",
    20_000,
  );
  const focusedFilter = await browserText('[data-testid="exit-slot-filter"]');
  assert.ok(
    focusedFilter.includes(SLOT),
    `the exit slot filter was not preset to ${SLOT}: ${focusedFilter}`,
  );
  // A set filter can be cleared from its own trigger.
  const clearLabel = await ab([
    "eval",
    `(() => {
      const trigger = document.querySelector('[data-testid="exit-slot-filter"]');
      const button = trigger?.parentElement?.querySelector('button[aria-label^="Clear"]') ?? null;
      if (button === null) throw new Error("the set Slot filter shows no clear control");
      button.click();
      return button.getAttribute("aria-label") ?? "";
    })()`,
  ]);
  assert.ok(
    clearLabel.includes("Clear"),
    `the set Slot filter's clear control was not clicked: ${clearLabel}`,
  );
  await browserWaitFn(
    `document.querySelector('[data-testid="exit-slot-filter"]')?.textContent?.includes('All slots') === true`,
    10_000,
    "clearing the Slot filter from its trigger did not reset it",
  );
  await ab(["find", "testid", "destination-slots", "click"]);
  await ab(["find", "testid", "destination-exits", "click"]);
  await browserWait(
    '[data-testid="exit-slot-filter"]',
    "the Exits destination did not come back",
    20_000,
  );
  const clearedFilter = await browserText('[data-testid="exit-slot-filter"]');
  assert.ok(
    clearedFilter.includes("All slots"),
    `a rail click did not clear the slot focus: ${clearedFilter}`,
  );
  stamp("rotate link focuses this slot on Exits", rotateStart);

  // A row click opens the inspector, where Start opens its prefilled popover.
  // The local seed adds slot-1 as a waiting slot; a production pool may only
  // have the chosen slot, so this check stays local.
  if (!production) {
    const rowActionStart = Date.now();
    await ab(["find", "testid", "destination-slots", "click"]);
    await browserWait(
      '[data-testid="slot-row-slot-1"]',
      "the Slots destination did not return",
      20_000,
    );
    await ab(["find", "testid", "slot-row-slot-1", "click"]);
    await browserWait(
      '[data-testid="slot-detail"]',
      "the row click did not open the inspector",
      20_000,
    );
    await ab(["find", "testid", "start-slot-1", "click"]);
    await browserWait(
      '[data-testid="confirm-start"]',
      "the inspector's Start button did not open its popover",
      20_000,
    );
    await ab(["find", "role", "button", "click", "--name", "Cancel"]);
    stamp("row opens the inspector", rowActionStart);

    // Auto slots are controllable like any slot while alive: rotate opens the
    // exit-scoped rotate flow, drain marks it retiring, and stop removes it
    // and records the named auto-spawn suppression visible in the inspector.
    const autoControlStart = Date.now();
    await ab(["find", "testid", "slot-row-auto-0", "click"]);
    await browserWait(
      '[data-testid="slot-detail-kind"]',
      "the auto slot inspector did not open for its controls",
      20_000,
    );
    await ab(["find", "testid", "open-exits-rotate", "click"]);
    await browserWait(
      '[data-testid="exit-slot-filter"]',
      "the auto slot rotate link did not open the Exits destination",
      20_000,
    );
    const autoRotateFilter = await browserText('[data-testid="exit-slot-filter"]');
    assert.ok(
      autoRotateFilter.includes("auto-0"),
      `the exit slot filter was not preset to auto-0: ${autoRotateFilter}`,
    );
    await ab(["find", "testid", "destination-slots", "click"]);
    await browserWait(
      '[data-testid="slot-row-auto-0"]',
      "the Slots destination did not return after the auto rotate link",
      20_000,
    );
    await ab(["find", "testid", "slot-row-auto-0", "click"]);
    await browserWait(
      '[data-testid="drain-auto-0"]',
      "the auto slot inspector did not reopen for drain",
      20_000,
    );
    await ab(["find", "testid", "drain-auto-0", "click"]);
    await browserWaitFn(
      `document.querySelector('[data-testid="command-status-auto-0"]')?.textContent?.includes('delivered') === true`,
      15_000,
      "the auto slot drain never showed delivered",
    );
    const retiringSnapshot = await api<{
      slots: Array<{ slot: string; retiring?: boolean; spawnDecision?: { reason?: string } | null }>;
    }>("/v1/snapshot");
    const retiringAuto = retiringSnapshot.slots.find(entry => entry.slot === "auto-0");
    assert.equal(retiringAuto?.retiring, true, "the auto slot did not enter the retiring state");
    assert.equal(
      retiringAuto?.spawnDecision?.reason,
      "auto-spawn-suppressed-operator-drain",
      "the auto slot drain did not record its suppression reason",
    );
    await ab(["find", "testid", "stop-auto-0", "click"]);
    await browserWait(
      '[data-testid="confirm-stop"]',
      "the auto slot stop confirmation did not open",
      20_000,
    );
    const autoStopDialog = await browserText('[data-testid="confirm-stop"]');
    assert.ok(
      autoStopDialog.includes("auto slot is removed"),
      `the auto stop dialog does not explain removal: ${autoStopDialog.replace(/\s+/g, " ")}`,
    );
    await ab(["find", "role", "button", "click", "--name", "Stop slot"]);
    await browserWaitFn(
      `document.querySelector('[data-testid="slot-row-auto-0"]') === null`,
      15_000,
      "stopping the auto slot did not remove its row",
    );
    await ab(["find", "testid", `slot-row-${SLOT}`, "click"]);
    await browserWait(
      '[data-testid="slot-detail-auto-spawn"]',
      "the declared slot inspector did not render after stopping the auto slot",
      20_000,
    );
    const suppressedText = await browserText('[data-testid="slot-detail-auto-spawn"]');
    assert.ok(
      suppressedText.includes("auto-spawn-suppressed-operator-stop"),
      `the cockpit does not show the auto-spawn suppression reason: ${suppressedText}`,
    );
    const afterAutoStop = await api<{
      config: { slots: string[] };
      slots: Array<{ slot: string; auto?: boolean }>;
    }>("/v1/snapshot");
    assert.equal(afterAutoStop.config.slots.includes("auto-0"), false);
    assert.equal(afterAutoStop.config.slots.includes("auto-1"), false);
    stamp("auto slot rotate, drain, stop and suppression are controllable", autoControlStart);
  }
  }

  async function stepConfig(): Promise<void> {
  // Config: change one default and save it from the row itself. In production
  // the panel is checked without touching the live configuration.
  const configStart = Date.now();
  await ab(["find", "testid", "destination-config", "click"]);
  await browserWait(
    '[data-testid="config-add-slot"]',
    "the Config destination did not render its inventory panel",
    20_000,
  );
  await ab(["find", "role", "button", "click", "--name", "Proxy health"]);
  await browserWait(
    '[data-testid="config-proxy-health"]',
    "the Proxy health section did not render",
    20_000,
  );
  await browserWait(
    '[data-testid="config-proxy-health-summary"]',
    "the Proxy health summary did not render",
    20_000,
  );
  const proxySummaryText = await browserText(
    '[data-testid="config-proxy-health-summary"]',
  );
  for (const expected of ["Known-good:", "Cooling:", "Total:"]) {
    assert.ok(
      proxySummaryText.includes(expected),
      `the Proxy health summary is missing ${JSON.stringify(expected)}: ${proxySummaryText}`,
    );
  }
  assert.equal(proxySummaryText.includes("://"), false, "the summary leaked a full proxy URL");
  await ab(["screenshot", CONFIG_PROXY_SCREENSHOT]);
  assertScreenshotHasPixels(CONFIG_PROXY_SCREENSHOT);
  await ab(["find", "role", "button", "click", "--name", "Defaults"]);
  await browserWait(
    '[data-testid="config-default-hold-minutes-edit"]',
    "the Defaults panel did not render the Hold minutes row",
    20_000,
  );
  for (const testId of [
    "config-default-auto-spawn-enabled",
    "config-default-max-total-slots",
    "config-default-vpn-tunnel-cap",
  ]) {
    await browserWait(
      `[data-testid="${testId}-edit"]`,
      `the Defaults panel did not render the ${testId} row`,
      20_000,
    );
  }
  if (production) {
    await ab(["screenshot", ACCEPTANCE_DESKTOP_SCREENSHOT]);
    assertScreenshotHasPixels(ACCEPTANCE_DESKTOP_SCREENSHOT);
    stamp("config panel and row affordances render (production: no edit)", configStart);
  } else {
    await ab(["find", "testid", "config-default-hold-minutes-edit", "click"]);
    await browserWait(
      '[data-testid="config-default-hold-minutes"]',
      "the Hold minutes row did not open for editing",
      10_000,
    );
    const holdBefore = (
      await ab(["get", "value", '[data-testid="config-default-hold-minutes"]'])
    ).trim();
    assert.notEqual(
      holdBefore,
      CONFIG_HOLD_MINUTES,
      "the Hold minutes default already had the scenario value",
    );
    await fillInput(
      '[data-testid="config-default-hold-minutes"]',
      CONFIG_HOLD_MINUTES,
    );
    // NumberInput keeps a text draft and commits it on Enter or blur.
    await ab(["focus", '[data-testid="config-default-hold-minutes"]']);
    await ab(["press", "Enter"]);
    // The per-row Save is pinned inside the viewport at 1280×900, not merely
    // scrolled into view by the click below.
    await browserWaitFn(
      `(() => {
        const save = document.querySelector('[data-testid="config-default-hold-minutes-save"]');
        if (save === null) return false;
        const rect = save.getBoundingClientRect();
        return rect.top >= 0 && rect.bottom <= window.innerHeight;
      })()`,
      10_000,
      "the per-row Config Save is not fully inside the 1280×900 viewport",
    );
    stamp("config row Save stays above the fold", configStart);
    await ab(["find", "testid", "config-default-hold-minutes-save", "click"]);
    await browserWait(
      '[data-testid="config-saved"]',
      "the config save was not acknowledged",
      20_000,
    );
    assert.equal(
      (await browserText('[data-testid="config-saved"]')).trim(),
      "Configuration saved",
      "the config save toast did not say Configuration saved",
    );
    await browserWaitFn(
      `document.querySelector('button[aria-label="Dismiss notification"]') !== null`,
      10_000,
      "the config save toast has no dismiss control",
    );
    await ab(["screenshot", ACCEPTANCE_DESKTOP_SCREENSHOT]);
    assertScreenshotHasPixels(ACCEPTANCE_DESKTOP_SCREENSHOT);
    // The save closes the row; reopen it so the desktop capture shows the
    // expanded row with its own Save/Cancel and no page-level footer.
    await ab(["find", "testid", "config-default-hold-minutes-edit", "click"]);
    await browserWait(
      '[data-testid="config-default-hold-minutes-save"]',
      "the Hold minutes row did not reopen after the save",
      10_000,
    );
    await ab(["screenshot", CONFIG_DESKTOP_SCREENSHOT]);
    assertScreenshotHasPixels(CONFIG_DESKTOP_SCREENSHOT);
    stamp("config row save acknowledged", configStart);

    // Config audit checks: the nav panel sizes to its content as a named
    // navigation landmark with the heading inset, a refused slot name marks
    // its field without leaking a banner into Defaults, bounds clamp at the
    // field, and unsaved typing survives an add and another row's save.
    await ab(["find", "testid", "config-default-hold-minutes-cancel", "click"]);
    await browserWait(
      '[data-testid="config-default-hold-minutes-edit"]',
      "the Hold minutes row did not collapse on Cancel",
      10_000,
    );
    const navPanel = JSON.parse(
      JSON.parse(
        await ab([
          "eval",
          `JSON.stringify((() => {
            const panel = document.querySelector('[role="navigation"][aria-label="Configuration sections"]');
            if (!panel) return {ok: false};
            const heading = [...panel.querySelectorAll("h1, h2, h3")].find(element => element.textContent?.trim() === "Configuration");
            const pill = [...panel.querySelectorAll("li")].find(item => item.querySelector('[aria-current="page"]') !== null || item.getAttribute("aria-current") === "page");
            return {
              ok: true,
              width: panel.getBoundingClientRect().width,
              headingOffset: heading && pill ? heading.getBoundingClientRect().left - pill.getBoundingClientRect().left : null,
              labelFits: panel.scrollWidth <= panel.clientWidth + 1,
            };
          })())`,
        ]),
      ) as string,
    ) as { ok: boolean; width?: number; headingOffset?: number | null; labelFits?: boolean };
    assert.ok(
      navPanel.ok &&
        (navPanel.width ?? 0) > 100 &&
        (navPanel.width ?? 999) < 220 &&
        navPanel.labelFits === true,
      `the Config nav panel did not size to its content: ${JSON.stringify(navPanel)}`,
    );
    assert.ok(
      (navPanel.headingOffset ?? -1) >= 12 && (navPanel.headingOffset ?? 999) <= 28,
      `the Config nav heading inset left the list icons: ${JSON.stringify(navPanel)}`,
    );

    await ab(["find", "role", "button", "click", "--name", "Inventory"]);
    await browserWait(
      '[data-testid="config-slot-input"]',
      "the Inventory panel did not render for the slot-name check",
      20_000,
    );
    const slotInput = JSON.parse(
      JSON.parse(
        await ab([
          "eval",
          `JSON.stringify((() => {
            const input = document.querySelector('[data-testid="config-slot-input"]');
            if (!input) return {ok: false, width: 0};
            return {ok: true, width: input.getBoundingClientRect().width};
          })())`,
        ]),
      ) as string,
    ) as { ok: boolean; width: number };
    assert.ok(
      slotInput.ok && slotInput.width > 350,
      `the add-slot field did not span the content column: ${JSON.stringify(slotInput)}`,
    );
    await fillInput('[data-testid="config-slot-input"]', "Slot-10");
    await ab(["find", "testid", "config-add-slot", "click"]);
    await browserWaitFn(
      `document.querySelector('[data-testid="config-slot-input"]')?.getAttribute("aria-invalid") === "true"`,
      10_000,
      "the refused slot name did not mark the add field",
    );
    assert.equal(
      (await ab(["get", "count", '[data-testid="config-error"]'])).trim(),
      "0",
      "a client slot-name refusal showed the panel banner",
    );
    await ab(["find", "role", "button", "click", "--name", "Defaults"]);
    await browserWait(
      '[data-testid="config-default-hold-minutes-edit"]',
      "the Defaults panel did not render after the slot-name refusal",
      20_000,
    );
    assert.equal(
      (await ab(["get", "count", '[data-testid="config-error"]'])).trim(),
      "0",
      "the Inventory slot-name refusal leaked into the Defaults banner",
    );

    await ab(["find", "testid", "config-default-country-edit", "click"]);
    await browserWait(
      '[data-testid="config-default-country"]',
      "the Country row did not open for editing",
      10_000,
    );
    await fillInput('[data-testid="config-default-country"]', "D");
    await browserWaitFn(
      `document.querySelector('[data-testid="config-default-country"]')?.value === "D"`,
      10_000,
      "the typed Country value did not commit to the draft",
    );
    await ab(["find", "testid", "config-default-roots-edit", "click"]);
    await browserWait(
      '[data-testid="config-default-roots"]',
      "the Roots row did not open for editing",
      10_000,
    );
    await fillInput('[data-testid="config-default-roots"]', "99");
    await ab(["focus", '[data-testid="config-default-roots"]']);
    await ab(["press", "Enter"]);
    await browserWaitFn(
      `document.querySelector('[data-testid="config-default-roots"]')?.value === "10"`,
      10_000,
      "Roots 99 did not clamp to the field maximum",
    );
    await fillInput('[data-testid="config-default-roots"]', "5");
    await ab(["focus", '[data-testid="config-default-roots"]']);
    await ab(["press", "Enter"]);
    await browserWaitFn(
      `document.querySelector('[data-testid="config-default-roots"]')?.value === "5"`,
      10_000,
      "the typed Roots value did not commit to the draft",
    );
    await ab(["find", "role", "button", "click", "--name", "Inventory"]);
    await browserWait(
      '[data-testid="config-slot-input"]',
      "the Inventory panel did not render for the add check",
      20_000,
    );
    await fillInput('[data-testid="config-slot-input"]', "slot-9");
    await ab(["find", "testid", "config-add-slot", "click"]);
    await browserWait(
      '[data-testid="config-remove-slot-9"]',
      "adding a slot with unsaved defaults typing did not reach the next snapshot",
      20_000,
    );
    await ab(["find", "role", "button", "click", "--name", "Defaults"]);
    await browserWait(
      '[data-testid="config-default-roots"]',
      "the Roots row did not stay open after the add snapshot",
      20_000,
    );
    assert.equal(
      (await ab(["get", "value", '[data-testid="config-default-roots"]'])).trim(),
      "5",
      "unsaved Roots typing did not survive the add snapshot",
    );
    await ab(["find", "testid", "config-default-country-edit", "click"]);
    await browserWait(
      '[data-testid="config-default-country"]',
      "the Country row did not reopen after the add snapshot",
      10_000,
    );
    assert.equal(
      (await ab(["get", "value", '[data-testid="config-default-country"]'])).trim(),
      "D",
      "typed Country did not survive the add snapshot",
    );
    await ab(["find", "testid", "config-default-roots-edit", "click"]);
    await browserWait(
      '[data-testid="config-default-roots"]',
      "the Roots row did not reopen for its save",
      10_000,
    );
    await ab(["find", "testid", "config-default-roots-save", "click"]);
    await browserWait(
      '[data-testid="config-default-roots-edit"]',
      "saving Roots was refused by the unsaved Country value or did not close its row",
      20_000,
    );
    await ab(["find", "testid", "config-default-country-edit", "click"]);
    await browserWait(
      '[data-testid="config-default-country"]',
      "the Country row did not reopen after the Roots save",
      10_000,
    );
    assert.equal(
      (await ab(["get", "value", '[data-testid="config-default-country"]'])).trim(),
      "D",
      "unsaved Country typing did not survive the Roots save snapshot",
    );
    await ab(["find", "testid", "config-default-country-cancel", "click"]);
    await browserWait(
      '[data-testid="config-default-country-edit"]',
      "the Country row did not collapse on Cancel",
      10_000,
    );
    stamp("config typing survives inventory changes and row-scoped saves", configStart);

    // Ticket 02: the three new defaults validate, save and show named refusals.
    const newSettingsStart = Date.now();
    await ab(["find", "testid", "config-default-max-total-slots-edit", "click"]);
    await browserWait(
      '[data-testid="config-default-max-total-slots"]',
      "the Max total slots row did not open for editing",
      10_000,
    );
    await fillInput('[data-testid="config-default-max-total-slots"]', "12");
    await ab(["focus", '[data-testid="config-default-max-total-slots"]']);
    await ab(["press", "Enter"]);
    await ab(["find", "testid", "config-default-max-total-slots-save", "click"]);
    await browserWait(
      '[data-testid="config-default-max-total-slots-edit"]',
      "saving a valid Max total slots did not close its row",
      20_000,
    );
    await ab(["find", "testid", "config-default-max-total-slots-edit", "click"]);
    await browserWait(
      '[data-testid="config-default-max-total-slots"]',
      "the Max total slots row did not reopen after its save",
      10_000,
    );
    assert.equal(
      (
        await ab(["get", "value", '[data-testid="config-default-max-total-slots"]'])
      ).trim(),
      "12",
      "the saved Max total slots value did not survive",
    );
    await ab(["find", "testid", "config-default-max-total-slots-cancel", "click"]);
    await browserWait(
      '[data-testid="config-default-max-total-slots-edit"]',
      "the Max total slots row did not collapse on Cancel",
      10_000,
    );

    await ab(["find", "testid", "config-default-vpn-tunnel-cap-edit", "click"]);
    await browserWait(
      '[data-testid="config-default-vpn-tunnel-cap"]',
      "the VPN tunnel cap row did not open for editing",
      10_000,
    );
    await fillInput('[data-testid="config-default-vpn-tunnel-cap"]', "65");
    await ab(["focus", '[data-testid="config-default-vpn-tunnel-cap"]']);
    await ab(["press", "Enter"]);
    await ab(["find", "testid", "config-default-vpn-tunnel-cap-save", "click"]);
    await browserWait(
      '[data-testid="config-error"]',
      "an out-of-range VPN tunnel cap did not show validation feedback",
      10_000,
    );
    const capError = await browserText('[data-testid="config-error"]');
    assert.ok(
      capError.includes("defaults.vpnTunnelCap must be an integer between 2 and 64"),
      `the VPN tunnel cap refusal did not name its range: ${capError}`,
    );
    await ab(["find", "testid", "config-default-vpn-tunnel-cap-cancel", "click"]);
    await browserWaitFn(
      `document.querySelector('[data-testid="config-error"]') === null`,
      10_000,
      "cancelling the invalid VPN tunnel cap did not clear its banner",
    );
    await ab(["find", "testid", "config-default-vpn-tunnel-cap-edit", "click"]);
    await browserWait(
      '[data-testid="config-default-vpn-tunnel-cap"]',
      "the VPN tunnel cap row did not reopen for its valid save",
      10_000,
    );
    await fillInput('[data-testid="config-default-vpn-tunnel-cap"]', "16");
    await ab(["focus", '[data-testid="config-default-vpn-tunnel-cap"]']);
    await ab(["press", "Enter"]);
    await ab(["find", "testid", "config-default-vpn-tunnel-cap-save", "click"]);
    await browserWait(
      '[data-testid="config-default-vpn-tunnel-cap-edit"]',
      "saving a valid VPN tunnel cap did not close its row",
      20_000,
    );

    await ab(["find", "testid", "config-default-auto-spawn-enabled-edit", "click"]);
    await browserWait(
      '[data-testid="config-default-auto-spawn-enabled"] input',
      "the Auto-spawn enabled row did not open for editing",
      10_000,
    );
    await ab([
      "eval",
      "document.querySelector('[data-testid=\"config-default-auto-spawn-enabled\"] input').click()",
    ]);
    await browserWaitFn(
      `document.querySelector('[data-testid="config-default-auto-spawn-enabled"] input')?.checked === false`,
      10_000,
      "the Auto-spawn switch did not turn off",
    );
    await ab(["find", "testid", "config-default-auto-spawn-enabled-save", "click"]);
    await browserWait(
      '[data-testid="config-default-auto-spawn-enabled-edit"]',
      "saving Auto-spawn enabled did not close its row",
      20_000,
    );
    await ab(["find", "testid", "config-default-auto-spawn-enabled-edit", "click"]);
    await browserWait(
      '[data-testid="config-default-auto-spawn-enabled"] input',
      "the Auto-spawn enabled row did not reopen after its save",
      10_000,
    );
    await browserWaitFn(
      `document.querySelector('[data-testid="config-default-auto-spawn-enabled"] input')?.checked === false`,
      10_000,
      "the saved Auto-spawn disabled state did not survive",
    );
    await ab(["find", "testid", "config-default-auto-spawn-enabled-cancel", "click"]);
    await browserWait(
      '[data-testid="config-default-auto-spawn-enabled-edit"]',
      "the Auto-spawn enabled row did not collapse on Cancel",
      10_000,
    );
    stamp("new config defaults validate, save and keep their values", newSettingsStart);

    // Permanent removal: the dialog and toast describe Runner stop and workflow
    // cancellation, the row disappears from Config and Slots, and add-slot can
    // bring it back without a reload.
    const removalStart = Date.now();
    await ab(["find", "role", "button", "click", "--name", "Inventory"]);
    await browserWait(
      '[data-testid="config-remove-slot-9"]',
      "the added slot-9 row did not render for the removal check",
      20_000,
    );
    await ab(["find", "testid", "config-remove-slot-9", "click"]);
    await browserWait(
      '[data-testid="confirm-remove-slot"]',
      "the removal confirmation dialog did not open",
      10_000,
    );
    const dialogText = await browserText('[data-testid="confirm-remove-slot"]');
    for (const expected of [
      "permanently removes it from inventory",
      "Snapshot row disappears",
      "attached Runner is stopped",
      "workflow run is cancelled",
    ]) {
      assert.ok(
        dialogText.includes(expected),
        `the removal dialog is missing ${JSON.stringify(expected)}: ${dialogText.replace(/\s+/g, " ")}`,
      );
    }
    assert.equal(dialogText.includes("stays stopped"), false);
    assert.equal(dialogText.includes("supervisor cycles"), false);
    await ab(["screenshot", CONFIG_REMOVE_SCREENSHOT]);
    assertScreenshotHasPixels(CONFIG_REMOVE_SCREENSHOT);
    await ab(["find", "role", "button", "click", "--name", "Remove slot"]);
    await browserWaitFn(
      `document.querySelector('[data-testid="config-remove-slot-9"]') === null`,
      15_000,
      "the removed slot row stayed in the Config editor",
    );
    await browserWaitFn(
      `document.body.innerText.includes("slot-9 removed permanently") && document.body.innerText.includes("workflow run is cancelled")`,
      10_000,
      "the permanent removal toast did not render",
    );
    await ab(["find", "testid", "destination-slots", "click"]);
    await browserWait(
      `[data-testid="slot-row-${SLOT}"]`,
      "the Slots destination did not return after slot removal",
      20_000,
    );
    assert.equal(
      (await ab(["get", "count", '[data-testid="slot-row-slot-9"]'])).trim(),
      "0",
      "the removed slot row stayed in the Slots table",
    );
    await ab(["find", "testid", "destination-config", "click"]);
    await browserWait(
      '[data-testid="config-add-slot"]',
      "the Config destination did not return after removal",
      20_000,
    );
    await ab(["find", "role", "button", "click", "--name", "Inventory"]);
    await browserWait(
      '[data-testid="config-slot-input"]',
      "the Inventory panel did not render for the add-back check",
      20_000,
    );
    await fillInput('[data-testid="config-slot-input"]', "slot-9");
    await ab(["find", "testid", "config-add-slot", "click"]);
    await browserWait(
      '[data-testid="config-remove-slot-9"]',
      "adding slot-9 back did not restore its Config row",
      20_000,
    );
    await ab(["find", "testid", "destination-slots", "click"]);
    await browserWait(
      '[data-testid="slot-row-slot-9"]',
      "the re-added slot-9 row did not return to Slots",
      20_000,
    );
    stamp("slot removal wording, disappearance and add back", removalStart);
  }
  }

  async function stepDrawer(): Promise<void> {
  // Narrow width: every destination is reachable from the drawer, which has to
  // be reopened for each one. The drawer's own toggle is an existing Astryx
  // control with an accessible name ("Open navigation").
  const drawerStart = Date.now();
  await ab(["find", "testid", "destination-slots", "click"]);
  await browserWait(
    `[data-testid="slot-row-${SLOT}"]`,
    "the Slots destination did not come back before the phone check",
    20_000,
  );
  await ab(["set", "viewport", "390", "844"]);
  await browserWait(
    '[data-testid="mobile-nav-toggle"]',
    "the narrow-width navigation toggle did not render",
    20_000,
  );
  await browserWait(
    `[data-testid="slot-row-${SLOT}"]`,
    "the slot table did not render at phone width",
    20_000,
  );
  await ab(["screenshot", SLOTS_NARROW_SCREENSHOT]);
  assertScreenshotHasPixels(SLOTS_NARROW_SCREENSHOT);
  const openDrawer = async (): Promise<void> => {
    await ab(["find", "testid", "mobile-nav-toggle", "click"]);
    await browserWaitFn(
      `document.querySelector('dialog[aria-label="${DRAWER_LABEL}"]')?.open === true`,
      10_000,
      "the navigation drawer did not open",
    );
    await browserWaitFn(
      `(() => {
        const drawer = document.querySelector('dialog[aria-label="${DRAWER_LABEL}"]');
        if (drawer === null || drawer.open !== true) return false;
        return drawer
          .getAnimations({ subtree: true })
          .every(animation => animation.playState === "finished");
      })()`,
      10_000,
      "the navigation drawer did not finish sliding in",
    );
  };
  const closeDrawer = async (): Promise<void> => {
    await ab(["press", "Escape"]);
    await browserWaitFn(
      `document.querySelector('dialog[aria-label="${DRAWER_LABEL}"]')?.open !== true`,
      10_000,
      "the navigation drawer did not close",
    );
  };

  const narrowDestinations = [
    {
      destination: "slots",
      marker: `[data-testid="slot-row-${SLOT}"]`,
      label: "Slots",
    },
    {
      destination: "exits",
      marker: '[data-testid^="exit-row-"]',
      label: "Exits",
    },
    {
      destination: "config",
      marker: '[data-testid="config-default-hold-minutes-edit"]',
      label: "Config",
      section: "Defaults",
    },
  ] as const;

  for (const entry of narrowDestinations) {
    await openDrawer();
    // The drawer's slide-in has finished; give the layer a beat to release its
    // press handling before the destination press.
    await delay(300);
    if (entry.destination === "slots") {
      // Capture the drawer while it is fully open; a destination press starts
      // its close.
      await ab(["screenshot", ACCEPTANCE_DRAWER_SCREENSHOT]);
      assertScreenshotHasPixels(ACCEPTANCE_DRAWER_SCREENSHOT);
    }
    // Two SideNav instances exist at narrow width (the inline rail and the
    // drawer); scope the press to the open drawer so the inert rail is not hit.
    await ab([
      "click",
      `dialog[aria-label="${DRAWER_LABEL}"] [data-testid="destination-${entry.destination}"]`,
    ]);
    await closeDrawer();
    if ("section" in entry) {
      await ab(["find", "role", "button", "click", "--name", entry.section]);
    }
    await browserWait(
      entry.marker,
      `the narrow-width ${entry.label} destination did not render`,
      20_000,
    );
    if (entry.destination === "exits") {
      // The compact table keeps Exit and Status from the defaults; it must
      // not fall back to a sideways-scrolling row on a phone.
      await ab(["screenshot", EXITS_NARROW_SCREENSHOT]);
      assertScreenshotHasPixels(EXITS_NARROW_SCREENSHOT);
      const exitFit = JSON.parse(
        JSON.parse(
          await ab([
            "eval",
            `JSON.stringify((() => {
              const table = document.querySelector('table[aria-label="Exits"]');
              if (!table) return {ok: false, why: 'exit table missing'};
              return {ok: table.scrollWidth <= table.clientWidth + 1, scrollWidth: table.scrollWidth, clientWidth: table.clientWidth};
            })())`,
          ]),
        ) as string,
      ) as { ok: boolean; why?: string };
      assert.ok(
        exitFit.ok,
        `the 390-wide exit table scrolls sideways: ${JSON.stringify(exitFit)}`,
      );
    }
    if (entry.destination === "config") {
      // Expand a row so the phone capture shows the row's own Save/Cancel and
      // prove the Config page does not scroll sideways.
      await ab(["find", "testid", "config-default-hold-minutes-edit", "click"]);
      await browserWait(
        '[data-testid="config-default-hold-minutes-save"]',
        "the Hold minutes row did not open at phone width",
        10_000,
      );
      await ab(["screenshot", CONFIG_NARROW_SCREENSHOT]);
      assertScreenshotHasPixels(CONFIG_NARROW_SCREENSHOT);
      const configFit = JSON.parse(
        JSON.parse(
          await ab([
            "eval",
            `JSON.stringify((() => {
              const field = document.querySelector('[data-testid="config-default-hold-minutes"]');
              const region = field?.closest('[role="main"]') ?? document.querySelector('[role="main"]');
              if (!region) return {ok: false, why: 'config content region missing'};
              return {ok: region.scrollWidth <= region.clientWidth + 1, scrollWidth: region.scrollWidth, clientWidth: region.clientWidth};
            })())`,
          ]),
        ) as string,
      ) as { ok: boolean; why?: string; scrollWidth?: number; clientWidth?: number };
      assert.ok(
        configFit.ok,
        `the 390-wide config page scrolls sideways: ${JSON.stringify(configFit)}`,
      );
    }
  }
  stamp("narrow drawer reaches every destination", drawerStart);
  }

  async function stepLeaseErrors(): Promise<void> {
  // A token too long for the SOCKS5 password field is refused and counted, not
  // issued. The count is a diagnostic beside the leased total, and a zero count
  // is not rendered at all.
  if (!production) {
    const errorCountStart = Date.now();
    await ab(["set", "viewport", "1280", "900"]);
    await ab(["find", "testid", "destination-exits", "click"]);
    await browserWait(
      '[data-testid="exit-slot-filter"]',
      "the Exits destination did not render before the Lease error check",
      20_000,
    );
    // The full run reaches here with the seeded runner already closed by
    // slot-commands; a standalone lease-errors run must close it first, or
    // the reconnect socket is refused. No-op in the full run.
    runner?.close();
    runner = null;
    await reconnectRunner();
    // Hold the healthy Exit first, so the overlong one is the only supply the
    // next demand can reach and the refusal is the pass's only outcome.
    consumer?.send(JSON.stringify({ type: "demand", parallel: 1 }));
    const leasedDeadline = Date.now() + 15_000;
    while (Date.now() < leasedDeadline) {
      const snapshot = await api<SeedLeaseSnapshot>("/v1/snapshot");
      if (snapshot.counts.leased === 1) break;
      await delay(200);
    }
    await seedLeaseErrorExit();
    consumer?.send(JSON.stringify({ type: "demand", parallel: 2 }));
    await browserWait(
      '[data-testid="totals-lease-errors"]',
      "the cockpit did not show the refused Lease token",
      20_000,
    );
    assert.equal(
      (await browserText('[data-testid="totals-lease-errors"]')).trim(),
      "1",
      "the Lease error count does not match the one refused token",
    );
    assert.equal(
      (await browserText('[data-testid="totals-leased"]')).trim(),
      "1",
      "the Lease error count moved the leased total",
    );
    // Ticket 62: the seeded 220-character address wraps in its cell instead
    // of truncating: the full text fits the cell width (no sideways clip)
    // and the cell is taller than one line.
    const longAddress = `${LEASE_ERROR_EXIT.ip}:${LEASE_ERROR_EXIT.port}`;
    const wrap = JSON.parse(
      JSON.parse(
        await ab([
          "eval",
          `JSON.stringify((() => {
            const cell = document.querySelector('[data-testid="exit-address-${longAddress}"]');
            if (cell === null) return { ok: false, why: "address cell missing" };
            const lineHeight = parseFloat(getComputedStyle(cell).lineHeight);
            return {
              ok: true,
              text: cell.textContent ?? "",
              scrollWidth: cell.scrollWidth,
              clientWidth: cell.clientWidth,
              height: cell.getBoundingClientRect().height,
              lineHeight,
            };
          })())`,
        ]),
      ) as string,
    ) as {
      ok: boolean;
      why?: string;
      text?: string;
      scrollWidth?: number;
      clientWidth?: number;
      height?: number;
      lineHeight?: number;
    };
    assert.ok(wrap.ok, `the long-address cell did not render: ${JSON.stringify(wrap)}`);
    assert.equal(
      wrap.text,
      longAddress,
      "the long-address cell does not carry the full address text",
    );
    assert.ok(
      (wrap.scrollWidth ?? 9999) <= (wrap.clientWidth ?? 0) + 1,
      `the long address clips sideways instead of wrapping: ${JSON.stringify(wrap)}`,
    );
    assert.ok(
      (wrap.height ?? 0) > (wrap.lineHeight ?? 9999) * 1.5,
      `the long address fits on one line instead of wrapping: ${JSON.stringify(wrap)}`,
    );
    stamp("the 220-character address wraps in the Exits table", errorCountStart);
    consumer?.send(JSON.stringify({ type: "demand", parallel: 0 }));
    const active = await api<SeedLeaseSnapshot>("/v1/snapshot");
    for (const lease of active.leases) {
      consumer?.send(JSON.stringify({ type: "release", id: lease.id }));
    }
    await api("/v1/unregister", {
      ip: LEASE_ERROR_EXIT.ip,
      port: LEASE_ERROR_EXIT.port,
      slot: SLOT,
    });
    stamp("a refused Lease token shows beside the leased total", errorCountStart);
  }
  }

  const stepFns: Record<StepName, () => Promise<void>> = {
    login: stepLogin,
    "hash-nav": stepHashNav,
    "slots-table": stepSlotsTable,
    "exits-table": stepExitsTable,
    "exits-lease": stepExitsLease,
    "exits-picker": stepExitsPicker,
    "exits-release": stepExitsRelease,
    "exits-fit": stepExitsFit,
    destinations: stepDestinations,
    "slot-commands": stepSlotCommands,
    config: stepConfig,
    drawer: stepDrawer,
    "lease-errors": stepLeaseErrors,
  };
  for (const name of ACTIVE_STEPS) {
    await stepFns[name]();
  }

  await assertConsoleClean();

  await ab(["set", "viewport", "1280", "900"]);
  await delay(400);
  await ab(["find", "testid", "destination-slots", "click"]);
  await browserWait(
    `[data-testid="slot-row-${SLOT}"]`,
    "the final desktop Slots view did not render",
    20_000,
  );
  await ab(["screenshot", FIX_DESKTOP_SCREENSHOT]);
  assertScreenshotHasPixels(FIX_DESKTOP_SCREENSHOT);

  return { delivered, acked, dispatched, desired: desiredRunning };
}

/**
 * Read-only production verification. Signs in through the real login form,
 * checks the Slots per-source summary and Exits source tags, optionally opens
 * a slot inspector to read held-exit labels, and never issues Pool commands or
 * clicks a Slot control button.
 */
async function driveReadOnlyBrowser(): Promise<void> {
  const loginStart = Date.now();
  await ab(["open", `${base}/`]);
  await ab(["set", "viewport", "1280", "900"]);
  browserOpened = true;
  await browserWait(
    '[data-testid="login-submit"]',
    "login screen did not render",
    60_000,
  );
  await typeToken(token);
  await ab(["find", "testid", "login-submit", "click"]);
  await browserWait(
    '[data-testid="pool-summary"]',
    "login did not reach the Slots destination",
    30_000,
  );
  assert.equal(
    (await ab(["get", "count", '[data-testid="login-submit"]'])).trim(),
    "0",
    "the login form stayed on screen after a successful sign-in",
  );
  stamp("signed in read-only", loginStart);

  const summaryStart = Date.now();
  await assertSourceSummaryRows();
  stamp("per-source summary rows render live counts and lifetime samples", summaryStart);

  const exitsStart = Date.now();
  await ab(["find", "testid", "destination-exits", "click"]);
  await browserWait(
    '[data-testid="exit-slot-filter"]',
    "the Exits destination did not render",
    20_000,
  );
  await assertProductionExitRowsAndSourceTags();
  stamp("exit source tags are valid and no source filter exists", exitsStart);

  // Open a slot row read-only only to inspect its held-exit labels; never click
  // a Slot control button.
  const inspectorStart = Date.now();
  await ab(["find", "testid", "destination-slots", "click"]);
  await browserWait(
    '[data-testid="pool-summary"]',
    "the Slots destination did not render",
    20_000,
  );
  const firstSlotRow = JSON.parse(
    JSON.parse(
      await ab([
        "eval",
        `JSON.stringify(document.querySelector('[data-testid^="slot-row-"]')?.getAttribute("data-testid") ?? null)`,
      ]),
    ) as string,
  ) as string | null;
  if (firstSlotRow !== null) {
    await ab(["find", "testid", firstSlotRow, "click"]);
    await browserWait(
      '[data-testid="slot-detail"]',
      "the slot inspector did not open read-only",
      20_000,
    );
    await browserWaitFn(
      `document.querySelector('[data-testid="slot-exits"], [data-testid="slot-exits-empty"]') !== null`,
      20_000,
      "the slot inspector did not render its held-exits section",
    );
    await assertHeldExitSourceTags();
    stamp("slot inspector held-exit source tags are valid", inspectorStart);
  }

  await assertConsoleClean();
  await cleanupBrowser();
}

/* --- cleanup ------------------------------------------------------------- */

async function cleanupBrowser(): Promise<void> {
  if (!browserOpened) return;
  await ab(["close"]).catch(() => {});
  browserOpened = false;
}

async function cleanupAll(): Promise<string[]> {
  const problems: string[] = [];
  for (const step of [...cleanups].reverse()) {
    try {
      await step.run();
    } catch (error) {
      problems.push(`${step.label}: ${(error as Error).message}`);
    }
  }

  if (runner !== null) {
    runner.close();
    runner = null;
  }

  if (autoRunner !== null) {
    autoRunner.close();
    autoRunner = null;
  }

  if (consumer !== null) {
    consumer.close();
    consumer = null;
  }

  for (const port of workerPorts) {
    if (!(await portIsFree(port))) problems.push(`port ${port} is still in use`);
  }

  if (persistDir !== null) {
    try {
      await rm(persistDir, { recursive: true, force: true });
    } catch (error) {
      problems.push(`persist dir ${persistDir}: ${(error as Error).message}`);
    }
  }

  return problems;
}

/* --- main ---------------------------------------------------------------- */

let shuttingDown = false;
for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.on(signal, () => {
    if (shuttingDown) process.exit(1);
    shuttingDown = true;
    console.error(`\ncockpit scenario interrupted (${signal}); cleaning up…`);
    void cleanupAll().then(problems => {
      for (const problem of problems) console.error(`cleanup: ${problem}`);
      process.exit(1);
    });
  });
}

async function main(): Promise<void> {
  if (READ_ONLY && !production) {
    throw new Error(
      "--read-only requires production: set TUXPOOL_URL and TUXPOOL_POOL_TOKEN",
    );
  }
  if (READ_ONLY && token === "") {
    throw new Error("--read-only requires TUXPOOL_POOL_TOKEN");
  }
  const startedAt = Date.now();
  const mode = production
    ? READ_ONLY
      ? "production read-only"
      : "production"
    : "local";
  console.log(
    `cockpit scenario: ${mode} ${base || "(worker not started yet)"}`,
  );
  console.log(`slot: ${SLOT}`);
  console.log(`steps: ${READ_ONLY ? "read-only verification" : ACTIVE_STEPS.join(", ")}`);

  if (READ_ONLY) {
    await driveReadOnlyBrowser();
    const elapsed = ((Date.now() - startedAt) / 1000).toFixed(1);
    console.log(
      `\ncockpit scenario passed (production read-only, ${elapsed}s)`,
    );
    console.log(`  base        ${base}`);
    const problems = await cleanupAll();
    if (problems.length > 0) {
      throw new Error(`cleanup did not finish:\n  ${problems.join("\n  ")}`);
    }
    return;
  }

  if (production) {
    assert.ok(base !== "", "TUXPOOL_URL is empty");
    assert.ok(token !== "", "TUXPOOL_POOL_TOKEN is required when TUXPOOL_URL is set");
  } else {
    console.log("building the cockpit…");
    await run("npm", ["run", "web:build"]);
    const cacheParent = path.join(os.homedir(), ".cache");
    mkdirSync(cacheParent, { recursive: true });
    persistDir = await mkdtemp(path.join(cacheParent, "tuxpool-scenario-"));
    const stubBase = await startStub();
    await startWrangler(stubBase);
    // Registered after the worker so cleanup closes the browser first, then the
    // worker, then the stub.
    cleanups.push({
      label: "browser session",
      run: cleanupBrowser,
    });
    const seedStart = Date.now();
    await seedPool();
    stamp("seed pool and runner", seedStart);
    const leaseSeedStart = Date.now();
    await seedLease();
    stamp("consumer holds the root exit", leaseSeedStart);
  }

  const outcome = await driveBrowser();

  const elapsed = ((Date.now() - startedAt) / 1000).toFixed(1);
  console.log(
    `\ncockpit scenario passed (${production ? "production" : "local"}, ${elapsed}s)`,
  );
  console.log(`  base        ${base}`);
  console.log(`  delivered   ${outcome.delivered}`);
  console.log(`  acked       ${outcome.acked}`);
  console.log(`  dispatched  ${outcome.dispatched}`);
  console.log(`  desired     ${outcome.desired}`);
  console.log(`  screenshot  ${SCREENSHOT}`);

  const problems = await cleanupAll();
  if (problems.length > 0) {
    throw new Error(`cleanup did not finish:\n  ${problems.join("\n  ")}`);
  }
}

main()
  .then(() => {
    process.exitCode = 0;
  })
  .catch(async error => {
    console.error(`\ncockpit scenario failed: ${redact((error as Error).message)}`);
    if (browserOpened) {
      const failureShot = SCREENSHOT.replace(/\.png$/, "-failure.png");
      await ab(["screenshot", failureShot]).catch(() => {});
      const diagnostics = await ab([
        "eval",
        "JSON.stringify({url: location.href, title: document.title, ready: document.readyState, body: (document.body?.innerText ?? '').slice(0, 300)})",
      ]).catch(error => `unavailable: ${(error as Error).message}`);
      console.error(`browser state: ${diagnostics.trim()}`);
      const consoleLog = await ab(["console"]).catch(() => "(unavailable)");
      console.error(`browser console:\n${tail(consoleLog, 2_000)}`);
    }
    if (wranglerLog.trim() !== "") {
      console.error(`\nwrangler log tail:\n${tail(wranglerLog)}`);
    }
    await cleanupBrowser().catch(() => {});
    const problems = await cleanupAll();
    for (const problem of problems) console.error(`cleanup: ${problem}`);
    process.exitCode = 1;
  });
