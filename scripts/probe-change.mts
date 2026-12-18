/**
 * Why does a GitHub-hosted runner get silence on a change when a residential
 * client gets a reply?
 *
 *   npm run probe:change -- --country US --wait 0 --attempts 2 --gap 15000
 *   npm run probe:change -- --second 1 --wait 30
 *
 * Three variants of the same request:
 *   control  — the change goes out on the control socket, as the pool does today.
 *   second   — the same frame is ALSO written to the authenticated second socket
 *              while the control socket is waited on, so we can see whether the
 *              relay answers the other channel instead.
 *   warm-up  — `--wait` seconds between login and the first change, and while it
 *              waits the session beats every 10 s (`--beat 0` to idle instead),
 *              because the relay refuses a change on a session that has gone
 *              quiet — `IP_NOT_CHANGED_LIMITS` on a bucket that read 0/10.
 *
 * Every attempt opens a *fresh* session. A change the relay never answers marks
 * the session `relay-silent` and closes it, so reusing one session would turn
 * attempt 2 into an instant `socket-closed` and measure nothing. A fresh session
 * per attempt is also what the pool does: silence is followed by a reconnect.
 *
 * Silence is the measurement, not a failure: it is reported as
 * `{ silent: true, frames, silentForMs }` and the run still exits 0. Each attempt
 * costs one real change on this runner's egress bucket. `--second 1` may cost
 * more, because the relay receives the frame on two sockets.
 */
import http from "node:http";
import https from "node:https";
import net from "node:net";
import { readBucket, BucketUnreadableError } from "../src/bucket.ts";
import {
  encodeChangeRequest,
  type ChangeOutcome,
  type ChangeRequest,
} from "../src/tuxler/change.ts";
import { startSession, type TuxlerSession } from "../src/tuxler/control.ts";
import { encodeClientFrame } from "../src/tuxler/frames.ts";
import { exitTunnelDialer } from "../src/tuxler/transport.ts";
import { defaultProbe, dialThrough, parseProbeEndpoint } from "../src/tree.ts";

function arg(name: string, fallback: string): string {
  const index = process.argv.indexOf(name);
  return index === -1 ? fallback : (process.argv[index + 1] ?? fallback);
}

const email = process.env.TUXLER_USERNAME ?? process.env.TUXLER_EMAIL;
const password = process.env.TUXLER_PASSWD ?? process.env.TUXLER_PASSWORD;
if (!email || !password) {
  console.error("missing TUXLER_USERNAME / TUXLER_PASSWD");
  process.exit(1);
}
/** Built after the guard so the types are `string`, not `string | undefined`. */
const credentials = { email, password };

const relayHost = "server1.ipsharkk.com";
const relayPort = 29_990;
/** How long one change may take before the relay is counted as silent. */
const changeTimeoutMs = 30_000;

const country = arg("--country", "US").trim().toUpperCase() || "US";
const warmupMs = Math.max(0, Number(arg("--wait", "0")) * 1_000);
const attempts = Math.max(1, Math.floor(Number(arg("--attempts", "1"))));
const gapMs = Math.max(0, Number(arg("--gap", "15000")));
const useSecond = Number(arg("--second", "0")) === 1;
const useBeat = Number(arg("--beat", "1")) === 1;
/** How often a warm-up keeps the session alive. */
const BEAT_MS = 10_000;

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

function describeError(error: unknown): string {
  return error instanceof Error ? `${error.name}: ${error.message}` : String(error);
}

/** The bucket before/after. An unreadable bucket is evidence, never a crash. */
async function printBucket(phase: "before" | "after"): Promise<void> {
  try {
    const bucket = await readBucket(credentials);
    console.log(JSON.stringify({ bucket: phase, ...bucket }));
  } catch (error) {
    const reason =
      error instanceof BucketUnreadableError ? error.message : describeError(error);
    console.log(JSON.stringify({ bucket: phase, unreadable: reason }));
  }
}

