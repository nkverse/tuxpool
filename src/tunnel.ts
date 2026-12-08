/**
 * The Slot's Gateway, published on the operator's relay host.
 *
 * An Exit is usable only from the machine that opened its session, so the door
 * must live in the Slot. The runner therefore opens one outbound SSH reverse
 * tunnel per Slot and lets OpenSSH pick the relay-side port; nothing listens on
 * the runner's public interface. The allocated port is read from ssh's stderr
 * and becomes the Lease address.
 */
import { spawn as nodeSpawn, type ChildProcess, type SpawnOptions } from "node:child_process";

import type { GatewayAddress } from "./pool/protocol.ts";

/** The `v1` consumer runs on the relay host, so the published host is its loopback. */
const PUBLISHED_HOST = "127.0.0.1";

/** How long OpenSSH gets to connect and allocate the relay port. */
const ALLOCATE_TIMEOUT_MS = 15_000;

/** How long an explicitly requested port gets to prove ssh did not refuse it. */
const ACCEPT_TIMEOUT_MS = 500;

/** How long a SIGTERM gets before the child is killed outright. */
const STOP_TIMEOUT_MS = 2_000;

export type TunnelSpawn = (
  command: string,
  args: string[],
  options: SpawnOptions,
) => ChildProcess;

export interface TunnelConfig {
  /** The relay host the runner connects out to. */
  host: string;
  /** The account on the Gateway relay that owns the forward. */
  user: string;
  /** The Gateway relay's SSH port; omitted means the ssh default, 22. */
  port?: number;
  /** Identity file; pinned with `IdentitiesOnly=yes` when set. */
  keyPath?: string;
  /**
   * The Gateway relay-side bind address. Omitted keeps today's `0:<host>:<port>`
   * form, which sshd binds on loopback because `GatewayPorts=no` is always set.
   */
  bindHost?: string;
  /** The host the Gateway relay dials on this runner; the Gateway's loopback by default. */
  publishedHost?: string;
  /** A Gateway relay port to ask for; `0` or omitted lets ssh allocate one. */
  requestedPort?: number;
  /** Test seam; defaults to `child_process.spawn`. */
  spawn?: TunnelSpawn;
  /** How long to wait for the allocated-port line; defaults to 15 s. */
  allocateTimeoutMs?: number;
}

export interface TunnelOptions extends TunnelConfig {
  /** The loopback port the Slot's Gateway listens on. */
  gatewayPort: number;
  /** The Gateway relay admin port to reach through a loopback local forward. */
  adminPort?: number;
  /** The local loopback port for that forward; required with `adminPort`. */
  localAdminPort?: number;
  /** How long a requested port may run before it counts as accepted; 500 ms. */
  acceptTimeoutMs?: number;
  log?: (line: string) => void;
}

export interface Tunnel {
  /** The Gateway relay loopback address the reverse forward published. */
  address: GatewayAddress;
  /** Resolves when the ssh child exits, for any reason. */
  exited: Promise<void>;
  /** Ask ssh to stop and wait for it. Both forwards close with the one child. */
  close: () => Promise<void>;
}

function sshArgs(options: TunnelOptions): string[] {
  const bindHost = options.bindHost?.trim() ?? "";
  const publishedHost = options.publishedHost?.trim() || PUBLISHED_HOST;
  // The v1 form `0:host:port` stays untouched so local tests keep their contract;
  // Gateway relay mode names the loopback bind explicitly, which is what the
  // Gateway relay runbook's PermitListen rule checks.
  const bind =
    bindHost === "" && options.requestedPort === undefined
      ? "0"
      : `${bindHost === "" ? PUBLISHED_HOST : bindHost}:${options.requestedPort ?? 0}`;
  const args = [
    "-N",
    "-R",
    `${bind}:${publishedHost}:${options.gatewayPort}`,
    "-o",
    "ExitOnForwardFailure=yes",
    "-o",
    "BatchMode=yes",
    "-o",
    "StrictHostKeyChecking=accept-new",
    "-o",
    "ServerAliveInterval=15",
    "-o",
    "ServerAliveCountMax=3",
    // The forward is for this consumer alone: the Gateway relay must not open it
    // to the world, so a stranger can never reach the Gateway.
    "-o",
    "GatewayPorts=no",
  ];
  const keyPath = options.keyPath?.trim() ?? "";
  if (keyPath !== "") args.push("-o", "IdentitiesOnly=yes", "-i", keyPath);
  if (typeof options.port === "number" && Number.isInteger(options.port) && options.port > 0) {
    args.push("-p", String(options.port));
  }
  return args;
}

