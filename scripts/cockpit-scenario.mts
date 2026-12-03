/**
 * Cockpit browser scenario.
 *
 *   npm run e2e:browser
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
 * Assertions are made only through what the browser can see: the login form,
 * the slot and exit tables, the per-slot command status, and the desired-state
 * cell. Any page error, console error, missing ack or missing row fails the run
 * with a non-zero exit.
 */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import { mkdirSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import http from "node:http";
import net from "node:net";
import os from "node:os";
import path from "node:path";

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
const FOCUS_SCREENSHOT = path.join(NOTES_SCREENS, "05-inspector-focus.png");
const RUN_ID = "scenario-run";
const EXIT = {
  ip: "198.51.100.10",
  port: 31_001,
  country: "US",
  city: "Ashburn",
  bucket: "203.0.113.7",
  live: true,
};
const ACK_RESULT = "stopped by scenario";
const ACK_DELAY_MS = 1_500;
const ACK_TIMEOUT_MS = production ? 45_000 : 15_000;
const DISPATCH_TIMEOUT_MS = 30_000;

let base = production ? (process.env.TUXPOOL_URL ?? "").replace(/\/+$/, "") : "";
let token = production ? (process.env.TUXPOOL_POOL_TOKEN ?? "") : crypto.randomUUID();

/* --- run state ----------------------------------------------------------- */

let browserOpened = false;
let wrangler: ChildProcess | null = null;
let wranglerExit: { code: number | null; signal: string | null } | null = null;
let wranglerLog = "";
let stubDispatches = 0;
let runner: WebSocket | null = null;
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

/* --- HTTP helpers -------------------------------------------------------- */

async function api<T>(route: string, body?: unknown): Promise<T> {
  const response = await fetch(`${base}${route}`, {
    method: body === undefined ? "GET" : "POST",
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
  const server = http.createServer((request, response) => {
    const dispatch =
      request.method === "POST" &&
      /^\/repos\/[^/]+\/[^/]+\/actions\/workflows\/[^/]+\/dispatches$/.test(
        request.url ?? "",
      );
    if (dispatch) stubDispatches += 1;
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
      "GITHUB_REPO:pilotxstudioinc/tuxpool",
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
  slots: { slot: string; phase: string; connected: boolean; desired: string }[];
  exits: { ip: string; port: number }[];
}

async function seedPool(): Promise<void> {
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
      },
    }),
  );

  await api("/v1/register", {
    record: { ...EXIT, slot: SLOT, firstSeen: Date.now(), lastSeen: Date.now() },
  });

  // The socket report and the HTTP register reach the same Durable Object; wait
  // until the snapshot the browser will read already has the seeded row.
  const deadline = Date.now() + 15_000;
  while (Date.now() < deadline) {
    const snapshot = await api<SeedSnapshot>("/v1/snapshot");
    const slot = snapshot.slots.find(entry => entry.slot === SLOT);
    const exit = snapshot.exits.find(
      entry => entry.ip === EXIT.ip && entry.port === EXIT.port,
    );
    if (slot?.connected === true && slot.phase === "holding" && exit !== undefined) {
      return;
    }
    await delay(200);
  }
  throw new Error(`seeded slot ${SLOT} and exit ${EXIT.ip}:${EXIT.port} did not appear`);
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

interface BrowserOutcome {
  delivered: string;
  acked: string;
  dispatched: string;
  desired: string;
}

async function driveBrowser(): Promise<BrowserOutcome> {
  mkdirSync(path.dirname(SCREENSHOT), { recursive: true });
  mkdirSync(NOTES_SCREENS, { recursive: true });

  // A named session keeps this run out of every other browser on the machine;
  // the name is unique per run, so there is no stale session to close first.
  await ab(["open", `${base}/`]);
  await ab(["set", "viewport", "1280", "900"]);
  browserOpened = true;
  await browserWait(
    '[data-testid="login-submit"]',
    "login screen did not render",
    60_000,
  );

  const loginStart = Date.now();
  await typeToken(token);
  await ab(["find", "testid", "login-submit", "click"]);
  await browserWait(
    `[data-testid="slot-row-${SLOT}"]`,
    `slot table did not render a row for ${SLOT}`,
    30_000,
  );
  stamp("log in", loginStart);

  // Live slot data: the seeded runner's phase, bucket and allowance.
  const tablesStart = Date.now();
  const slotRow = await browserText(`[data-testid="slot-row-${SLOT}"]`);
  for (const expected of [SLOT, "holding", EXIT.bucket, "50"]) {
    assert.ok(
      slotRow.includes(expected),
      `slot row for ${SLOT} does not show live data ${JSON.stringify(expected)}: ${slotRow.replace(/\s+/g, " ")}`,
    );
  }

  await ab(["find", "testid", "destination-exits", "click"]);
  if (production) {
    // Production inventory is whatever the pool holds; require at least one.
    await browserWait(
      '[data-testid^="exit-row-"]',
      "exit table rendered no rows",
      20_000,
    );
    const count = Number((await ab(["get", "count", '[data-testid^="exit-row-"]'])).trim());
    assert.ok(count > 0, "the exit table rendered no rows");
  } else {
    await browserWait(
      `[data-testid="exit-row-${EXIT.ip}:${EXIT.port}"]`,
      `exit table did not render the seeded row ${EXIT.ip}:${EXIT.port}`,
      30_000,
    );
    const exitRow = await browserText(
      `[data-testid="exit-row-${EXIT.ip}:${EXIT.port}"]`,
    );
    for (const expected of [`${EXIT.ip}:${EXIT.port}`, EXIT.city, EXIT.country, "leasable"]) {
      assert.ok(
        exitRow.includes(expected),
        `exit row does not show live data ${JSON.stringify(expected)}: ${exitRow.replace(/\s+/g, " ")}`,
      );
    }
  }
  // Every destination is one click from the rail.
  await ab(["find", "testid", "destination-commands", "click"]);
  await browserWait(
    '[data-testid="command-status"], [data-testid="commands-empty"]',
    "the Commands destination did not render",
    20_000,
  );
  await ab(["find", "testid", "destination-config", "click"]);
  await browserWait(
    '[data-testid="config-save"]',
    "the Config destination did not render",
    20_000,
  );
  await ab(["find", "testid", "destination-slots", "click"]);
  await browserWait(
    `[data-testid="slot-row-${SLOT}"]`,
    `the Slots destination did not come back to ${SLOT}`,
    20_000,
  );
  stamp("slot and exit tables render live data", tablesStart);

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
  stamp("open slot inspector", inspectorStart);

  // Row actions are quiet until the row is hovered or keyboard-focused. Prove
  // focus alone reveals them, then capture hover and the compact inspector.
  const revealStart = Date.now();
  const rowSelector = `[data-testid="slot-row-${SLOT}"]`;
  const rowActions = `[data-testid="row-actions-${SLOT}"]`;
  const rowActionsOpacity = `Number(getComputedStyle(document.querySelector('${rowActions}')).opacity)`;
  await ab(["eval", "document.activeElement?.blur()"]);
  await ab(["mouse", "move", "4", "4"]);
  await browserWaitFn(
    `${rowActionsOpacity} < 0.5`,
    5_000,
    "row actions were permanently visible before focus",
  );
  await ab(["focus", rowSelector]);
  await browserWaitFn(
    `${rowActionsOpacity} > 0.5`,
    5_000,
    "keyboard focus did not reveal the row actions",
  );
  await ab(["screenshot", FOCUS_SCREENSHOT]);
  await ab(["eval", "document.activeElement?.blur()"]);
  await ab(["mouse", "move", "4", "4"]);
  await browserWaitFn(
    `${rowActionsOpacity} < 0.5`,
    5_000,
    "row actions stayed visible after focus left the row",
  );
  await ab(["hover", rowSelector]);
  await browserWaitFn(
    `${rowActionsOpacity} > 0.5`,
    5_000,
    "hover did not reveal the row actions",
  );
  await ab(["screenshot", DESKTOP_SCREENSHOT]);
  stamp("row actions reveal on hover and focus", revealStart);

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

  const statusSelector = `[data-testid="command-status-${SLOT}"]`;
  await browserWaitFn(
    `document.querySelector('${statusSelector}')?.textContent?.includes('delivered') === true`,
    15_000,
    `stop ${SLOT} never showed delivered`,
  );
  const delivered = await browserText(statusSelector);
  assert.match(delivered, /delivered/, `stop status was not delivered: ${delivered}`);

  await browserWaitFn(
    `document.querySelector('${statusSelector}')?.textContent?.includes('acked') === true`,
    ACK_TIMEOUT_MS,
    `stop ${SLOT} never showed an ack`,
  );
  const acked = await browserText(statusSelector);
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
  await ab(["find", "testid", "confirm-start", "click"]);

  await browserWaitFn(
    `document.querySelector('${statusSelector}')?.textContent?.includes('workflow dispatched') === true`,
    DISPATCH_TIMEOUT_MS,
    `start ${SLOT} never showed a dispatched result`,
  );
  const dispatched = await browserText(statusSelector);
  assert.match(dispatched, /workflow dispatched/, `start result: ${dispatched}`);
  if (!production) {
    assert.ok(stubDispatches > 0, "the GitHub stub received no dispatch");
  }

  await browserWaitFn(
    `document.querySelector('[data-testid="desired-${SLOT}"]')?.textContent?.trim().toLowerCase() === 'running'`,
    15_000,
    `desired state for ${SLOT} did not read running after start`,
  );
  const desiredRunning = await browserText(`[data-testid="desired-${SLOT}"]`);
  assert.equal(desiredRunning.toLowerCase(), "running");
  const inspectorText = await browserText('[data-testid="slot-detail"]');
  for (const expected of [
    "Recent commands",
    "stop",
    "acked",
    "stopped by scenario",
    "start",
    "workflow dispatched",
  ]) {
    assert.ok(
      inspectorText.includes(expected),
      `the inspector's recent commands are missing ${JSON.stringify(expected)}: ${inspectorText.replace(/\s+/g, " ")}`,
    );
  }
  stamp("start dispatched, desired running, commands listed", startStart);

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

  // A row shortcut opens the inspector already armed with that action.
  const rowActionStart = Date.now();
  await ab(["find", "testid", "destination-slots", "click"]);
  await browserWait(
    '[data-testid="slot-row-slot-1"]',
    "the Slots destination did not return",
    20_000,
  );
  await ab(["hover", '[data-testid="slot-row-slot-1"]']);
  await ab(["find", "testid", "row-start-slot-1", "click"]);
  await browserWait(
    '[data-testid="confirm-start"]',
    "the row start shortcut did not arm the inspector's start popover",
    20_000,
  );
  await ab(["find", "role", "button", "click", "--name", "Cancel"]);
  stamp("row shortcut arms the inspector", rowActionStart);

  await assertConsoleClean();

  return { delivered, acked, dispatched, desired: desiredRunning };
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
  const startedAt = Date.now();
  console.log(
    `cockpit scenario: ${production ? "production" : "local"} ${
      base || "(worker not started yet)"
    }`,
  );
  console.log(`slot: ${SLOT}`);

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
