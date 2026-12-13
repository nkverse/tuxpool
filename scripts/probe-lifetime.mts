/**
 * Does an exit outlive the session that created it?
 *
 *   npm run probe:lifetime
 *
 * Buys one root and one child, then asks each exit:
 *   - does it carry traffic while its creator is alive?
 *   - do two concurrent connections both work, or does the relay say busy?
 *   - can the root serve probe traffic while it also carries a child's tunnel?
 *   - does the root still work after its session stops?
 *   - does the child still work through its parent chain, and directly?
 *   - does the root's bucket still report the change a second login spent?
 *
 * A live run showed a child's exit port is not standalone: dialling it on its own
 * was refused while the root was alive, and only `root -> child` reached it. So a
 * child is measured the way a consumer reaches it — `dialThrough([root, child])` —
 * and the direct dial is kept as its own scenario to record that finding instead of
 * hiding it. `child-direct` is expected to be refused; that is evidence, not a
 * failure.
 *
 * Costs at most four changes (two in the happy path) and prints the spend. A refusal
 * stops that branch; nothing is retried. Exit 0 means the measurement ran — a
 * negative verdict is still a result. Exit 2 means it could not start (credentials,
 * probe endpoint, or no root bought).
 *
 * Opt-in falsifier (`--hold`, or `MODE=hold`): buy one root and one child, then
 * hold both sessions for 12 minutes. Every 10 s it probes the child through its
 * parent chain (`root -> child`) and logs both sessions' `snapshot()` (state,
 * silentForMs, frames). The default arm sends no extra beats beyond each
 * session's own heartbeat; the second arm (`ARM=beat`, or `--arm=beat`) also
 * calls the child's `beat()` every 20 s, so an idle-session death can be told
 * from a session that was kept alive on purpose. The default mode above is
 * unchanged when neither flag nor `MODE=hold` is given.
 *
 *   npm run probe:lifetime -- --hold              # idle arm
 *   npm run probe:lifetime -- --hold --arm=beat   # beat arm (or ARM=beat)
 */
import type { Duplex } from "node:stream";

import { startSession, type TuxlerSession } from "../src/tuxler/control.ts";
import { exitTunnelDialer, tunneledTransport } from "../src/tuxler/transport.ts";
import { DEFAULT_RELAY_ENTRY_HOST } from "../src/tuxler/exit.ts";
import { defaultProbe, dialThrough, parseProbeEndpoint } from "../src/tree.ts";
import {
  MAX_LIFETIME_CHANGES,
  canSpend,
  classifyLifetime,
  summariseConcurrent,
  type LifetimeVerdict,
} from "../src/lifetime.ts";

const USAGE =
  "usage: npm run probe:lifetime [-- --hold [--arm=beat]]  " +
  "(default mode unchanged; MODE=hold ARM=beat also selects the hold falsifier)";

const argv = process.argv.slice(2);
if (argv.includes("--help") || argv.includes("-h")) {
  console.log(USAGE);
  process.exit(0);
}

/** Opt-in only: the 12-minute hold falsifier, never the default measurement. */
const HOLD_MODE =
  argv.includes("--hold") || argv.includes("hold") || process.env.MODE === "hold";
const armArg = argv.find((arg) => arg.startsWith("--arm="))?.slice("--arm=".length);
const ARM = armArg ?? process.env.ARM ?? "";
if (ARM !== "" && ARM !== "idle" && ARM !== "beat") {
  console.error(`unknown ARM "${ARM}" (expected idle or beat)`);
  console.error(USAGE);
  process.exit(2);
}
const beatArm = ARM === "beat";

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
/** How long to wait for a logged-in session to report its account frames. */
const ACCOUNT_WAIT_MS = 5_000;
/** Hold-falsifier cadences: probe and snapshot every 10 s, manual beat every 20 s. */
const HOLD_MS = 12 * 60_000;
const HOLD_TICK_MS = 10_000;
const HOLD_BEAT_MS = 20_000;

/** One `hold-snapshot` line: a session's state, silence, and frames seen so far. */
function snapshotLine(label: string, session: TuxlerSession | null, elapsedSec: number): string {
  if (session === null) {
    return `hold-snapshot ${label} t=${elapsedSec}s state=(none) silentForMs=(none) frames=(none)`;
  }
  const snapshot = session.snapshot();
  const frames = snapshot.frames.length === 0 ? "(none)" : snapshot.frames.join(",");
  return (
    `hold-snapshot ${label} t=${elapsedSec}s state=${snapshot.state} ` +
    `silentForMs=${snapshot.silentForMs ?? "(none)"} frames=${oneLine(frames)}`
  );
}

