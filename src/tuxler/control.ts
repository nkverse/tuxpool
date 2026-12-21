/**
 * One relay session: connect, follow `CONNECT_LIST`, pass conformance, echo the
 * 50 KB block, open the second socket, log in, then stay alive on the relay's own
 * heartbeat clock.
 *
 * The rule this file exists to keep: nothing here derives a usable port from the
 * handshake. A handshake port routes the client's own address and is not a proxy,
 * so the session hands out no port at all — a usable exit arrives only with an
 * `IP_CHANGED_SUCCESSFULLY*` reply, in a later slice. The second socket is opened
 * because the protocol demands it, then read and thrown away: peer traffic is not
 * served.
 */
import type { Duplex } from "node:stream";
import { ControlReader, encodeClientFrame, type Frame } from "./frames";
import {
  encodeChangeRequest,
  isChangeReplyTag,
  parseChangeReply,
  type ChangeOutcome,
  type ChangeRequest,
} from "./change";
import {
  applyAccountFrame,
  emptyAccountState,
  type TuxlerAccountState,
} from "./account";
import { dialEndpoint, directTransport, type EndpointResolver, type Transport } from "./transport";
import type { ProxyConfig } from "./proxy";

export type SessionFailureReason =
  | "credential-missing"
  | "connect-failed"
  | "redirect-failed"
  | "conformance-failed"
  | "echo-failed"
  | "second-connection-failed"
  | "login-rejected"
  | "hosting-banned"
  | "relay-silent"
  | "socket-closed";

export class TuxlerSessionError extends Error {
  constructor(
    readonly reason: SessionFailureReason,
    message: string,
  ) {
    super(message);
    this.name = "TuxlerSessionError";
  }
}

export interface SessionSnapshot {
  state: "connected" | "failed" | "stopped";
  host: string;
  handshakeMs: number | null;
  /** Seconds between `I_AM_ALIVE` frames, as the relay's `TIMEVAL` asked for. */
  heartbeatSeconds: number | null;
  /** The address the relay sees us from, live — not a snapshot taken at login. */
  clientIp: string | null;
  silentForMs: number | null;
  /** Tags this session understood, in the order they first appeared. */
  frames: string[];
  account: TuxlerAccountState;
  failure: { reason: SessionFailureReason; message: string } | null;
}

export interface TuxlerSession {
  snapshot(): SessionSnapshot;
  /**
   * Spend one location change and return the relay's own classification of the
   * reply. The port in a `changed` outcome is the relay's; this session offers no
   * other, because the handshake's derived port is not a proxy.
   */
  requestChange: (request?: ChangeRequest, timeoutMs?: number) => Promise<ChangeOutcome>;
  /** Wait for the next frame the pump delivers that matches. */
  waitForFrame: (predicate: (frame: Frame) => boolean, timeoutMs?: number) => Promise<Frame>;
  /**
   * Send one `I_AM_ALIVE` now. The session already beats on the relay's TIMEVAL;
   * a caller that deliberately idles — a probe measuring whether an idle session
   * can still change — uses this to stay alive on purpose.
   */
  beat: () => void;
  /**
   * The relay's authenticated second socket, lent to one exit tunnel at a time.
   * `null` when another tunnel already holds it, or once the relay has closed it —
   * a busy channel is never queued behind the caller.
   */
  openDataChannel: () => Duplex | null;
  /**
   * Observe the second socket closing. A listener registered after the close runs
   * at once. Returns its unsubscribe.
   */
  onDataChannelClosed: (listener: () => void) => () => void;
  stop(): void;
}

