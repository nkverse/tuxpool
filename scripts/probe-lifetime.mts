/**
 * Does an exit outlive the session that created it?
 *
 *   npm run probe:lifetime
 *
 * Buys one root and one child, then asks each exit four things:
 *   - does it carry traffic while its creator is alive?
 *   - do two concurrent connections both work, or does the relay say busy?
 *   - can the root serve probe traffic while it also carries a child's tunnel?
 *   - does the root still work after its session stops?
 *   - does the child still work after the root it was dialled through stops?
 *
 * Costs at most `PROBE_LIFETIME_MAX_CHANGES` changes (default 4, two are spent in
 * the happy path) and prints the spend. A refusal stops that branch; nothing is
 * retried. Exit 0 means the measurement ran — a negative verdict is still a result.
 * Exit 2 means it could not start (credentials, probe endpoint, or no root bought).
 */
import { startSession, type TuxlerSession } from "../src/tuxler/control.ts";
import { exitTunnelDialer, tunneledTransport } from "../src/tuxler/transport.ts";
import { DEFAULT_RELAY_ENTRY_HOST } from "../src/tuxler/exit.ts";
import { defaultProbe, dialThrough, parseProbeEndpoint } from "../src/tree.ts";
import { classifyLifetime, summariseConcurrent, type LifetimeVerdict } from "../src/lifetime.ts";

const email = process.env.TUXLER_USERNAME ?? process.env.TUXLER_EMAIL ?? "";
const password = process.env.TUXLER_PASSWD ?? process.env.TUXLER_PASSWORD ?? "";
if (email === "" || password === "") {
  console.error("missing TUXLER_USERNAME / TUXLER_PASSWD");
  process.exit(2);
}

const entryHost = process.env.TUXLER_HOST ?? DEFAULT_RELAY_ENTRY_HOST;
const parsedEndpoint = parseProbeEndpoint(process.env.EXIT_PROBE_URL ?? "http://ipwho.is/");
if (parsedEndpoint === null) {
  console.error("EXIT_PROBE_URL must be an http:// URL; https:// needs a TLS client");
  process.exit(2);
}
const endpoint = parsedEndpoint;

/** How long one probe may take before it is a timeout, not a dead exit. */
const PROBE_TIMEOUT_MS = 10_000;
/** How long a change may take. Matches the tree's own budget. */
const CHANGE_TIMEOUT_MS = 30_000;
/** Wait for the relay to notice a stopped session before dialling its old port. */
const SETTLE_MS = 2_000;

function readCap(raw: string | undefined): number {
  const parsed = Number.parseInt(raw ?? "", 10);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : 4;
}

const maxChanges = readCap(process.env.PROBE_LIFETIME_MAX_CHANGES);

interface ExitRef {
  host: string;
  port: number;
}

interface Observation {
  verdict: LifetimeVerdict;
  seenIp: string | null;
  detail: string | null;
}

interface Run {
  spent: number;
  root: TuxlerSession | null;
  child: TuxlerSession | null;
}

function describe(error: unknown): string {
  if (error instanceof Error) return `${error.name}: ${error.message}`;
  return String(error);
}

/** One labelled line per scenario, never multi-line from a relay message. */
function oneLine(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}

function scenario(name: string, observation: Observation): string {
  const ip = observation.seenIp ?? "(none)";
  const detail = observation.detail === null ? "(none)" : oneLine(observation.detail);
  return `${name}: ${observation.verdict} ip=${ip} detail=${detail}`;
}

function stop(session: TuxlerSession | null): void {
  if (session === null) return;
  try {
    session.stop();
  } catch {
    /* closing a broken session must not stop the report */
  }
}

/**
 * Fetch the probe endpoint through one relay host and port, using the existing
 * HTTP-through-exit probe, and classify what came back. The IP passed to the probe
 * is the address the relay named for this exit, so `works` means the endpoint saw
 * that same egress.
 */
async function observe(
  label: string,
  relayHosts: string[],
  exitPort: number,
  expectedIp: string | null,
): Promise<Observation> {
  const dial = exitTunnelDialer({
    relayHosts,
    exitPort,
    label: `${relayHosts[0] ?? "relay"}:${exitPort}`,
  });
  try {
    const result = await defaultProbe({
      node: label,
      ip: expectedIp ?? "",
      country: "any",
      endpoint,
      timeoutMs: PROBE_TIMEOUT_MS,
      dial,
    });
    return {
      verdict: classifyLifetime(result, expectedIp),
      seenIp: result.ip ?? null,
      detail: result.detail ?? null,
    };
  } catch (error) {
    // A probe that throws is the machinery failing, not a verdict about the exit.
    return { verdict: "not-measured", seenIp: null, detail: `probe threw: ${describe(error)}` };
  }
}