/** Poll the old root port until the relay closes it, then record the last answer. */
const CLOSE_POLL_MS = 500;
const CLOSE_DEADLINE_MS = 10_000;

interface Exit {
  host: string;
  port: number;
  ip: string;
}

interface Observation {
  verdict: LifetimeVerdict;
  seenIp: string | null;
  detail: string | null;
}

interface Run {
  spent: number;
  attempted: number;
  root: TuxlerSession | null;
  child: TuxlerSession | null;
}

type Dial = (target: { host: string; port: number }) => Promise<Duplex>;

function describe(error: unknown): string {
  if (error instanceof Error) return `${error.name}: ${error.message}`;
  return String(error);
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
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

/** Two concurrent probes: the summary, and the evidence behind it on the same line. */
function concurrent(name: string, a: Observation, b: Observation): string {
  const ip = a.seenIp ?? b.seenIp ?? "(none)";
  const details = [a.detail, b.detail].filter((detail): detail is string => detail !== null);
  const detail = details.length === 0 ? "(none)" : oneLine(details.join(" | "));
  return `${name}: ${summariseConcurrent(a.verdict, b.verdict)} ip=${ip} ` +
    `a=${a.verdict} b=${b.verdict} detail=${detail}`;
}

function spendLine(run: Run): string {
  return `changes spent: ${run.spent} (requested: ${run.attempted})`;
}

function stop(session: TuxlerSession | null): void {
  if (session === null) return;
  try {
    session.stop();
  } catch {
    /* closing a broken session must not stop the report */
  }
}

/** Dial an exit's own relay port: the path a consumer takes for a root. */
function directDial(exit: Exit): Dial {
  return exitTunnelDialer({
    relayHosts: [exit.host, entryHost],
    exitPort: exit.port,
    label: `${exit.host}:${exit.port}`,
  });
}

/** Dial through a parent chain: the only path that reaches a child. */
function chainDial(hops: Exit[]): Dial {
  return (target) => dialThrough(hops, target);
}

/**
 * Fetch the probe endpoint through one dial path, using the existing
 * HTTP-through-exit probe, and classify what came back. The expected IP is the
 * address the relay named for this exit, so `works` means the endpoint saw that
 * same egress.
 */
async function runProbe(
  label: string,
  dial: Dial,
  expectedIp: string | null,
): Promise<Observation> {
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

/** Wait for a fresh session to report its account frames, or give up honestly. */
async function waitForAccount(
  session: TuxlerSession,
  timeoutMs: number,
): Promise<{ changesUsed: number | null; changesLimit: number | null } | null> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const account = session.snapshot().account;
    if (account.changesUsed !== null || account.changesLimit !== null) return account;
    if (Date.now() >= deadline) return null;
    await sleep(100);
  }
}

/**
 * Log in again through the same root and read the bucket it reports. A login spends
 * nothing, so this is free evidence that the root's change counter survived the
 * first session.
 */
async function rootBucketResume(root: Exit): Promise<string> {
  let session: TuxlerSession | null = null;
  try {
    session = await startSession({
      host: entryHost,
      port: 29_990,
      email,
      password,
      transport: tunneledTransport((target) => dialThrough([root], target)),
    });
    const account = await waitForAccount(session, ACCOUNT_WAIT_MS);
    if (account === null) {
      return "root-bucket-resume: not-measured detail=the relay sent no account frames";
    }
    return (
      `root-bucket-resume: changesUsed=${account.changesUsed ?? "(none)"} ` +
      `limit=${account.changesLimit ?? "(none)"}`
    );
  } catch (error) {
    return `root-bucket-resume: not-measured detail=${describe(error)}`;
  } finally {
    stop(session);
  }
}

/** Poll the old root port until it stops answering, so a slow close is not a verdict. */
async function waitUntilDown(exit: Exit): Promise<Observation> {
  let last = await runProbe("root-after-stop", directDial(exit), exit.ip);
  const deadline = Date.now() + CLOSE_DEADLINE_MS;
  while (last.verdict === "works" && Date.now() < deadline) {
    await sleep(CLOSE_POLL_MS);
    last = await runProbe("root-after-stop", directDial(exit), exit.ip);
  }
  return last;
}

/**
 * A "changed" reply can return the root's own address (`docs/measurements.md` §4).
 * That is not a child, so retry once while the cap allows.
 */