export interface SessionOptions {
  host: string;
  port: number;
  email: string;
  password: string;
  /** Where `serverN.ipsharkk.com` resolves. Identity in production; loopback in tests. */
  resolveEndpoint?: EndpointResolver;
  /** Silence after which the session is unhealthy. Defaults to the announced `TIMEVAL`. */
  silenceMs?: number;
  /** Override the beat interval `TIMEVAL` would produce. */
  heartbeatSeconds?: number;
  /** Timeout for each handshake stage; the pump waits longer. */
  stageTimeoutMs?: number;
  /** Relay servers one login may try before giving up; default 8. */
  maxConnectAttempts?: number;
  /** Timeout for each relay TCP connect; defaults to the transport's own. */
  connectTimeoutMs?: number;
  /** How long a change may take before the session counts as silent. */
  changeTimeoutMs?: number;
  /**
   * Where this session dials from, per relay host. Absent dials directly; a child
   * bucket passes a factory that tunnels through its parent exit.
   */
  transport?: (host: string) => Transport;
  /** Dial direct sockets (control, second socket, conformance probes) via this proxy. */
  proxy?: ProxyConfig;
  onFrame?: (frame: Frame) => void;
}

const ECHO_BYTES = 50_000;
const MAX_REDIRECTS = 5;
/**
 * How many servers one login may try. A `CONNECT_LIST` names several and some are
 * routinely refusing, so the budget is the list, not one hop.
 */
const MAX_CONNECT_ATTEMPTS = 8;
const ECHO_SCAN_BYTES = 2_000;
const FALLBACK_TIMEVAL_SECONDS = 60;
const MAX_RECORDED_FRAMES = 64;

interface ProbeTarget {
  host: string;
  port: number;
  match: string;
  request: string;
}

function parseProbeTargets(details: string): ProbeTarget[] {
  const pattern =
    /<CONNECTION><host>([\s\S]*?)<\/host><port>([\s\S]*?)<\/port><match>([\s\S]*?)<\/match><sendmessage>([\s\S]*?)<\/sendmessage><\/CONNECTION>/g;
  return [...details.matchAll(pattern)].map((match) => ({
    host: match[1],
    port: Number(match[2]),
    match: match[3],
    request: match[4],
  }));
}

/**
 * The relay asks the client to fetch its own conformance URLs over raw TCP. A
 * failure here is a `BADEXT`, not a crash: the probes only prove the client can
 * reach the internet.
 */
function runProbe(target: ProbeTarget, timeoutMs: number, proxy?: ProxyConfig): Promise<boolean> {
  return new Promise((resolve) => {
    let response = "";
    let settled = false;
    let socket: Awaited<ReturnType<typeof dialEndpoint>> | null = null;
    const finish = (ok: boolean) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      socket?.destroy();
      resolve(ok);
    };
    const timer = setTimeout(() => finish(false), timeoutMs);
    void (async () => {
      try {
        const opened = await dialEndpoint(
          { host: target.host, port: target.port },
          timeoutMs,
          proxy,
        );
        if (settled) {
          opened.destroy();
          return;
        }
        socket = opened;
        opened.on("data", (chunk: Buffer) => {
          response += chunk.toString("latin1");
        });
        opened.on("end", () => finish(response.includes(target.match)));
        opened.on("close", () => finish(response.includes(target.match)));
        opened.on("error", () => finish(false));
        opened.write(Buffer.from(target.request, "latin1"));
      } catch {
        finish(false);
      }
    })();
  });
}

function readSendRequest(block: string): number {
  const open = block.indexOf("<SEND>");
  if (open === -1) return ECHO_BYTES;
  const close = block.indexOf("</SEND>", open);
  if (close === -1 || close <= open) return ECHO_BYTES;
  const requested = Number.parseInt(block.slice(open + "<SEND>".length, close), 10);
  if (!Number.isFinite(requested) || requested <= 0) return ECHO_BYTES;
  return Math.min(requested, ECHO_BYTES);
}

function readElement(details: string, element: string): string | null {
  const match = new RegExp(`<${element}>([^<]*)</${element}>`).exec(details);
  return match ? match[1] : null;
}

interface OpenedControl {
  host: string;
  socket: Duplex;
  reader: ControlReader;
  /** `CONNECT_LIST` tags followed to reach `host`. */
  redirects: string[];
}

/** A caller waiting for the pump to deliver a particular frame. */
interface FrameWaiter {
  predicate: (frame: Frame) => boolean;
  settle: (frame: Frame) => void;
  fail: (error: Error) => void;
}

