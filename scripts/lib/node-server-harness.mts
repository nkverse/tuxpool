/**
 * Shared process and HTTP harness for the Node server verification scripts.
 *
 * Every script that spawns `src/node/main.ts` goes through
 * `startNodeServerProcess`, which strips inherited protected Pool, Runner,
 * Docker, GitHub and secret env names before applying the script's explicit
 * environment. A check can never inherit a live launcher selection, Docker
 * socket or credential from the operator shell by accident.
 */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import net from "node:net";

const DEFAULT_HEALTH_TIMEOUT_MS = 30_000;
const DEFAULT_LOG_LIMIT = 200_000;

export interface RunningServer {
  readonly child: ChildProcess;
  readonly base: string;
  readonly port: number;
  log(): string;
  stop(): Promise<void>;
}

export const delay = (ms: number): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, ms));

export function tail(value: string, max = 4_000): string {
  const text = value.trim();
  return text.length <= max ? text : `…${text.slice(-max)}`;
}

export function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const probe = net.createServer();
    probe.once("error", reject);
    probe.listen(0, "127.0.0.1", () => {
      const address = probe.address();
      if (address === null || typeof address === "string") {
        probe.close(() => reject(new Error("could not allocate a port")));
        return;
      }
      const port = address.port;
      probe.close((error) => (error ? reject(error) : resolve(port)));
    });
  });
}

export function waitForExit(child: ChildProcess, ms: number): Promise<boolean> {
  return new Promise((resolve) => {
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

/** Stop a child with the script's SIGINT, SIGTERM, then SIGKILL escalation. */
async function stopProcess(
  child: ChildProcess,
  timeoutMs: number | null = null,
): Promise<void> {
  if (child.exitCode !== null || child.signalCode !== null) return;
  child.kill("SIGINT");
  if (await waitForExit(child, timeoutMs ?? 20_000)) return;
  child.kill("SIGTERM");
  if (await waitForExit(child, timeoutMs ?? 5_000)) return;
  child.kill("SIGKILL");
  await waitForExit(child, timeoutMs ?? 5_000);
}

export async function waitFor<T>(
  label: string,
  check: () => Promise<T | null | false | undefined> | T | null | false | undefined,
  timeoutMs = 20_000,
  intervalMs = 150,
): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  let last: unknown = null;
  while (Date.now() < deadline) {
    last = await check();
    if (last !== null && last !== undefined && last !== false) return last as T;
    await delay(intervalMs);
  }
  throw new Error(`${label} did not happen within ${timeoutMs}ms (last=${String(last)})`);
}

const PROTECTED_ENV =
  /^(TUXPOOL_|TUXLER_|DOCKER_|GITHUB_|POOL_|LEASE_SECRET$|TICKET_SECRET$|CONSUMER_TOKEN$|EXIT_PROBE_INTERVAL_MS$)/;

/**
 * Inherited environment with protected names removed, then explicit overrides
 * applied. The overrides may intentionally set protected names for a check.
 */
export function cleanInheritedEnv(
  extra: Record<string, string | undefined> = {},
  base: NodeJS.ProcessEnv = process.env,
): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const [key, value] of Object.entries(base)) {
    if (value === undefined) continue;
    if (PROTECTED_ENV.test(key)) continue;
    env[key] = value;
  }
  for (const [key, value] of Object.entries(extra)) {
    if (value === undefined) delete env[key];
    else env[key] = value;
  }
  return env;
}

export interface JsonRequestOptions {
  token?: string;
  body?: unknown;
  method?: string;
  expected?: number | number[];
  headers?: Record<string, string>;
}

/** Authenticated JSON request with a named status assertion and log-safe errors. */
export async function requestJson<T>(
  base: string,
  route: string,
  options: JsonRequestOptions = {},
): Promise<T> {
  const method = options.method ?? (options.body === undefined ? "GET" : "POST");
  const response = await fetch(`${base}${route}`, {
    method,
    headers: {
      ...(options.token === undefined ? {} : { authorization: `Bearer ${options.token}` }),
      ...(options.body === undefined ? {} : { "content-type": "application/json" }),
      ...(options.headers ?? {}),
    },
    ...(options.body === undefined ? {} : { body: JSON.stringify(options.body) }),
  });
  const text = await response.text();
  const expected = options.expected ?? 200;
  const allowed = Array.isArray(expected) ? expected : [expected];
  assert.ok(
    allowed.includes(response.status),
    `${route} returned ${response.status}, expected ${allowed.join(" or ")}: ${tail(text, 300)}`,
  );
  return (text === "" ? null : JSON.parse(text)) as T;
}

type NodeServerEnv =
  | Record<string, string | undefined>
  | ((base: string, port: number) => Record<string, string | undefined>);

export interface StartNodeServerProcessOptions {
  root: string;
  serverEntry: string;
  dataDir: string;
  label: string;
  env: NodeServerEnv;
  healthTimeoutMs?: number;
  healthIntervalMs?: number;
  logLimit?: number;
  onSpawn?: (running: RunningServer) => void;
}

/**
 * Spawn `src/node/main.ts` on a free loopback port with a cleaned environment,
 * wait for `/health`, and return a handle whose `stop()` escalates signals.
 */
export async function startNodeServerProcess(
  options: StartNodeServerProcessOptions,
): Promise<RunningServer> {
  const port = await freePort();
  const base = `http://127.0.0.1:${port}`;
  const logLimit = options.logLimit ?? DEFAULT_LOG_LIMIT;
  let log = "";
  const append = (chunk: unknown): void => {
    log += String(chunk);
    if (log.length > logLimit) log = log.slice(-logLimit);
  };
  const explicit = typeof options.env === "function" ? options.env(base, port) : options.env;
  const env = cleanInheritedEnv({
    ...explicit,
    TUXPOOL_BIND_HOST: "127.0.0.1",
    TUXPOOL_BIND_PORT: String(port),
    TUXPOOL_DATA_DIR: options.dataDir,
  });
  const child = spawn(process.execPath, ["--import", "tsx", options.serverEntry], {
    cwd: options.root,
    stdio: ["ignore", "pipe", "pipe"],
    env,
  });
  child.stdout?.on("data", append);
  child.stderr?.on("data", append);
  const spawnErrors: Error[] = [];
  child.on("error", (error) => {
    spawnErrors.push(error);
    append(`\n${error.message}`);
  });
  const stop = async (): Promise<void> => {
    await stopProcess(child);
  };
  const running: RunningServer = {
    child,
    base,
    port,
    log: () => log,
    stop,
  };
  options.onSpawn?.(running);

  const timeoutMs = options.healthTimeoutMs ?? DEFAULT_HEALTH_TIMEOUT_MS;
  const intervalMs = options.healthIntervalMs ?? 150;
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const spawnFailure = spawnErrors[0];
    if (spawnFailure !== undefined) {
      throw new Error(`${options.label} could not start Node server: ${spawnFailure.message}`);
    }
    if (child.exitCode !== null || child.signalCode !== null) {
      throw new Error(
        `${options.label} Node server exited (${child.exitCode ?? child.signalCode}) before becoming healthy\n${tail(log)}`,
      );
    }
    try {
      const response = await fetch(`${base}/health`, {
        signal: AbortSignal.timeout(1_500),
      });
      const health = (await response.json()) as { ok?: unknown };
      if (response.ok && health.ok === true) return running;
    } catch {
      // Not up yet.
    }
    await delay(intervalMs);
  }
  await stop();
  throw new Error(
    `${options.label} Node server did not become healthy at ${base}\n${tail(log)}`,
  );
}