async function buyChild(run: Run, rootExit: Exit): Promise<Exit | null> {
  for (let attempt = 0; attempt < 2; attempt += 1) {
    if (!canSpend(run.attempted)) {
      console.log(`child: skipped — budget cap ${MAX_LIFETIME_CHANGES} changes reached`);
      return null;
    }
    let child: TuxlerSession | null = null;
    try {
      child = await startSession({
        host: entryHost,
        port: 29_990,
        email,
        password,
          transport: tunneledTransport((target) => dialThrough([rootExit], target)),
      });
      run.child = child;
      run.attempted += 1;
      const outcome = await child.requestChange({ country: "any", city: "any", nearby: false });
      if (outcome.kind !== "changed") {
        console.log(`child: refused ${outcome.kind}:${outcome.tag} — no child bought`);
        stop(child);
        run.child = null;
        return null;
      }
      run.spent += 1;
      const candidate: Exit = { host: child.snapshot().host, port: outcome.port, ip: outcome.ip };
      if (candidate.ip === rootExit.ip) {
        console.log(
          `child: duplicate ${candidate.ip} -> ${candidate.host}:${candidate.port} — retrying`,
        );
        stop(child);
        run.child = null;
        continue;
      }
      console.log(`child: ${candidate.ip} -> ${candidate.host}:${candidate.port}`);
      console.log(spendLine(run));
      return candidate;
    } catch (error) {
      console.log(`child: failed ${describe(error)}`);
      stop(child);
      run.child = null;
      return null;
    }
  }
  console.log("child: duplicate twice — no distinct child bought");
  return null;
}

async function measure(run: Run): Promise<number> {
  const root = await startSession({
    host: entryHost,
    port: 29_990,
    email,
    password,
  });
  run.root = root;

  run.attempted += 1;
  const rootOutcome = await root.requestChange({ country: "any", city: "any", nearby: false });
  if (rootOutcome.kind !== "changed") {
    console.log(`root: refused ${rootOutcome.kind}:${rootOutcome.tag} — no root bought`);
    return 2;
  }
  run.spent += 1;

  const rootExit: Exit = { host: root.snapshot().host, port: rootOutcome.port, ip: rootOutcome.ip };
  console.log(`root: ${rootExit.ip} -> ${rootExit.host}:${rootExit.port}`);
  console.log(spendLine(run));

  console.log(scenario("root-alive", await runProbe("root", directDial(rootExit), rootExit.ip)));

  // Two independent connections to the same exit port at once: the second is where
  // `busy` would show, rather than a single success hiding that it is exclusive.
  const [rootFirst, rootSecond] = await Promise.all([
    runProbe("root-a", directDial(rootExit), rootExit.ip),
    runProbe("root-b", directDial(rootExit), rootExit.ip),
  ]);
  console.log(concurrent("root-concurrent", rootFirst, rootSecond));

  const childExit = await buyChild(run, rootExit);

  if (childExit !== null) {
    const chain = [rootExit, childExit];

    // The child is reached the way a consumer reaches it: through the root that
    // created its bucket, not by dialling the child's port on its own.
    console.log(scenario("child-alive", await runProbe("child", chainDial(chain), childExit.ip)));

    // The root is carrying the child's control tunnel right now. Probe the root's
    // own exit port to see whether it serves traffic while it also serves a child.
    console.log(
      scenario(
        "root-with-child",
        await runProbe("root-with-child", directDial(rootExit), rootExit.ip),
      ),
    );

    // Standalone check: the child's port alone, while the root is alive. A refusal
    // here is the finding that a child exit is not a lease by itself.
    console.log(
      scenario(
        "child-direct",
        await runProbe("child-direct", directDial(childExit), childExit.ip),
      ),
    );

    // Two independent chain connections while the root is alive.
    const [childFirst, childSecond] = await Promise.all([
      runProbe("child-a", chainDial(chain), childExit.ip),
      runProbe("child-b", chainDial(chain), childExit.ip),
    ]);
    console.log(concurrent("child-concurrent", childFirst, childSecond));
  } else {
    console.log("child-alive: not-measured ip=(none) detail=no child exit was bought");
    console.log("root-with-child: not-measured ip=(none) detail=no child exit was bought");
    console.log("child-direct: not-measured ip=(none) detail=no child exit was bought");
    console.log("child-concurrent: not-measured ip=(none) a=not-measured b=not-measured detail=(none)");
  }

  // While the root is still up, log in through it and read the bucket counter. A
  // login spends nothing; a counter that shows the child's change proves the
  // root's bucket survives a new session.
  console.log(await rootBucketResume(rootExit));

  // The child was dialled through the root, so stopping the root ends both sessions.
  // Poll the old root port until it stops answering: a slow relay close is not a
  // verdict about the exit.
  root.stop();

  console.log(scenario("root-after-stop", await waitUntilDown(rootExit)));

  if (childExit !== null) {
    console.log(
      scenario(
        "child-after-parent-stop",
        await runProbe("child-after-parent-stop", chainDial([rootExit, childExit]), childExit.ip),
      ),
    );
    console.log(
      scenario(
        "child-direct-after-stop",
        await runProbe(
          "child-direct-after-stop",
          directDial(childExit),
          childExit.ip,
        ),
      ),
    );
  } else {
    console.log(
      "child-after-parent-stop: not-measured ip=(none) detail=no child exit was bought",
    );
    console.log(
      "child-direct-after-stop: not-measured ip=(none) detail=no child exit was bought",
    );
  }

  return 0;
}