/** The reply, trimmed to the fields a reader needs; never the raw payload. */
function describeOutcome(outcome: ChangeOutcome): Record<string, unknown> {
  switch (outcome.kind) {
    case "changed":
      return {
        kind: outcome.kind,
        tag: outcome.tag,
        ip: outcome.ip,
        port: outcome.port,
        lastOfBucket: outcome.lastOfBucket,
        location: outcome.location,
        elements: outcome.elements,
      };
    case "no-change":
      return { kind: outcome.kind, tag: outcome.tag, ip: outcome.ip, port: outcome.port };
    case "incomplete":
      return { kind: outcome.kind, tag: outcome.tag, reason: outcome.reason };
    case "exit-unavailable":
      return { kind: outcome.kind, tag: outcome.tag, limitReached: outcome.limitReached };
    default:
      return { kind: outcome.kind, tag: outcome.tag };
  }
}

const request: ChangeRequest = { country, city: "any", nearby: false };
const frame = encodeClientFrame("CHANGE_IP_COUNTRY_CITY", encodeChangeRequest(request));

/** Fetch a tiny plain-text/JSON URL and return its trimmed body, or an error. */
function fetchEgress(url: string, timeoutMs = 6_000): Promise<{ url: string; ip?: string; error?: string; ms: number }> {
  const started = Date.now();
  return new Promise((resolve) => {
    const client = url.startsWith("https:") ? https : http;
    let settled = false;
    const finish = (result: { ip?: string; error?: string }): void => {
      if (settled) return;
      settled = true;
      resolve({ url, ...result, ms: Date.now() - started });
    };
    const req = client.get(url, { headers: { Connection: "close", "User-Agent": "tuxpool-diag" } }, (res) => {
      let body = "";
      res.setEncoding("utf8");
      res.on("data", (chunk: string) => {
        if (body.length < 4_000) body += chunk;
      });
      res.on("end", () => {
        const trimmed = body.trim();
        const jsonIp = /"ip"\s*:\s*"([^"]+)"/.exec(trimmed)?.[1];
        finish({ ip: jsonIp ?? trimmed.slice(0, 80) });
      });
    });
    req.setTimeout(timeoutMs, () => {
      req.destroy();
      finish({ error: "timeout" });
    });
    req.on("error", (error) => finish({ error: error.message }));
  });
}

async function logEgress(attemptNumber: number, phase: string): Promise<void> {
  const urls = [
    "http://ipwho.is/",
    "https://api.ipify.org?format=json",
    "https://ifconfig.me/ip",
  ];
  const results = await Promise.all(urls.map((url) => fetchEgress(url)));
  console.log(JSON.stringify({ attempt: attemptNumber, egress: phase, results }));
}

async function openSession(
  attemptNumber: number,
  frames: Array<{ tag: string; details: string }>,
): Promise<TuxlerSession | null> {
  try {
    return await startSession({
      host: relayHost,
      port: relayPort,
      ...credentials,
      onFrame: (received) => {
        if (/BANNED|HOSTING|SHOW_MESSAGE|YOUR_IP|IP_SHARING|USER_AGENT|MAC_VERSION|TIMEVAL|IP_CHANGED|IP_NOT_CHANGED|IP_BECAME|MAKE_SECOND_CONNECTION/.test(received.tag)) {
          frames.push({ tag: received.tag, details: received.details.slice(0, 200) });
        }
      },
    });
  } catch (error) {
    console.log(
      JSON.stringify({ attempt: attemptNumber, session: "failed", error: describeError(error) }),
    );
    return null;
  }
}