export async function startSession(options: SessionOptions): Promise<TuxlerSession> {
  const email = options.email?.trim() ?? "";
  const password = options.password ?? "";
  if (email === "" || password === "") {
    throw new TuxlerSessionError(
      "credential-missing",
      "no relay credential configured: set TUXLER_EMAIL/TUXLER_USERNAME and TUXLER_PASSWORD/TUXLER_PASSWD",
    );
  }

  const stageTimeoutMs = options.stageTimeoutMs ?? 35_000;
  let stage: SessionFailureReason = "redirect-failed";
  const started = Date.now();

  // Definite-assignment is a promise the happy path keeps: the catch below is the
  // one place either can still be undefined, and it reads them defensively.
  let opened!: OpenedControl;
  let second!: Duplex;
  const handshakeTags: string[] = [];
  try {
    opened = await openControl(options, stageTimeoutMs);
    const { socket, reader } = opened;

    stage = "conformance-failed";
    const challenge = await reader.nextFrame(stageTimeoutMs);
    handshakeTags.push(challenge.tag);
    if (!challenge.tag.includes("MAKE_TEST_")) {
      throw new Error(`expected a conformance challenge, got ${challenge.tag}`);
    }
    const targets = parseProbeTargets(challenge.details);
    if (targets.length === 0) throw new Error("the conformance frame carried no targets");
    options.onFrame?.(challenge);
    const probeTimeoutMs = options.proxy === undefined ? 8_000 : 12_000;
    const verdicts = await Promise.all(
      targets.map((target) => runProbe(target, probeTimeoutMs, options.proxy)),
    );
    let testEnd = "<message>TEST_END<details>";
    for (const [index, target] of targets.entries()) {
      testEnd +=
        `<CONNECTION><host>${target.host}</host><port>${target.port}</port>` +
        `<recvmessage>${verdicts[index] ? "OKEXT" : "BADEXT"}</recvmessage></CONNECTION>`;
    }
    testEnd += "</details></message>";
    socket.write(Buffer.from(testEnd, "latin1"));
    socket.write(Buffer.from("VERSION3", "latin1"));

    stage = "echo-failed";
    reader.enterRawMode(ECHO_BYTES);
    const echo = await reader.rawBytes(stageTimeoutMs);
    const size = readSendRequest(echo.toString("latin1", 0, ECHO_SCAN_BYTES));
    socket.write(Buffer.from("OK" + "^".repeat(Math.max(0, size - 2)), "latin1"));

    stage = "second-connection-failed";
    const assignment = await reader.nextFrame(stageTimeoutMs);
    options.onFrame?.(assignment);
    handshakeTags.push(assignment.tag);
    if (!assignment.tag.includes("MAKE_SECOND_CONNECTION")) {
      throw new Error(`expected MAKE_SECOND_CONNECTION, got ${assignment.tag}`);
    }
    const secondPort = Number(assignment.details);
    if (!Number.isFinite(secondPort) || secondPort <= 0) {
      throw new Error(`the relay assigned no usable port: ${assignment.details}`);
    }
    second = await dialSecond(options, opened.host, secondPort);

    stage = "login-rejected";
    socket.write(
      encodeClientFrame(
        "LOGIN",
        `LOGIN:${email};NAME:;PASSWORD:${password};;SYSINFO:;VERSION:6;`,
      ),
    );
    const finished = await reader.nextFrame(stageTimeoutMs);
    options.onFrame?.(finished);
    handshakeTags.push(finished.tag);
    if (!finished.tag.includes("LOGIN_FINISHED")) {
      throw new TuxlerSessionError(
        "login-rejected",
        loginRejectionMessage(finished.tag),
      );
    }
  } catch (error) {
    // A refused login hands the caller an error and no session, so nothing else
    // will ever close these: leaving them open leaked a socket per failure and
    // kept the process alive after `tuxler-proxy --once`.
    try {
      opened?.reader.destroy();
    } catch {
      // already gone
    }
    try {
      opened?.socket.destroy();
    } catch {
      // already gone
    }
    try {
      second?.destroy();
    } catch {
      // never dialled
    }
    throw asSessionError(error, stage);
  }

  const handshakeMs = Date.now() - started;
  const state = {
    phase: "connected" as SessionSnapshot["state"],
    clientIp: null as string | null,
    frames: [...opened.redirects, ...handshakeTags],
    account: emptyAccountState(),
    failure: null as SessionSnapshot["failure"],
    lastFrameAt: Date.now(),
    timevalSeconds: FALLBACK_TIMEVAL_SECONDS,
  };

  const socket = opened.socket;
  const reader = opened.reader;
  const secondSocket = second;

  // Peer assignments arrive here (`<C>n</C>`). They are read and discarded: the
  // session serves no peer traffic by itself. The socket is also the relay's data
  // channel, which an exit tunnel may borrow through `openDataChannel` below.
  secondSocket.on("data", () => {});
  secondSocket.on("error", () => {});

  let dataChannelBusy = false;
  let dataChannelClosed = false;
  const dataChannelClosedListeners = new Set<() => void>();

  secondSocket.once("close", () => {
    dataChannelClosed = true;
    dataChannelBusy = false;
    for (const listener of [...dataChannelClosedListeners]) {
      try {
        listener();
      } catch {
        // A witness, not a participant: a broken listener cannot stop the session.
      }
    }
    dataChannelClosedListeners.clear();
  });

  /** One tunnel at a time on the single second socket; never a queue. */
  const openDataChannel = (): Duplex | null => {
    if (dataChannelClosed || secondSocket.destroyed) return null;
    if (dataChannelBusy) return null;
    dataChannelBusy = true;
    return secondSocket;
  };

  const onDataChannelClosed = (listener: () => void): (() => void) => {
    if (dataChannelClosed) {
      listener();
      return () => {};
    }
    dataChannelClosedListeners.add(listener);
    return () => {
      dataChannelClosedListeners.delete(listener);
    };
  };

  const waiters = new Set<FrameWaiter>();

  /**
   * Resolves with the next frame the pump delivers that matches. Frames before the
   * call are not replayed: a caller asks, then acts, then waits.
   */
  const waitForFrame = (
    predicate: (frame: Frame) => boolean,
    timeoutMs = options.changeTimeoutMs ?? 25_000,
  ): Promise<Frame> =>
    new Promise<Frame>((resolve, reject) => {
      const waiter: FrameWaiter = {
        predicate,
        settle: (frame) => {
          clearTimeout(timer);
          waiters.delete(waiter);
          resolve(frame);
        },
        fail: (error) => {
          clearTimeout(timer);
          waiters.delete(waiter);
          reject(error);
        },
      };
      const timer = setTimeout(() => {
        waiters.delete(waiter);
        reject(new Error(`the relay sent no matching frame within ${timeoutMs} ms`));
      }, Math.max(1, timeoutMs));
    // Never `unref` a timeout that settles an awaited promise: the loop can drain
    // before it fires and the caller waits forever. Background timers (heartbeat,
    // reset poll, voice floor) keep their `unref`.
      waiters.add(waiter);
    });

  const record = (frame: Frame): void => {
    state.lastFrameAt = Date.now();
    if (!state.frames.includes(frame.tag) && state.frames.length < MAX_RECORDED_FRAMES) {
      state.frames.push(frame.tag);
    }
    if (frame.tag === "YOUR_IP") {
      const ip = readElement(frame.details, "ip") ?? readElement(frame.details, "ipAddress");
      if (ip !== null) state.clientIp = ip;
    }
    state.account = applyAccountFrame(state.account, frame);
    if (frame.tag === "TIMEVAL") {
      const seconds = Number.parseInt(frame.details, 10);
      if (Number.isFinite(seconds) && seconds > 0) {
        state.timevalSeconds = seconds;
        scheduleHeartbeat();
      }
    }
    for (const waiter of [...waiters]) {
      if (waiter.predicate(frame)) waiter.settle(frame);
    }
    options.onFrame?.(frame);
    if (frame.tag === "BANNED_IP_HOSTING") {
      fail(
        "hosting-banned",
        "the relay marked this egress IP as hosting (BANNED_IP_HOSTING); exit traffic is blocked",
      );
    }
  };

  const silenceMs = options.silenceMs ?? state.timevalSeconds * 1_000;
  let heartbeat: ReturnType<typeof setInterval> | null = null;
  let watchdog: ReturnType<typeof setInterval> | null = null;

  const sendBeat = (): void => {
    if (state.phase !== "connected" || socket.destroyed) return;
    socket.write(encodeClientFrame("I_AM_ALIVE"));
  };

  function scheduleHeartbeat(): void {
    if (heartbeat !== null) clearInterval(heartbeat);
    const seconds = options.heartbeatSeconds ?? Math.max(1, state.timevalSeconds - 10);
    heartbeat = setInterval(sendBeat, seconds * 1_000);
    (heartbeat as unknown as { unref?: () => void }).unref?.();
  }

  const fail = (reason: SessionFailureReason, message: string): void => {
    if (state.phase !== "connected") return;
    state.phase = "failed";
    state.failure = { reason, message };
    cleanup();
  };

  const cleanup = (): void => {
    if (heartbeat !== null) clearInterval(heartbeat);
    if (watchdog !== null) clearInterval(watchdog);
    heartbeat = null;
    watchdog = null;
    for (const waiter of [...waiters]) {
      waiter.fail(
        new TuxlerSessionError(
          state.failure?.reason ?? "socket-closed",
          state.failure?.message ?? "the relay session closed",
        ),
      );
    }
    reader.destroy();
    socket.destroy();
    secondSocket.destroy();
  };

  const stop = (): void => {
    if (state.phase === "connected") state.phase = "stopped";
    cleanup();
  };

  /**
   * Spend one change and return the reply. A change the relay never answers is the
   * relay's silence — the session is marked unhealthy so a caller cannot mistake it
   * for thin US supply and start retrying into a dead socket.
   */
  const requestChange = async (
    request: ChangeRequest = {},
    timeoutMs = options.changeTimeoutMs ?? 25_000,
  ): Promise<ChangeOutcome> => {
    if (state.phase !== "connected") {
      throw new TuxlerSessionError(
        state.failure?.reason ?? "socket-closed",
        state.failure?.message ?? "the relay session is not connected; no change was sent",
      );
    }
    const pending = waitForFrame((frame) => isChangeReplyTag(frame.tag), timeoutMs);
    socket.write(encodeClientFrame("CHANGE_IP_COUNTRY_CITY", encodeChangeRequest(request)));
    let frame: Frame;
    try {
      frame = await pending;
    } catch (error) {
      if (error instanceof TuxlerSessionError) throw error;
      const message = `the relay did not answer the change within ${timeoutMs} ms`;
      fail("relay-silent", message);
      throw new TuxlerSessionError("relay-silent", message);
    }
    return parseChangeReply(frame);
  };

  reader.onClose(() => fail("socket-closed", "the relay closed the control socket"));
  socket.on("error", (error: Error) => fail("socket-closed", `control socket error: ${error.message}`));

  scheduleHeartbeat();
  const checkSilence = (): void => {
    if (state.phase !== "connected") return;
    const limit = options.silenceMs ?? state.timevalSeconds * 1_000;
    if (Date.now() - state.lastFrameAt > limit) {
      fail("relay-silent", `the relay sent nothing for ${limit} ms`);
    }
  };
  watchdog = setInterval(checkSilence, Math.max(25, Math.min(1_000, Math.floor(silenceMs / 4))));
  (watchdog as unknown as { unref?: () => void }).unref?.();

  const pump = async (): Promise<void> => {
    while (state.phase === "connected") {
      try {
        record(await reader.nextFrame(120_000));
      } catch {
        return;
      }
    }
  };
  void pump();

  return {
    snapshot(): SessionSnapshot {
      return {
        state: state.phase,
        host: opened.host,
        handshakeMs,
        heartbeatSeconds:
          options.heartbeatSeconds ?? Math.max(1, state.timevalSeconds - 10),
        clientIp: state.clientIp,
        silentForMs:
          state.phase === "connected" ? Math.max(0, Date.now() - state.lastFrameAt) : null,
        frames: [...state.frames],
        account: { ...state.account },
        failure: state.failure,
      };
    },
    requestChange,
    waitForFrame,
    beat: sendBeat,
    openDataChannel,
    onDataChannelClosed,
    stop,
  };
}