/**
 * The opt-in falsifier: hold one root and one child for 12 minutes, probing the
 * child through its parent chain and logging both sessions' snapshots every
 * 10 s. In the `beat` arm the child's `beat()` is also called every 20 s; in
 * the default (idle) arm nothing beyond each session's own heartbeat is sent,
 * so the two arms differ only in deliberate child beats. A session dying is
 * evidence, not a stop condition: the loop runs to the deadline either way.
 * Root acquisition mirrors `measure()`; the child comes from `buyChild()`.
 */
async function holdMeasure(run: Run): Promise<number> {
  const arm = beatArm ? "beat" : "idle";
  const root = await startSession({
    host: entryHost,
    port: 29_990,
    email,
    password,
  });
  run.root = root;

  run.attempted += 1;
  const rootOutcome = await root.requestChange({ country: "any", city: "any", nearby: false });
  if (rootOutcome.kind !== "changed") {
    console.log(`root: refused ${rootOutcome.kind}:${rootOutcome.tag} — no root bought`);
    return 2;
  }
  run.spent += 1;

  const rootExit: Exit = { host: root.snapshot().host, port: rootOutcome.port, ip: rootOutcome.ip };
  console.log(`root: ${rootExit.ip} -> ${rootExit.host}:${rootExit.port}`);
  console.log(spendLine(run));

  const childExit = await buyChild(run, rootExit);
  if (childExit === null) {
    console.log("hold: not-measured ip=(none) detail=no child exit was bought");
    return 2;
  }
  const chain = [rootExit, childExit];

  console.log(
    `hold: arm=${arm} duration=${HOLD_MS / 1000}s probeEvery=${HOLD_TICK_MS / 1000}s ` +
      `snapshotEvery=${HOLD_TICK_MS / 1000}s beatEvery=${beatArm ? HOLD_BEAT_MS / 1000 : 0}s`,
  );

  const holdStart = Date.now();
  const deadline = holdStart + HOLD_MS;
  let probes = 0;
  let works = 0;
  let nextProbeAt = holdStart;
  let nextBeatAt = holdStart + HOLD_BEAT_MS;

  while (Date.now() < deadline) {
    const now = Date.now();
    if (beatArm && now >= nextBeatAt && run.child !== null) {
      run.child.beat();
      console.log(`hold-beat child t=${Math.round((now - holdStart) / 1000)}s arm=${arm}`);
      nextBeatAt = now + HOLD_BEAT_MS;
    }
    if (now >= nextProbeAt) {
      const elapsedSec = Math.round((now - holdStart) / 1000);
      console.log(snapshotLine("root", run.root, elapsedSec));
      console.log(snapshotLine("child", run.child, elapsedSec));
      const observation = await runProbe("child", chainDial(chain), childExit.ip);
      probes += 1;
      if (observation.verdict === "works") works += 1;
      console.log(`hold-probe t=${elapsedSec}s ${scenario("child-hold", observation)}`);
      nextProbeAt = Date.now() + HOLD_TICK_MS;
      continue;
    }
    await sleep(Math.min(1_000, Math.max(1, deadline - now)));
  }

  const elapsedSec = Math.round((Date.now() - holdStart) / 1000);
  console.log(snapshotLine("root", run.root, elapsedSec));
  console.log(snapshotLine("child", run.child, elapsedSec));
  console.log(`hold-complete: arm=${arm} probes=${probes} works=${works} elapsed=${elapsedSec}s`);
  return 0;
}

async function main(): Promise<number> {
  const run: Run = { spent: 0, attempted: 0, root: null, child: null };
  console.log(`entry: ${entryHost}`);
  console.log(`probe: http://${endpoint.host}:${endpoint.port}${endpoint.path}`);
  console.log(`budget: ${MAX_LIFETIME_CHANGES} changes`);

  let code = 0;
  try {
    code = HOLD_MODE ? await holdMeasure(run) : await measure(run);
  } catch (error) {
    // A thrown error is a failed run, never reported as a pass.
    console.error(`measurement failed: ${describe(error)}`);
    code = 2;
  } finally {
    stop(run.root);
    stop(run.child);
  }

  console.log(spendLine(run));
  return code;
}

process.exitCode = await main();
