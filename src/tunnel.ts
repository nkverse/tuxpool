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
  /** The relay host account that owns the reverse forward. */
  user: string;
  /** The relay host's SSH port; omitted means the ssh default, 22. */
  port?: number;
  /** Identity file; pinned with `IdentitiesOnly=yes` when set. */
  keyPath?: string;
  /** Test seam; defaults to `child_process.spawn`. */
  spawn?: TunnelSpawn;
  /** How long to wait for the allocated-port line; defaults to 15 s. */
  allocateTimeoutMs?: number;
}

export interface TunnelOptions extends TunnelConfig {
  /** The loopback port the Slot's Gateway listens on. */
  gatewayPort: number;
  log?: (line: string) => void;
}

export interface Tunnel {
  /** The address the consumer dials: loopback on the relay host. */
  address: GatewayAddress;
  /** Resolves when the ssh child exits, for any reason. */
  exited: Promise<void>;
  /** Ask ssh to stop and wait for it. */
  close: () => Promise<void>;
}

function sshArgs(options: TunnelOptions): string[] {
  const args = [
    "-N",
    "-R",
    `0:${PUBLISHED_HOST}:${options.gatewayPort}`,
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
    // The forward is for this consumer alone: the relay must not open it to the
    // world, so a stranger can never reach the Gateway.
    "-o",
    "GatewayPorts=no",
  ];
  const keyPath = options.keyPath?.trim() ?? "";
  if (keyPath !== "") args.push("-o", "IdentitiesOnly=yes", "-i", keyPath);
  if (typeof options.port === "number" && Number.isInteger(options.port) && options.port > 0) {
    args.push("-p", String(options.port));
  }
  args.push(`${options.user.trim()}@${options.host.trim()}`);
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
 * Open one reverse tunnel and wait until ssh names the relay port it allocated.
 *
 * A blank host or user is a configuration answer, not a crash: it is refused
 * before any process starts. Once the child is running, any exit before the
 * allocated-port line is a refusal too, so a bad key or unreachable relay shows
 * as no supply.
 */
export function openTunnel(options: TunnelOptions): Promise<Tunnel> {
  const host = options.host.trim();
  const user = options.user.trim();
  if (host === "" || user === "") {
    return Promise.reject(new Error("the tunnel needs a relay host and user"));
  }

  const spawn = options.spawn ?? nodeSpawn;
  const gatewayPort = options.gatewayPort;
  const timeoutMs = options.allocateTimeoutMs ?? ALLOCATE_TIMEOUT_MS;
  const args = sshArgs(options);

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
    let allocated = false;
    let timer: NodeJS.Timeout;
    const fail = (error: Error): void => {
      if (allocated) return;
      allocated = true;
      clearTimeout(timer);
      child.kill("SIGKILL");
      reject(error);
    };

    timer = setTimeout(() => {
      fail(new Error(`ssh did not allocate a relay port within ${timeoutMs} ms`));
    }, timeoutMs);
    timer.unref?.();

    const onLine = (line: string): void => {
      if (allocated) return;
      const match = line.match(
        /Allocated port (\d+) for remote forward to 127\.0\.0\.1:(\d+)/,
      );
      if (match === null || Number(match[2]) !== gatewayPort) return;
      allocated = true;
      clearTimeout(timer);
      options.log?.(`relay allocated port ${match[1]}`);
      resolve({
        address: { host: PUBLISHED_HOST, port: Number(match[1]) },
        exited,
        close: () => stop(child, exited),
      });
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
      fail(new Error(`ssh exited before allocating a relay port (${signal ?? "code"})`));
    });
  });
}