/** Stop the child, escalating only if it ignores the first signal. */
async function stop(child: ChildProcess, exited: Promise<void>): Promise<void> {
  if (child.exitCode !== null || child.signalCode !== null) {
    await exited;
    return;
  }
  child.kill("SIGTERM");
  const stopped = await Promise.race([
    exited.then(() => true),
    new Promise<boolean>((resolve) => {
      const timer = setTimeout(() => resolve(false), STOP_TIMEOUT_MS);
      timer.unref?.();
    }),
  ]);
  if (!stopped) {
    child.kill("SIGKILL");
    await exited;
  }
}

/**
 * Open one reverse tunnel and wait until ssh publishes the Gateway relay port.
 *
 * A blank host or user is a configuration answer, not a crash: it is refused
 * before any process starts. Once the child is running, any exit before the port
 * is known is a refusal too, so a bad key or unreachable Gateway relay shows as no
 * supply.
 *
 * An explicit requested port is not reported by ssh on success, so it counts as
 * accepted once the child has stayed up for `acceptTimeoutMs`; `ExitOnForwardFailure`
 * makes a collision exit at once, which is the retry signal.
 */
export function openTunnel(options: TunnelOptions): Promise<Tunnel> {
  const host = options.host.trim();
  const user = options.user.trim();
  if (host === "" || user === "") {
    return Promise.reject(new Error("the tunnel needs a relay host and user"));
  }
  if (options.adminPort !== undefined && options.localAdminPort === undefined) {
    return Promise.reject(new Error("the admin forward needs a local loopback port"));
  }

  const spawn = options.spawn ?? nodeSpawn;
  const gatewayPort = options.gatewayPort;
  const timeoutMs = options.allocateTimeoutMs ?? ALLOCATE_TIMEOUT_MS;
  const acceptMs = options.acceptTimeoutMs ?? ACCEPT_TIMEOUT_MS;
  const requestedPort = options.requestedPort ?? 0;
  const args = sshArgs(options);
  if (options.adminPort !== undefined) {
    args.push("-L", `127.0.0.1:${options.localAdminPort}:127.0.0.1:${options.adminPort}`);
  }
  args.push(`${user}@${host}`);

  let child: ChildProcess;
  try {
    child = spawn("ssh", args, { stdio: ["ignore", "ignore", "pipe"] });
  } catch (error) {
    return Promise.reject(error instanceof Error ? error : new Error(String(error)));
  }

  let done = false;
  let markExited: () => void = () => {};
  const exited = new Promise<void>((resolve) => {
    markExited = resolve;
  });
  const finish = (): void => {
    if (done) return;
    done = true;
    markExited();
  };
  child.once("close", finish);
  child.once("error", finish);

  return new Promise<Tunnel>((resolve, reject) => {
    let settled = false;
    let timer: NodeJS.Timeout | null = null;
    const clear = (): void => {
      if (timer !== null) clearTimeout(timer);
      timer = null;
    };
    const fail = (error: Error): void => {
      if (settled) return;
      settled = true;
      clear();
      child.kill("SIGKILL");
      reject(error);
    };
    const accept = (port: number): void => {
      if (settled) return;
      settled = true;
      clear();
      options.log?.(`Gateway relay port ${port} accepted`);
      resolve({
        address: { host: options.bindHost?.trim() || PUBLISHED_HOST, port },
        exited,
        close: () => stop(child, exited),
      });
    };

    if (requestedPort > 0) {
      // ssh prints nothing when it was given a port, so a child that stays up
      // past the settle window is the success signal. A collision exits at once.
      timer = setTimeout(() => accept(requestedPort), acceptMs);
      timer.unref?.();
    } else {
      timer = setTimeout(() => {
        fail(new Error(`ssh did not allocate a Gateway relay port within ${timeoutMs} ms`));
      }, timeoutMs);
      timer.unref?.();
    }

    const onLine = (line: string): void => {
      if (settled) return;
      const match = line.match(
        /Allocated port (\d+) for remote forward to [^:]+:(\d+)/,
      );
      if (match === null || Number(match[2]) !== gatewayPort) return;
      accept(Number(match[1]));
    };

    let buffer = "";
    child.stderr?.on("data", (chunk: Buffer) => {
      buffer += chunk.toString("utf8");
      const lines = buffer.split("\n");
      buffer = lines.pop() ?? "";
      for (const line of lines) onLine(line);
    });

    child.once("error", (error) => {
      fail(error instanceof Error ? error : new Error(String(error)));
    });
    child.once("close", (_code, signal) => {
      fail(
        new Error(
          requestedPort > 0
            ? `ssh exited before accepting the requested Gateway relay port (${signal ?? "code"})`
            : `ssh exited before allocating a Gateway relay port (${signal ?? "code"})`,
        ),
      );
    });
  });
}