function loginRejectionMessage(tag: string): string {
  return `the relay refused the login (${tag}); a wrong or missing password looks like this`;
}

function asSessionError(error: unknown, stage: SessionFailureReason): TuxlerSessionError {
  if (error instanceof TuxlerSessionError) return error;
  const message = error instanceof Error ? error.message : String(error);
  if (stage === "login-rejected") return new TuxlerSessionError(stage, loginRejectionMessage(message));
  return new TuxlerSessionError(stage, message);
}

/**
 * Dial the second socket on the host the session actually reached.
 *
 * `CONNECT_LIST` moves the session to a `serverN` host, and the relay's assigned
 * port exists only on that host. Dialling the original entry point is refused
 * (`ECONNREFUSED`), which reads as a broken client even though the relay is
 * healthy — the live relay showed exactly that.
 */
async function dialSecond(
  options: SessionOptions,
  host: string,
  port: number,
): Promise<Duplex> {
  if (options.transport !== undefined) {
    return options.transport(host).openSecond(port);
  }
  const transport = directTransport({
    host,
    port: options.port,
    resolve: options.resolveEndpoint,
    ...(options.proxy === undefined ? {} : { proxy: options.proxy }),
    ...(options.connectTimeoutMs === undefined
      ? {}
      : { connectTimeoutMs: options.connectTimeoutMs }),
  });
  return transport.openSecond(port);
}

