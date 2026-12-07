/**
 * Is an exit a runner is holding dialable from the operator's machine, and does
 * traffic through it egress from the exit's own address?
 *
 *   npm run probe:exit-dial
 *
 * The npm script loads `.env`, so `TUXPOOL_POOL_URL` and `TUXPOOL_POOL_TOKEN`
 * arrive from there. The probe reads `GET /v1/snapshot` (the pool token as a
 * bearer credential) and picks one exit that is `live` and carries `relayHost`,
 * `port` and a `via` chain. It dials that lineage root-first with `dialThrough`
 * and asks `EXIT_PROBE_URL` (default `http://ipwho.is/`) for the caller's address
 * through the tunnel, then compares the answer with the exit's registered
 * address and with this machine's own public address.
 *
 * The pass condition is deliberately two-sided: an echo of the exit's address
 * alone would also pass if the machine's own address happened to equal it, and an
 * echo of the machine's address is the leak this probe exists to rule out.
 *
 * The token is never printed, and with nothing live the probe refuses by name
 * rather than opening a tunnel to nothing. Exit codes: 0 pass, 2 cannot start
 * (credentials, snapshot read, probe endpoint, own address), 3 no live exit,
 * 4 the tunnel opened but the echo was not the exit's.
 */
import { dialThrough, defaultProbe, parseProbeEndpoint } from "../src/tree.ts";
import { judgeEcho, selectDialableExit, type DialableExit } from "../src/pool/exit-dial.ts";

/** A snapshot read must not hold the probe open. */
const SNAPSHOT_TIMEOUT_MS = 15_000;
/** How long the tunneled request may take before it is a dead exit. */
const PROBE_TIMEOUT_MS = 20_000;
/** The direct lookup is only a comparison, so it gets less time than the probe. */
const DIRECT_TIMEOUT_MS = 10_000;

const DEFAULT_PROBE_URL = "http://ipwho.is/";
/** Over HTTPS, because this one is not tunnelled and needs no raw-TCP client. */
const DEFAULT_DIRECT_URL = "https://ipwho.is/";

const EXIT_CANNOT_START = 2;
const EXIT_NO_LIVE_EXIT = 3;
const EXIT_PROBE_FAILED = 4;

function describe(error: unknown): string {
  if (error instanceof Error) return error.message;
  return String(error);
}

/** The transport code only: a fetch error can carry the URL, which is safe here
 * but noisy, and a body from the pool is never worth echoing. */
function transportCode(error: unknown): string {
  const cause =
    error !== null && typeof error === "object" && "cause" in error
      ? (error as { cause?: { code?: unknown } }).cause
      : undefined;
  return typeof cause?.code === "string" ? cause.code : describe(error);
}

async function readSnapshot(poolUrl: string, token: string): Promise<unknown> {
  const endpoint = new URL("/v1/snapshot", poolUrl);
  let response: Response;
  try {
    response = await fetch(endpoint, {
      headers: { authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(SNAPSHOT_TIMEOUT_MS),
    });
  } catch (error) {
    throw new Error(`snapshot-unreadable: ${transportCode(error)}`);
  }
  if (response.status === 401) throw new Error("snapshot-unreadable: the pool token was refused (HTTP 401)");
  if (!response.ok) throw new Error(`snapshot-unreadable: HTTP ${response.status}`);
  try {
    return (await response.json()) as unknown;
  } catch {
    throw new Error("snapshot-unreadable: the body was not JSON");
  }
}

/** This machine's own public address, from an endpoint reached directly. */
async function readOwnAddress(): Promise<string> {
  let response: Response;
  try {
    response = await fetch(process.env.TUXPOOL_DIRECT_URL ?? DEFAULT_DIRECT_URL, {
      signal: AbortSignal.timeout(DIRECT_TIMEOUT_MS),
    });
  } catch (error) {
    throw new Error(`own-address-unavailable: ${transportCode(error)}`);
  }
  if (!response.ok) throw new Error(`own-address-unavailable: HTTP ${response.status}`);
  let body: unknown;
  try {
    body = (await response.json()) as unknown;
  } catch {
    throw new Error("own-address-unavailable: the body was not JSON");
  }
  const ip = (body as { ip?: unknown } | null)?.ip;
  if (typeof ip !== "string" || ip === "") {
    throw new Error("own-address-unavailable: the body carried no ip");
  }
  return ip;
}

function lineage(exit: DialableExit): string {
  return exit.hops.map((hop) => `${hop.host}:${hop.port}`).join(" -> ");
}

async function main(): Promise<number> {
  const poolUrl = process.env.TUXPOOL_POOL_URL ?? "";
  const token = process.env.TUXPOOL_POOL_TOKEN ?? "";
  if (poolUrl === "" || token === "") {
    console.error("missing TUXPOOL_POOL_URL / TUXPOOL_POOL_TOKEN (the npm script loads them from .env)");
    return EXIT_CANNOT_START;
  }

  const endpoint = parseProbeEndpoint(process.env.EXIT_PROBE_URL ?? DEFAULT_PROBE_URL);
  if (endpoint === null) {
    console.error("EXIT_PROBE_URL must be an http:// URL; https:// needs a TLS client");
    return EXIT_CANNOT_START;
  }

  let snapshot: unknown;
  try {
    snapshot = await readSnapshot(poolUrl, token);
  } catch (error) {
    console.error(describe(error));
    return EXIT_CANNOT_START;
  }

  const selection = selectDialableExit(snapshot);
  if (selection.kind === "none") {
    console.error(selection.reason);
    return selection.reason.startsWith("snapshot-invalid:") ? EXIT_CANNOT_START : EXIT_NO_LIVE_EXIT;
  }
  const exit = selection.exit;
  console.log(`exit: ${exit.ip} (relay ${exit.relayHost}:${exit.port})`);
  console.log(`lineage: ${lineage(exit)}`);
  console.log(`probe: http://${endpoint.host}:${endpoint.port}${endpoint.path}`);

  let ownAddress: string;
  try {
    ownAddress = await readOwnAddress();
  } catch (error) {
    console.error(describe(error));
    return EXIT_CANNOT_START;
  }
  console.log(`own address: ${ownAddress}`);

  const started = Date.now();
  let result;
  try {
    result = await defaultProbe({
      node: exit.ip,
      ip: exit.ip,
      country: "any",
      endpoint,
      timeoutMs: PROBE_TIMEOUT_MS,
      dial: (target) => dialThrough(exit.hops, target),
    });
  } catch (error) {
    // The probe handles its own stream failures; a throw here is the machinery.
    console.error(`probe-failed: ${describe(error)}`);
    return EXIT_PROBE_FAILED;
  }
  const elapsedMs = Date.now() - started;

  const echoedIp = result.ip ?? null;
  console.log(`echoed ip: ${echoedIp ?? "(none)"}`);
  console.log(`elapsed: ${elapsedMs} ms`);

  if (result.kind !== "ok" && result.kind !== "mismatch") {
    console.error(`probe-${result.kind}: ${result.detail ?? "no detail"}`);
    return EXIT_PROBE_FAILED;
  }

  const verdict = judgeEcho({ echoedIp, exitIp: exit.ip, laptopIp: ownAddress });
  if (!verdict.passed) {
    console.error(verdict.reason);
    return EXIT_PROBE_FAILED;
  }

  console.log(
    `PASS: ${exit.relayHost}:${exit.port} egressed ${echoedIp} in ${elapsedMs} ms, ` +
      `not this machine's ${ownAddress}`,
  );
  return 0;
}

process.exitCode = await main();
