/**
 * Check the local tailnet path to the stable relay endpoint.
 *
 *   TUXPOOL_RELAY_STABLE_HOST=100.x.y.z node --import tsx scripts/check-tailnet.mts
 *
 * Verifies that tailscaled answers, that this machine has an IPv4 address, and
 * that the configured relay host and port accept a TCP connection. Each check
 * prints one line. A failure prints the command or step that fixes it, and the
 * process exits non-zero.
 */
import { spawnSync } from "node:child_process";
import net from "node:net";

const DEFAULT_PORT = 1080;
const CONNECT_TIMEOUT_MS = 3_000;
const COMMAND_TIMEOUT_MS = 5_000;

interface CommandResult {
  ok: boolean;
  text: string;
}

function run(command: string, args: string[]): CommandResult {
  const result = spawnSync(command, args, {
    encoding: "utf8",
    timeout: COMMAND_TIMEOUT_MS,
  });
  const stdout = result.stdout ?? "";
  const stderr = result.stderr ?? "";
  const text = `${stdout}\n${stderr}`.trim();
  if (result.error !== undefined) {
    return { ok: false, text: `${result.error.message}\n${text}`.trim() };
  }
  return { ok: result.status === 0, text };
}

function firstLine(text: string): string {
  return text.split("\n").map((line) => line.trim()).find((line) => line !== "") ?? "no output";
}

/** The fix a failed check should name, based on what tailscale reported. */
function fixFor(text: string): string {
  if (/spawnSync tailscale ENOENT|command not found/i.test(text)) {
    return "fix: install tailscale.";
  }
  if (
    /\btun\b|tstun|tailscale0|\/dev\/net\/tun|operation not permitted|no such device|device or resource busy/i.test(
      text,
    )
  ) {
    return "fix: reboot into the installed kernel; the running kernel lacks the tun module, so tailscale0 cannot be created.";
  }
  if (/logged out|not logged in|needs login|log in|login/i.test(text)) {
    return "fix: run `tailscale up` to log this machine in.";
  }
  return "fix: run `tailscale up`, then check `tailscale status` again.";
}

/** Resolve on connect, reject on error or after the short timeout. */
function probeTcp(host: string, port: number): Promise<void> {
  return new Promise((resolve, reject) => {
    const socket = net.connect({ host, port });
    let settled = false;
    const finish = (error?: Error): void => {
      if (settled) return;
      settled = true;
      socket.destroy();
      if (error === undefined) resolve();
      else reject(error);
    };
    socket.setTimeout(CONNECT_TIMEOUT_MS, () =>
      finish(new Error(`timed out after ${CONNECT_TIMEOUT_MS} ms`)),
    );
    socket.once("connect", () => finish());
    socket.once("error", (error) => finish(error));
  });
}

async function main(): Promise<number> {
  const host = process.env.TUXPOOL_RELAY_STABLE_HOST ?? "";
  const rawPort = process.env.TUXPOOL_RELAY_STABLE_PORT ?? "";
  if (host === "") {
    console.error("relay tcp: not checked (TUXPOOL_RELAY_STABLE_HOST is not set)");
    console.error("fix: set TUXPOOL_RELAY_STABLE_HOST to the stable relay address.");
    return 1;
  }
  const port = rawPort.trim() === "" ? DEFAULT_PORT : Number(rawPort);
  if (!Number.isInteger(port) || port < 1 || port > 65_535) {
    console.error(`relay tcp: not checked (TUXPOOL_RELAY_STABLE_PORT is not a port: ${rawPort})`);
    console.error(`fix: set TUXPOOL_RELAY_STABLE_PORT to a port such as ${DEFAULT_PORT}.`);
    return 1;
  }

  const status = run("tailscale", ["status"]);
  if (!status.ok) {
    console.error(`tailscale status: failed (${firstLine(status.text)})`);
    console.error(fixFor(status.text));
    return 1;
  }
  console.log("tailscale status: ok");

  const ip = run("tailscale", ["ip", "-4"]);
  const address = firstLine(ip.text);
  if (!ip.ok || net.isIP(address) !== 4) {
    const reason = ip.ok ? `no IPv4 address: ${address}` : firstLine(ip.text);
    console.error(`tailscale ip -4: failed (${reason})`);
    console.error(fixFor(ip.text));
    return 1;
  }
  console.log(`tailscale ip -4: ${address}`);

  try {
    await probeTcp(host, port);
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    console.error(`relay tcp ${host}:${port}: failed (${reason})`);
    return 1;
  }
  console.log(`relay tcp ${host}:${port}: connected`);
  return 0;
}

process.exitCode = await main();