async function measure(run: Run): Promise<number> {
  const root = await startSession({ host: entryHost, port: 29_990, email, password });
  run.root = root;

  run.spent += 1;
  const rootOutcome = await root.requestChange(
    { country: "any", city: "any", nearby: false },
    CHANGE_TIMEOUT_MS,
  );
  if (rootOutcome.kind !== "changed") {
    console.log(`root: refused ${rootOutcome.kind}:${rootOutcome.tag} — no root bought`);
    return 2;
  }

  const rootExit: ExitRef = { host: root.snapshot().host, port: rootOutcome.port };
  const rootIp = rootOutcome.ip;
  console.log(`root: ${rootIp} -> ${rootExit.host}:${rootExit.port}`);
  console.log(`changes spent: ${run.spent}`);

  const rootHosts = [rootExit.host, entryHost];

  console.log(scenario("root-alive", await observe("root", rootHosts, rootExit.port, rootIp)));

  // Two independent connections to the same exit port at once: the second is where
  // `busy` would show, rather than a single success hiding that it is exclusive.
  const [first, second] = await Promise.all([
    observe("root-a", rootHosts, rootExit.port, rootIp),
    observe("root-b", rootHosts, rootExit.port, rootIp),
  ]);
  console.log(
    `root-concurrent: ${summariseConcurrent(first.verdict, second.verdict)} ` +
      `a=${first.verdict} b=${second.verdict}`,
  );

  let childExit: ExitRef | null = null;
  let childIp: string | null = null;
  if (run.spent >= maxChanges) {
    console.log(`child: skipped — budget cap ${maxChanges} changes reached`);
  } else {
    try {
      const child = await startSession({
        host: entryHost,
        port: 29_990,
        email,
        password,
        transport: tunneledTransport((target) => dialThrough([rootExit], target)),
      });
      run.child = child;
      run.spent += 1;
      const childOutcome = await child.requestChange(
        { country: "any", city: "any", nearby: false },
        CHANGE_TIMEOUT_MS,
      );
      if (childOutcome.kind === "changed") {
        childExit = { host: child.snapshot().host, port: childOutcome.port };
        childIp = childOutcome.ip;
        console.log(`child: ${childIp} -> ${childExit.host}:${childExit.port}`);
        console.log(`changes spent: ${run.spent}`);
      } else {
        console.log(`child: refused ${childOutcome.kind}:${childOutcome.tag} — no child bought`);
        stop(child);
        run.child = null;
      }
    } catch (error) {
      console.log(`child: failed ${describe(error)}`);
      stop(run.child);
      run.child = null;
    }
  }

  if (childExit !== null && childIp !== null) {
    const childHosts = [childExit.host, entryHost];
    console.log(
      scenario("child-alive", await observe("child", childHosts, childExit.port, childIp)),
    );

    // The root is carrying the child's control tunnel right now. Probe the root's
    // own exit port to see whether it serves traffic while it also serves a child.
    console.log(
      scenario(
        "root-with-child",
        await observe("root-with-child", rootHosts, rootExit.port, rootIp),
      ),
    );

    // Two independent connections to the child's port while its creator is alive.
    const [childFirst, childSecond] = await Promise.all([
      observe("child-a", childHosts, childExit.port, childIp),
      observe("child-b", childHosts, childExit.port, childIp),
    ]);
    console.log(
      `child-concurrent: ${summariseConcurrent(childFirst.verdict, childSecond.verdict)} ` +
        `a=${childFirst.verdict} b=${childSecond.verdict}`,
    );
  } else {
    console.log("child-alive: not-measured ip=(none) detail=no child exit was bought");
    console.log("root-with-child: not-measured ip=(none) detail=no child exit was bought");
    console.log("child-concurrent: not-measured a=not-measured b=not-measured");
  }

  // The child was dialled through the root, so stopping the root ends both sessions.
  // Then dial the two old exit ports from the script itself: a port that still
  // answers is an exit that outlived its creator.
  root.stop();
  await new Promise((resolve) => setTimeout(resolve, SETTLE_MS));

  console.log(
    scenario("root-after-stop", await observe("root-after-stop", rootHosts, rootExit.port, rootIp)),
  );

  if (childExit !== null && childIp !== null) {
    console.log(
      scenario(
        "child-after-parent-stop",
        await observe(
          "child-after-parent-stop",
          [childExit.host, entryHost],
          childExit.port,
          childIp,
        ),
      ),
    );
  } else {
    console.log(
      "child-after-parent-stop: not-measured ip=(none) detail=no child exit was bought",
    );
  }

  return 0;
}

async function main(): Promise<number> {
  const run: Run = { spent: 0, root: null, child: null };
  console.log(`entry: ${entryHost}`);
  console.log(`probe: http://${endpoint.host}:${endpoint.port}${endpoint.path}`);
  console.log(`budget: ${maxChanges} changes`);

  let code = 0;
  try {
    code = await measure(run);
  } catch (error) {
    // A thrown error is a failed run, never reported as a pass.
    console.error(`measurement failed: ${describe(error)}`);
    code = 2;
  } finally {
    stop(run.root);
    stop(run.child);
  }

  console.log(`changes spent: ${run.spent}`);
  return code;
}

process.exitCode = await main();