async function openControl(
  options: SessionOptions,
  stageTimeoutMs: number,
): Promise<OpenedControl> {
  const redirects: string[] = [];
  /**
   * The servers the relay named, in the order it named them. `CONNECT_LIST` is a
   * list, not an instruction: one run was failed `redirect-failed` because the
   * single server we took from it refused the connection, while the others in the
   * same answer were never tried. A dead entry is skipped, never fatal.
   */
  const pending: string[] = [];
  let attempts = 0;
  let host = options.host;
  const maxAttempts = options.maxConnectAttempts ?? MAX_CONNECT_ATTEMPTS;

  while (attempts < maxAttempts) {
    attempts += 1;
    const target = pending.shift() ?? host;
    const isEntry = attempts === 1 && redirects.length === 0;
    host = target;

    const transport: Transport =
      options.transport?.(target) ??
      directTransport({
        host: target,
        port: options.port,
        resolve: options.resolveEndpoint,
        ...(options.proxy === undefined ? {} : { proxy: options.proxy }),
        ...(options.connectTimeoutMs === undefined
          ? {}
          : { connectTimeoutMs: options.connectTimeoutMs }),
      });
    let socket: Duplex;
    try {
      socket = await transport.openControl();
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      // Another server the relay named may still be up: try it before giving up.
      if (pending.length > 0) continue;
      throw new TuxlerSessionError(isEntry ? "connect-failed" : "redirect-failed", message);
    }

    const reader = new ControlReader(socket, { frameTimeoutMs: stageTimeoutMs });
    try {
      const first = await reader.nextFrame(stageTimeoutMs);
      if (first.tag !== "CONNECT_LIST") {
        reader.unshift(first);
        return { host: target, socket, reader, redirects };
      }
      if (redirects.length >= MAX_REDIRECTS) throw new Error("too many CONNECT_LIST redirects");
      const numbers = first.details
        .split(";")
        .map((value) => value.trim())
        .filter(Boolean);
      if (numbers.length === 0) throw new Error("the relay sent an empty CONNECT_LIST");
      redirects.push(first.tag);
      for (const number of numbers) pending.push(`server${number}.ipsharkk.com`);
      reader.destroy();
      socket.destroy();
    } catch (error) {
      reader.destroy();
      socket.destroy();
      throw error;
    }
  }

  throw new Error(
    `no relay server answered after ${attempts} attempts: ${[...redirects, host].join(" -> ")}`,
  );
}