async function runAttempt(attemptNumber: number): Promise<void> {
  await logEgress(attemptNumber, "before-session");
  const frames: Array<{ tag: string; details: string }> = [];
  const session = await openSession(attemptNumber, frames);
  if (session === null) return;

  try {
    const opened = session.snapshot();
    console.log(
      JSON.stringify({
        attempt: attemptNumber,
        session: "ok",
        host: opened.host,
        handshakeMs: opened.handshakeMs,
        egressIp: opened.clientIp,
      }),
    );
    console.log(JSON.stringify({ attempt: attemptNumber, phase: "frames-open", frames }));
    await logEgress(attemptNumber, "with-session");

    // Baseline: the initial tunnel port (second port + 1) routes the client's
    // own address and needs no changed exit. If this answers, framing and source
    // reachability are healthy and only the changed exit port fails.
    const secondPort = frames.find((frame) => frame.tag.includes("MAKE_SECOND_CONNECTION"))?.details.trim();
    if (secondPort !== undefined && /^\d+$/.test(secondPort)) {
      const initialPort = Number(secondPort) + 1;
      const started = Date.now();
      try {
        const stream = await dialThrough([{ host: opened.host, port: initialPort }], { host: "ipwho.is", port: 80 });
        const chunks: Buffer[] = [];
        await new Promise<void>((resolve) => {
          let settled = false;
          const finish = (): void => {
            if (settled) return;
            settled = true;
            resolve();
          };
          stream.on("data", (chunk: Buffer) => chunks.push(chunk));
          stream.on("end", finish);
          stream.on("close", finish);
          stream.on("error", finish);
          setTimeout(finish, 6_000);
        });
        stream.destroy();
        const all = Buffer.concat(chunks);
        console.log(JSON.stringify({
          attempt: attemptNumber,
          phase: "initial-tunnel",
          port: initialPort,
          ms: Date.now() - started,
          bytes: all.length,
          head: all.subarray(0, 120).toString("latin1").replace(/[^\x09\x20-\x7e]/g, "."),
        }));
      } catch (error) {
        console.log(JSON.stringify({
          attempt: attemptNumber,
          phase: "initial-tunnel",
          port: initialPort,
          ms: Date.now() - started,
          error: describeError(error),
        }));
      }
    }

    const loggedInAt = Date.now();
    let beats = 0;
    if (warmupMs > 0) {
      console.log(
        JSON.stringify({
          attempt: attemptNumber,
          warmingUpMs: warmupMs,
          beatEveryMs: useBeat ? BEAT_MS : 0,
        }),
      );
      if (useBeat) {
        const warmStart = Date.now();
        while (Date.now() - warmStart < warmupMs) {
          await sleep(Math.min(BEAT_MS, warmupMs - (Date.now() - warmStart)));
          if (Date.now() - warmStart >= warmupMs) break;
          session.beat();
          beats += 1;
        }
      } else {
        await sleep(warmupMs);
      }
    }

    // `openDataChannel` lends the socket once, so it is taken per attempt and
    // released with the session at the end of this attempt.
    const channel = useSecond ? session.openDataChannel() : null;
    const transport = channel === null ? "control" : "second";
    const waitMs = Date.now() - loggedInAt;

    const sentAt = Date.now();
    let outcome: Record<string, unknown>;
    let changedExit: { host: string; port: number; ip: string } | null = null;
    try {
      const pending = session.requestChange(request, changeTimeoutMs);
      if (channel !== null) {
        try {
          channel.write(frame);
        } catch {
          // The second socket is throwaway evidence; the control reply still counts.
        }
      }
      const raw = await pending;
      outcome = describeOutcome(raw);
      if (raw.kind === "changed" && raw.port > 0) {
        changedExit = { host: session.snapshot().host, port: raw.port, ip: raw.ip };
      }
    } catch (error) {
      const snapshot = session.snapshot();
      outcome = {
        silent: true,
        frames: snapshot.frames,
        silentForMs: snapshot.silentForMs,
        // `silentForMs` is null once the session has failed, so keep our own clock.
        elapsedMs: Date.now() - sentAt,
        error: describeError(error),
      };
    }

    console.log(JSON.stringify({
      attempt: attemptNumber,
      transport,
      country,
      waitMs,
      beats,
      outcome,
    }));
    console.log(JSON.stringify({ attempt: attemptNumber, phase: "frames-after-change", frames }));
    await logEgress(attemptNumber, "after-change");

    // A changed reply only proves the control channel. The tree then probes
    // the exit itself, dialling its port on the redirected host alone — so
    // probe the bought exit three ways while this session still owns it:
    // redirected host only, fallback dialer, entry host only.
    if (changedExit !== null) {
      const endpoint = parseProbeEndpoint("http://ipwho.is/");
      const host = changedExit.host;
      const { port, ip } = changedExit;
      const probes: Array<{
        via: string;
        dial: (target: { host: string; port: number }) => Promise<import("node:stream").Duplex>;
      }> = [
        { via: "redirected-only", dial: (target) => dialThrough([{ host, port }], target) },
        {
          via: "fallback",
          dial: exitTunnelDialer({ relayHosts: [host, relayHost], exitPort: port }),
        },
        {
          via: "entry-only",
          dial: exitTunnelDialer({ relayHosts: [relayHost], exitPort: port }),
        },
      ];
      for (const { via, dial } of probes) {
        const result =
          endpoint === null
            ? { kind: "endpoint" as const, detail: "bad probe endpoint" }
            : await defaultProbe({
                node: ip,
                ip,
                country: "any",
                endpoint,
                timeoutMs: 10_000,
                dial,
              });
        console.log(
          JSON.stringify({
            attempt: attemptNumber,
            exitProbe: via,
            host,
            port,
            kind: result.kind,
            detail: result.detail ?? null,
            echoedIp: result.ip ?? null,
          }),
        );
      }

      // Raw capture: what does the relay actually say on the exit tunnel
      // before closing? The parsed probe only reports "closed"; the first
      // bytes (or their absence) separate a refused destination from a
      // dead data plane.
      const rawTcpNoSend = async (via: string): Promise<void> => {
        const started = Date.now();
        await new Promise<void>((resolve) => {
          const socket = net.connect({ host, port });
          let connectedAt: number | null = null;
          const finish = (event: string, bytes: number): void => {
            console.log(JSON.stringify({
              attempt: attemptNumber,
              exitProbe: via,
              host,
              port,
              event,
              connectMs: connectedAt === null ? null : connectedAt - started,
              totalMs: Date.now() - started,
              bytes,
            }));
            socket.destroy();
            resolve();
          };
          socket.once("connect", () => {
            connectedAt = Date.now();
          });
          socket.once("data", () => finish("connected+data", 0));
          socket.once("close", () => finish("closed", 0));
          socket.once("error", (error: Error) => finish(`error:${error.message}`, 0));
          setTimeout(() => finish("still-open-after-2000ms", 0), 2_000);
        });
      };
      await rawTcpNoSend("raw-no-send");

      const rawProbe = async (via: string, targetHost: string): Promise<void> => {
        try {
          const stream = await dialThrough([{ host, port }], { host: targetHost, port: 80 });
          const chunks: Buffer[] = [];
          const done = new Promise<void>((resolve) => {
            let settled = false;
            const finish = (): void => {
              if (settled) return;
              settled = true;
              resolve();
            };
            stream.on("data", (chunk: Buffer) => chunks.push(chunk));
            stream.on("close", finish);
            stream.on("end", finish);
            stream.on("error", finish);
            setTimeout(finish, 8_000);
          });
          stream.write(
            `GET / HTTP/1.1\r\nHost: ${targetHost}\r\nConnection: close\r\n\r\n`,
          );
          await done;
          stream.destroy();
          const all = Buffer.concat(chunks);
          const head = all
            .subarray(0, 240)
            .toString("latin1")
            .replace(/[^\x09\x20-\x7e\r\n]/g, (c) => `\\x${c.charCodeAt(0).toString(16).padStart(2, "0")}`);
          console.log(
            JSON.stringify({ attempt: attemptNumber, exitProbe: via, target: `${targetHost}:80`, bytes: all.length, head }),
          );
        } catch (error) {
          console.log(
            JSON.stringify({ attempt: attemptNumber, exitProbe: via, target: `${targetHost}:80`, error: describeError(error) }),
          );
        }
      };
      await rawProbe("raw-ipwho", "ipwho.is");
      await rawProbe("raw-example", "example.com");

      // Retry the changed port after delays: a per-connection source address
      // from a NAT pool would sometimes land on the owning address, while a
      // banned/refused egress would fail every attempt.
      for (const delayMs of [500, 1500]) {
        await sleep(delayMs);
        await rawProbe(`raw-ipwho-after-${delayMs}ms`, "ipwho.is");
      }
      await logEgress(attemptNumber, "after-exit-probes");
      console.log(JSON.stringify({
        attempt: attemptNumber,
        phase: "frames-final",
        sessionClientIp: session.snapshot().clientIp,
        frames,
      }));
    }
  } finally {
    session.stop();
  }
}

await printBucket("before");

for (let attemptNumber = 1; attemptNumber <= attempts; attemptNumber += 1) {
  if (attemptNumber > 1 && gapMs > 0) await sleep(gapMs);
  await runAttempt(attemptNumber);
}

await printBucket("after");
process.exit(0);
