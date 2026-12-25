import assert from "node:assert/strict";
import { spawn as nodeSpawn, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import fsPromises from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";

import { startFakeProxy, type FakeProxy } from "../fixtures/fake-proxy.ts";
import type { TunnelSpawn } from "../tunnel.ts";
import type { VpnGateNode } from "./provider.ts";
import {
  createVpnTunnelSupervisor,
  type VpnTunnelHostForwarder,
  type VpnTunnelLifecycle,
  type VpnTunnelSupervisor,
  type VpnTunnelSupervisorOptions,
} from "./tunnel-supervisor.ts";

const FIXTURE = fileURLToPath(new URL("../fixtures/fake-vpn-command.mjs", import.meta.url));

interface LogEntry {
  event: string;
  command?: string;
  args?: string[];
  pid?: number;
  program?: string;
  signal?: string;
  code?: number;
  input?: string;
}

interface SpawnRecord {
  command: string;
  args: string[];
  child: ChildProcess;
}

interface FakeLifecycle {
  lifecycle: VpnTunnelLifecycle;
  emitSignal: (signal: "SIGINT" | "SIGTERM" | "SIGHUP") => void;
  emitExit: () => void;
  remainingSignalHandlers: () => number;
  remainingExitHandlers: () => number;
}

function makeFakeLifecycle(): FakeLifecycle {
  const signalHandlers = new Map<string, Set<() => void>>();
  const exitHandlers = new Set<() => void>();
  return {
    lifecycle: {
      onSignal(signal, handler) {
        const set = signalHandlers.get(signal) ?? new Set<() => void>();
        set.add(handler);
        signalHandlers.set(signal, set);
      },
      offSignal(signal, handler) {
        signalHandlers.get(signal)?.delete(handler);
      },
      onExit(handler) {
        exitHandlers.add(handler);
      },
      offExit(handler) {
        exitHandlers.delete(handler);
      },
    },
    emitSignal(signal) {
      for (const handler of [...(signalHandlers.get(signal) ?? [])]) handler();
    },
    emitExit() {
      for (const handler of [...exitHandlers]) handler();
    },
    remainingSignalHandlers() {
      let total = 0;
      for (const set of signalHandlers.values()) total += set.size;
      return total;
    },
    remainingExitHandlers() {
      return exitHandlers.size;
    },
  };
}

function fixtureNode(hostname = "us1.vpngate.net"): VpnGateNode {
  return {
    hostname,
    address: "192.0.2.10",
    score: 100,
    ping: 20,
    speed: 10_000_000,
    country: "United States",
    countryCode: "US",
    sessions: 1,
    uptime: 100,
    users: 1,
    traffic: 100,
    logType: "2weeks",
    operator: "academic",
    message: "ok",
    openVpnConfig:
      "client\ndev tun\nproto udp\nremote 192.0.2.10 1194\nnobind\npersist-key\npersist-tun\n",
  };
}

function listFiles(root: string): string[] {
  const out: string[] = [];
  const walk = (dir: string): void => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else out.push(full);
    }
  };
  walk(root);
  return out;
}

async function waitFor(predicate: () => boolean, timeoutMs = 2_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!predicate()) {
    if (Date.now() >= deadline) throw new Error("condition was not met in time");
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

function readLog(file: string): LogEntry[] {
  try {
    return fs
      .readFileSync(file, "utf8")
      .split("\n")
      .filter((line) => line.trim() !== "")
      .map((line) => JSON.parse(line) as LogEntry);
  } catch {
    return [];
  }
}

interface HarnessOptions {
  env?: Record<string, string>;
  refuseProxy?: boolean;
  targetBody?: string;
}

interface Harness {
  root: string;
  tempRoot: string;
  logPath: string;
  calls: Array<{ command: string; args: string[] }>;
  spawned: SpawnRecord[];
  proxies: FakeProxy[];
  forwarderTargets: Array<{ host: string; port: number }>;
  targetRequests: string[];
  spawn: TunnelSpawn;
  startForwarder: (target: { host: string; port: number }) => Promise<VpnTunnelHostForwarder>;
  makeSupervisor: (overrides?: Partial<VpnTunnelSupervisorOptions>) => VpnTunnelSupervisor;
  node: (hostname?: string) => VpnGateNode;
  log: () => LogEntry[];
  close: () => Promise<void>;
}

async function setupHarness(options: HarnessOptions = {}): Promise<Harness> {
  const root = await fsPromises.mkdtemp(path.join(os.tmpdir(), "tuxpool-vpn-supervisor-"));
  const tempRoot = path.join(root, "configs");
  await fsPromises.mkdir(tempRoot);
  const logPath = path.join(root, "commands.jsonl");
  const installedFile = path.join(root, "installed.txt");

  const targetRequests: string[] = [];
  const targetServer = http.createServer((request, response) => {
    targetRequests.push(`${request.method ?? "GET"} ${request.url ?? "/"}`);
    response.writeHead(200, { "content-type": "text/plain" });
    response.end(options.targetBody ?? "192.0.2.10");
  });
  await new Promise<void>((resolve) => targetServer.listen(0, "127.0.0.1", resolve));
  const targetAddress = targetServer.address();
  if (targetAddress === null || typeof targetAddress === "string") {
    throw new Error("fake readiness target has no port");
  }
  const targetPort = targetAddress.port;

  const calls: Array<{ command: string; args: string[] }> = [];
  const spawned: SpawnRecord[] = [];
  const spawn: TunnelSpawn = (command, args, spawnOptions) => {
    calls.push({ command, args });
    const child = nodeSpawn(process.execPath, [FIXTURE, command, ...args], {
      ...spawnOptions,
      env: {
        ...process.env,
        ...options.env,
        ...(spawnOptions.env ?? {}),
        FAKE_VPN_LOG: logPath,
        FAKE_VPN_INSTALLED_FILE: installedFile,
      },
    });
    spawned.push({ command, args, child });
    return child;
  };

  const proxies: FakeProxy[] = [];
  const forwarderTargets: Array<{ host: string; port: number }> = [];
  const startForwarder = async (target: {
    host: string;
    port: number;
  }): Promise<VpnTunnelHostForwarder> => {
    forwarderTargets.push(target);
    const proxy = await startFakeProxy({
      protocol: "socks5",
      ...(options.refuseProxy === true ? { refuse: true } : {}),
      forwardTo: { host: "127.0.0.1", port: targetPort },
    });
    proxies.push(proxy);
    let closed = false;
    return {
      host: "127.0.0.1",
      port: proxy.port,
      close: async () => {
        if (closed) return;
        closed = true;
        await proxy.close();
      },
      closeSync: () => {
        closed = true;
      },
    };
  };

  const supervisors: VpnTunnelSupervisor[] = [];
  const makeSupervisor = (
    overrides: Partial<VpnTunnelSupervisorOptions> = {},
  ): VpnTunnelSupervisor => {
    const supervisor = createVpnTunnelSupervisor({
      cap: 2,
      spawn,
      tempRoot,
      lifecycle: null,
      startForwarder,
      readinessTarget: { host: "192.0.2.10", port: 80 },
      readinessTimeoutMs: 3_000,
      readinessRetryMs: 25,
      readinessAttemptTimeoutMs: 1_000,
      ...overrides,
    });
    supervisors.push(supervisor);
    return supervisor;
  };

  return {
    root,
    tempRoot,
    logPath,
    calls,
    spawned,
    proxies,
    forwarderTargets,
    targetRequests,
    spawn,
    startForwarder,
    makeSupervisor,
    node: fixtureNode,
    log: () => readLog(logPath),
    close: async () => {
      for (const supervisor of supervisors) {
        try {
          await supervisor.cleanup();
        } catch {
          // Best effort teardown.
        }
      }
      for (const proxy of proxies) {
        try {
          await proxy.close();
        } catch {
          // Already closed by the supervisor.
        }
      }
      await new Promise<void>((resolve) => targetServer.close(() => resolve()));
      await fsPromises.rm(root, { recursive: true, force: true });
    },
  };
}

function spawnEvents(log: LogEntry[]): LogEntry[] {
  return log.filter((entry) => entry.event === "spawn");
}

function findSpawn(log: LogEntry[], program: string): LogEntry | undefined {
  return spawnEvents(log).find((entry) => entry.program === program);
}

function namespaceOps(log: LogEntry[]): { add: string[]; del: string[] } {
  const add: string[] = [];
  const del: string[] = [];
  for (const entry of spawnEvents(log)) {
    if (entry.command !== "sudo" || entry.args === undefined) continue;
    const args = entry.args;
    if (args[0] === "-n" && args[1] === "ip" && args[2] === "netns" && args[3] === "add") {
      add.push(args[4] ?? "");
    }
    if (args[0] === "-n" && args[1] === "ip" && args[2] === "netns" && args[3] === "del") {
      del.push(args[4] ?? "");
    }
  }
  return { add, del };
}

function childForProgram(h: Harness, program: string): SpawnRecord | undefined {
  return h.spawned.find(
    (entry) =>
      entry.args.includes(program) &&
      entry.args.includes("netns") &&
      entry.args.includes("exec"),
  );
}

function childStopped(entry: SpawnRecord | undefined): boolean {
  if (entry === undefined) return false;
  return entry.child.exitCode !== null || entry.child.signalCode !== null;
}

test("a configured node starts OpenVPN and microsocks and is ready only after SOCKS carries a request", async () => {
  const h = await setupHarness();
  try {
    const supervisor = h.makeSupervisor({ cap: 2 });
    const node = h.node("us1.vpngate.net");
    const result = await supervisor.acquireUsExit(node);
    assert.equal(result.status, "ready");
    if (result.status !== "ready") return;
    const tunnel = result.tunnel;
    assert.equal(result.reused, false);
    assert.equal(tunnel.identity, "vpngate:us1.vpngate.net");
    assert.equal(tunnel.hostname, "us1.vpngate.net");
    assert.equal(tunnel.role, "us-exit");
    assert.equal(tunnel.endpoint.protocol, "socks5");
    assert.equal(tunnel.endpoint.host, "127.0.0.1");
    assert.equal(tunnel.proxy.protocol, "socks5");
    assert.equal(tunnel.proxy.port, tunnel.endpoint.port);
    assert.equal(tunnel.health().state, "ready");
    await waitFor(() => {
      const log = h.log();
      return findSpawn(log, "openvpn") !== undefined && findSpawn(log, "microsocks") !== undefined;
    });

    const log = h.log();
    const openvpn = findSpawn(log, "openvpn");
    const microsocks = findSpawn(log, "microsocks");
    assert.ok(openvpn !== undefined, "OpenVPN was started through the spawn seam");
    assert.ok(microsocks !== undefined, "microsocks was started through the spawn seam");

    const openvpnArgs = openvpn.args ?? [];
    assert.ok(openvpnArgs.includes("ip"));
    assert.ok(openvpnArgs.includes("netns"));
    assert.ok(openvpnArgs.includes("exec"));
    assert.ok(openvpnArgs.includes(tunnel.namespace));
    assert.ok(openvpnArgs.includes("--config"));
    const configPath = openvpnArgs[openvpnArgs.indexOf("--config") + 1]!;
    assert.ok(configPath.startsWith(h.tempRoot), "the decoded config lives under tempRoot");
    assert.equal(fs.readFileSync(configPath, "utf8"), node.openVpnConfig);
    assert.ok(
      openvpnArgs.includes("--redirect-gateway") &&
        openvpnArgs[openvpnArgs.indexOf("--redirect-gateway") + 1] === "def1",
      "OpenVPN pushes all namespace traffic through the VPN Gate tunnel",
    );

    const microsocksArgs = microsocks.args ?? [];
    const microsocksHost = microsocksArgs[microsocksArgs.indexOf("-i") + 1]!;
    const microsocksPort = Number(microsocksArgs[microsocksArgs.indexOf("-p") + 1]);
    assert.deepEqual(h.forwarderTargets[0], {
      host: microsocksHost,
      port: microsocksPort,
    });
    assert.equal(h.proxies.length, 1);
    const proxy = h.proxies[0]!;
    assert.ok(proxy.requests.length >= 1, "the local SOCKS endpoint carried a CONNECT");
    assert.deepEqual(proxy.requests[0], { host: "192.0.2.10", port: 80 });
    assert.ok(
      h.targetRequests.some((request) => request.startsWith("GET ")),
      "the readiness request reached the target through the fake node",
    );
    assert.deepEqual(namespaceOps(log).add, [tunnel.namespace]);
    const entries = h.log().filter(
      (entry) => entry.event === "spawn" && entry.program === "openvpn",
    );
    assert.equal(entries.length, 1);
  } finally {
    await h.close();
  }
});

test("a second request for the same node reuses the tunnel without spawning another child", async () => {
  const h = await setupHarness();
  try {
    const supervisor = h.makeSupervisor({ cap: 2 });
    const node = h.node("us1.vpngate.net");
    const first = await supervisor.acquireUsExit(node);
    const second = await supervisor.acquireUsExit(node);
    assert.equal(first.status, "ready");
    assert.equal(second.status, "ready");
    if (first.status !== "ready" || second.status !== "ready") return;
    assert.equal(second.reused, true);
    assert.equal(second.tunnel.endpoint.port, first.tunnel.endpoint.port);
    assert.equal(second.tunnel.identity, first.tunnel.identity);
    await waitFor(() => {
      const log = h.log();
      return findSpawn(log, "openvpn") !== undefined && findSpawn(log, "microsocks") !== undefined;
    });
    const log = h.log();
    assert.equal(spawnEvents(log).filter((entry) => entry.program === "openvpn").length, 1);
    assert.equal(spawnEvents(log).filter((entry) => entry.program === "microsocks").length, 1);
    assert.equal(h.proxies.length, 1);
    assert.equal(supervisor.status().usExits, 1);
  } finally {
    await h.close();
  }
});

test("per-slot cap reserves one tunnel for VPN Gate egress and refuses beyond it by name", async () => {
  const h = await setupHarness();
  try {
    const reserved = h.makeSupervisor({ cap: 2 });
    const firstExit = await reserved.acquireUsExit(h.node("us1.vpngate.net"));
    assert.equal(firstExit.status, "ready");
    const overShare = await reserved.acquireUsExit(h.node("us2.vpngate.net"));
    assert.equal(overShare.status, "refused");
    if (overShare.status === "refused") {
      assert.equal(overShare.reason, "us-exit-cap-reached");
      assert.match(overShare.detail, /reserved for VPN Gate egress/);
    }
    assert.equal(reserved.status().usExitCapacity, 1);
    assert.equal(reserved.status().active, 1);

    const capped = h.makeSupervisor({ cap: 3 });
    const egress = await capped.acquireEgress(h.node("egress.vpngate.net"));
    assert.equal(egress.status, "ready");
    const us1 = await capped.acquireUsExit(h.node("us1.vpngate.net"));
    const us2 = await capped.acquireUsExit(h.node("us2.vpngate.net"));
    assert.equal(us1.status, "ready");
    assert.equal(us2.status, "ready");
    const us3 = await capped.acquireUsExit(h.node("us3.vpngate.net"));
    assert.equal(us3.status, "refused");
    if (us3.status === "refused") assert.equal(us3.reason, "cap-reached");

    const anotherEgress = await capped.acquireEgress(h.node("egress2.vpngate.net"));
    assert.equal(anotherEgress.status, "refused");
    if (anotherEgress.status === "refused") {
      assert.equal(anotherEgress.reason, "egress-limit-reached");
    }

    const roleConflict = await capped.acquireUsExit(h.node("egress.vpngate.net"));
    assert.equal(roleConflict.status, "refused");
    if (roleConflict.status === "refused") assert.equal(roleConflict.reason, "node-in-use");

    const status = capped.status();
    assert.equal(status.cap, 3);
    assert.equal(status.active, 3);
    assert.equal(status.usExits, 2);
    assert.equal(status.egress?.identity, "vpngate:egress.vpngate.net");
  } finally {
    await h.close();
  }
});

test("missing binaries trigger an install attempt before a tunnel starts", async () => {
  const h = await setupHarness({
    env: { FAKE_VPN_BINARIES: "", FAKE_VPN_INSTALL: "ok" },
  });
  try {
    const supervisor = h.makeSupervisor({ cap: 2 });
    const result = await supervisor.acquireUsExit(h.node());
    assert.equal(result.status, "ready");
    const installs = spawnEvents(h.log()).filter(
      (entry) =>
        entry.command === "sudo" &&
        entry.args !== undefined &&
        entry.args.includes("apt-get") &&
        entry.args.includes("install"),
    );
    assert.ok(installs.length >= 1, "an apt-get install attempt was made");
    assert.ok(installs[0]!.args!.includes("openvpn"));
    assert.ok(installs[0]!.args!.includes("microsocks"));
    await waitFor(() => {
      const log = h.log();
      return findSpawn(log, "openvpn") !== undefined && findSpawn(log, "microsocks") !== undefined;
    });
    assert.ok(findSpawn(h.log(), "openvpn") !== undefined);
    assert.ok(findSpawn(h.log(), "microsocks") !== undefined);
  } finally {
    await h.close();
  }
});

test("the package install command gets its own longer timeout", async () => {
  const h = await setupHarness({
    env: {
      FAKE_VPN_BINARIES: "",
      FAKE_VPN_INSTALL: "ok",
      FAKE_VPN_INSTALL_DELAY_MS: "2000",
    },
  });
  try {
    const supervisor = h.makeSupervisor({
      cap: 2,
      commandTimeoutMs: 1_000,
      installTimeoutMs: 6_000,
      readinessTimeoutMs: 3_000,
      readinessAttemptTimeoutMs: 1_000,
    });
    const result = await supervisor.acquireUsExit(h.node());
    assert.equal(result.status, "ready");
  } finally {
    await h.close();
  }
});

test("unavailable install, sudo or tun returns a named skip without failing the cycle", async () => {
  const installHarness = await setupHarness({
    env: { FAKE_VPN_BINARIES: "", FAKE_VPN_INSTALL: "fail" },
  });
  try {
    const supervisor = installHarness.makeSupervisor({ cap: 2 });
    const first = await supervisor.acquireUsExit(installHarness.node());
    assert.equal(first.status, "skipped");
    if (first.status === "skipped") {
      assert.equal(first.reason, "install-unavailable");
      assert.ok(first.detail.length > 0);
    }
    const attempts = spawnEvents(installHarness.log()).filter(
      (entry) => entry.args !== undefined && entry.args.includes("apt-get"),
    );
    assert.ok(attempts.length >= 1, "install was attempted before skipping");
    const second = await supervisor.acquireUsExit(installHarness.node("us2.vpngate.net"));
    assert.equal(second.status, "skipped");
    assert.equal(
      spawnEvents(installHarness.log()).filter(
        (entry) => entry.args !== undefined && entry.args.includes("apt-get"),
      ).length,
      attempts.length,
      "the failed preparation is remembered instead of retrying every request",
    );
    assert.equal(installHarness.log().some((entry) => entry.program === "openvpn"), false);
    assert.equal(supervisor.status().skip?.reason, "install-unavailable");
    assert.equal(supervisor.status().lastFailure, null);
  } finally {
    await installHarness.close();
  }

  const sudoHarness = await setupHarness({
    env: { FAKE_VPN_SUDO: "fail", FAKE_VPN_BINARIES: "openvpn,microsocks" },
  });
  try {
    const supervisor = sudoHarness.makeSupervisor({ cap: 2 });
    const result = await supervisor.acquireUsExit(sudoHarness.node());
    assert.equal(result.status, "skipped");
    if (result.status === "skipped") assert.equal(result.reason, "sudo-unavailable");
    assert.equal(sudoHarness.log().some((entry) => entry.program === "openvpn"), false);
    assert.equal(supervisor.status().skip?.reason, "sudo-unavailable");
  } finally {
    await sudoHarness.close();
  }

  const tunHarness = await setupHarness({
    env: { FAKE_VPN_BINARIES: "openvpn,microsocks", FAKE_VPN_TUN: "missing" },
  });
  try {
    const supervisor = tunHarness.makeSupervisor({ cap: 2 });
    const result = await supervisor.acquireUsExit(tunHarness.node());
    assert.equal(result.status, "skipped");
    if (result.status === "skipped") assert.equal(result.reason, "tun-unavailable");
    assert.equal(tunHarness.log().some((entry) => entry.program === "openvpn"), false);
    assert.equal(supervisor.status().skip?.reason, "tun-unavailable");
  } finally {
    await tunHarness.close();
  }
});

test("readiness waits for OpenVPN initialization instead of accepting the host route", async () => {
  const h = await setupHarness({
    env: { FAKE_VPN_OPENVPN_NO_INIT: "1" },
  });
  try {
    const supervisor = h.makeSupervisor({
      cap: 2,
      readinessTimeoutMs: 300,
      readinessRetryMs: 10,
      readinessAttemptTimeoutMs: 80,
    });
    const result = await supervisor.acquireUsExit(h.node("us1.vpngate.net"));
    assert.equal(result.status, "failed");
    if (result.status === "failed") {
      assert.equal(result.reason, "readiness-timeout");
      assert.match(result.detail, /OpenVPN initialization/i);
    }
    assert.equal(supervisor.status().active, 0);
    assert.deepEqual(listFiles(h.tempRoot), []);
  } finally {
    await h.close();
  }
});

test("readiness accepts a node exit IP that differs from the listed address", async () => {
  const h = await setupHarness({ targetBody: "203.0.113.99" });
  try {
    const supervisor = h.makeSupervisor({
      cap: 2,
      readinessTimeoutMs: 2_000,
      readinessRetryMs: 25,
      readinessAttemptTimeoutMs: 1_000,
    });
    const result = await supervisor.acquireUsExit(h.node("us1.vpngate.net"));
    assert.equal(result.status, "ready");
    if (result.status !== "ready") return;
    assert.equal(h.targetRequests.length > 0, true);
    assert.equal(supervisor.status().active, 1);
  } finally {
    await h.close();
  }
});

test("readiness rejects a response on the runner's direct egress IP", async () => {
  const h = await setupHarness({ targetBody: "203.0.113.50" });
  try {
    const supervisor = h.makeSupervisor({
      cap: 2,
      directEgressIp: "203.0.113.50",
      // Leave enough room for at least one full SOCKS probe to observe the
      // direct egress IP and be reported as the last readiness error.
      readinessTimeoutMs: 2_000,
      readinessRetryMs: 25,
      readinessAttemptTimeoutMs: 1_000,
    });
    const result = await supervisor.acquireUsExit(h.node("us1.vpngate.net"));
    assert.equal(result.status, "failed");
    if (result.status === "failed") {
      assert.equal(result.reason, "readiness-timeout");
      assert.match(result.detail, /direct egress IP 203\.0\.113\.50/);
    }
    assert.equal(supervisor.status().active, 0);
    assert.equal(supervisor.status().lastFailure?.identity, "vpngate:us1.vpngate.net");
  } finally {
    await h.close();
  }
});

test("readiness accepts a node exit IP that differs from the runner direct IP", async () => {
  const h = await setupHarness({ targetBody: "203.0.113.99" });
  try {
    const supervisor = h.makeSupervisor({
      cap: 2,
      directEgressIp: async () => "203.0.113.50",
      readinessTimeoutMs: 2_000,
      readinessRetryMs: 25,
      readinessAttemptTimeoutMs: 1_000,
    });
    const result = await supervisor.acquireUsExit(h.node("us1.vpngate.net"));
    assert.equal(result.status, "ready");
  } finally {
    await h.close();
  }
});

test("readiness failures are observable and clean up the tunnel they started", async () => {
  const h = await setupHarness({ refuseProxy: true });
  try {
    const supervisor = h.makeSupervisor({
      cap: 2,
      readinessTimeoutMs: 400,
      readinessRetryMs: 25,
      readinessAttemptTimeoutMs: 200,
    });
    const result = await supervisor.acquireUsExit(h.node("us1.vpngate.net"));
    assert.equal(result.status, "failed");
    if (result.status === "failed") {
      assert.equal(result.reason, "readiness-timeout");
      assert.match(result.detail, /SOCKS5 readiness/);
    }
    const status = supervisor.status();
    assert.equal(status.active, 0);
    assert.equal(status.tunnels.length, 0);
    assert.equal(status.lastFailure?.reason, "readiness-timeout");
    assert.equal(status.lastFailure?.identity, "vpngate:us1.vpngate.net");

    const log = h.log();
    const ops = namespaceOps(log);
    assert.equal(ops.add.length, 1);
    assert.deepEqual(ops.del, ops.add, "the namespace was deleted on readiness timeout");
    assert.ok(
      log.some((entry) => entry.event === "signal" && entry.program === "openvpn"),
      "OpenVPN was stopped",
    );
    assert.ok(
      log.some((entry) => entry.event === "signal" && entry.program === "microsocks"),
      "microsocks was stopped",
    );
    assert.deepEqual(listFiles(h.tempRoot), [], "temporary config files were removed");
  } finally {
    await h.close();
  }
});

test("an OpenVPN child that exits before readiness is a named observable failure", async () => {
  const h = await setupHarness({
    env: { FAKE_VPN_OPENVPN_EXIT_AFTER_MS: "20" },
    refuseProxy: true,
  });
  try {
    const supervisor = h.makeSupervisor({
      cap: 2,
      readinessTimeoutMs: 1_000,
      readinessRetryMs: 10,
      readinessAttemptTimeoutMs: 100,
    });
    const result = await supervisor.acquireUsExit(h.node());
    assert.equal(result.status, "failed");
    if (result.status === "failed") assert.equal(result.reason, "openvpn-exited");
    assert.equal(supervisor.status().lastFailure?.reason, "openvpn-exited");
    assert.equal(supervisor.status().active, 0);
    const ops = namespaceOps(h.log());
    assert.deepEqual(ops.del, ops.add);
    assert.deepEqual(listFiles(h.tempRoot), []);
  } finally {
    await h.close();
  }
});

test("the tunnel namespace receives DNS resolver config and cleanup removes it", async () => {
  const h = await setupHarness();
  try {
    const supervisor = h.makeSupervisor({ cap: 2 });
    const result = await supervisor.acquireUsExit(h.node());
    assert.equal(result.status, "ready");
    if (result.status !== "ready") return;
    const namespace = result.tunnel.namespace;
    const resolvPath = `/etc/netns/${namespace}/resolv.conf`;
    const tee = spawnEvents(h.log()).find(
      (entry) =>
        entry.command === "sudo" &&
        entry.args !== undefined &&
        entry.args.join(" ").includes(`tee ${resolvPath}`),
    );
    assert.ok(tee !== undefined, "the namespace resolver config was written with sudo");
    assert.match(
      tee.input ?? "",
      /nameserver 1\.1\.1\.1/,
      "the namespace resolver names a public DNS server reachable through the tunnel",
    );

    await supervisor.stop();
    const removed = spawnEvents(h.log()).some(
      (entry) =>
        entry.command === "sudo" &&
        entry.args !== undefined &&
        entry.args.join(" ").includes(`rm -rf /etc/netns/${namespace}`),
    );
    assert.equal(removed, true, "cleanup removes the namespace resolver directory");
  } finally {
    await h.close();
  }
});

test("the namespace resolver adopts VPN-pushed DNS servers", async () => {
  const h = await setupHarness({ env: { FAKE_VPN_OPENVPN_DNS: "10.9.8.7" } });
  try {
    const supervisor = h.makeSupervisor({ cap: 2 });
    const result = await supervisor.acquireUsExit(h.node());
    assert.equal(result.status, "ready");
    const tees = spawnEvents(h.log()).filter(
      (entry) =>
        entry.command === "sudo" &&
        entry.args !== undefined &&
        entry.args.join(" ").includes("tee /etc/netns/") &&
        entry.args.join(" ").endsWith("/resolv.conf"),
    );
    assert.equal(
      tees.some((entry) => (entry.input ?? "").includes("nameserver 10.9.8.7")),
      true,
      "the namespace resolver contains the DNS server pushed by OpenVPN",
    );
  } finally {
    await h.close();
  }
});

test("cycle-end cleanup stops both children, deletes the namespace and removes temp configs", async () => {
  const h = await setupHarness();
  try {
    const supervisor = h.makeSupervisor({ cap: 2 });
    const result = await supervisor.acquireUsExit(h.node());
    assert.equal(result.status, "ready");
    if (result.status !== "ready") return;
    const namespace = result.tunnel.namespace;
    assert.equal(listFiles(h.tempRoot).some((file) => file.endsWith("openvpn.conf")), true);
    await waitFor(() => {
      const log = h.log();
      return findSpawn(log, "openvpn") !== undefined && findSpawn(log, "microsocks") !== undefined;
    });
    const openvpn = childForProgram(h, "openvpn");
    const microsocks = childForProgram(h, "microsocks");

    await supervisor.stop();

    const log = h.log();
    for (const program of ["openvpn", "microsocks"]) {
      assert.ok(
        log.some((entry) => entry.event === "signal" && entry.program === program),
        `${program} received a stop signal`,
      );
    }
    assert.equal(childStopped(openvpn), true);
    assert.equal(childStopped(microsocks), true);
    assert.deepEqual(namespaceOps(log).del, [namespace]);
    assert.deepEqual(listFiles(h.tempRoot), []);
    const status = supervisor.status();
    assert.equal(status.stopped, true);
    assert.equal(status.active, 0);
    assert.deepEqual(status.tunnels, []);
    assert.equal(status.cleanup.state, "done");
    assert.equal(typeof status.cleanup.at, "number");
    assert.match(status.cleanup.detail ?? "", /stopped 1 tunnel/);
    assert.equal(supervisor.health(result.tunnel.identity), null);
  } finally {
    await h.close();
  }
});

test("signal cleanup stops children, deletes the namespace and removes temp configs", async () => {
  const h = await setupHarness();
  try {
    const fake = makeFakeLifecycle();
    let signalExit: string | null = null;
    const supervisor = h.makeSupervisor({
      cap: 2,
      lifecycle: fake.lifecycle,
      onSignalExit: (signal) => {
        signalExit = signal;
      },
    });
    const result = await supervisor.acquireUsExit(h.node());
    assert.equal(result.status, "ready");
    if (result.status !== "ready") return;
    await waitFor(() => {
      const log = h.log();
      return findSpawn(log, "openvpn") !== undefined && findSpawn(log, "microsocks") !== undefined;
    });
    assert.ok(fake.remainingSignalHandlers() > 0);
    assert.ok(fake.remainingExitHandlers() > 0);

    fake.emitSignal("SIGTERM");
    await waitFor(() => signalExit !== null);

    assert.equal(signalExit, "SIGTERM");
    const log = h.log();
    for (const program of ["openvpn", "microsocks"]) {
      assert.ok(
        log.some((entry) => entry.event === "signal" && entry.program === program),
        `${program} was stopped on signal`,
      );
    }
    assert.deepEqual(namespaceOps(log).del, [result.tunnel.namespace]);
    assert.deepEqual(listFiles(h.tempRoot), []);
    assert.equal(supervisor.status().stopped, true);
    assert.equal(fake.remainingSignalHandlers(), 0);
    assert.equal(fake.remainingExitHandlers(), 0);
  } finally {
    await h.close();
  }
});

test("process-exit cleanup stops children synchronously, deletes namespaces and removes temp configs", async () => {
  const h = await setupHarness();
  try {
    const fake = makeFakeLifecycle();
    const syncCalls: Array<{ command: string; args: string[] }> = [];
    const supervisor = h.makeSupervisor({
      cap: 2,
      lifecycle: fake.lifecycle,
      syncCommand: (command, args) => {
        syncCalls.push({ command, args });
      },
    });
    const result = await supervisor.acquireUsExit(h.node());
    assert.equal(result.status, "ready");
    if (result.status !== "ready") return;
    const openvpn = childForProgram(h, "openvpn");
    const microsocks = childForProgram(h, "microsocks");
    assert.equal(listFiles(h.tempRoot).length > 0, true);

    fake.emitExit();

    assert.ok(
      syncCalls.some(
        (call) =>
          call.command === "sudo" &&
          call.args.join(" ") === `-n ip netns del ${result.tunnel.namespace}`,
      ),
      "the namespace was deleted through the synchronous exit path",
    );
    assert.deepEqual(listFiles(h.tempRoot), []);
    await waitFor(() => childStopped(openvpn) && childStopped(microsocks));
    assert.equal(supervisor.status().stopped, true);
    assert.equal(supervisor.status().active, 0);
  } finally {
    await h.close();
  }
});

test("release frees capacity and cleans that tunnel", async () => {
  const h = await setupHarness();
  try {
    const supervisor = h.makeSupervisor({ cap: 2 });
    const egress = await supervisor.acquireEgress(h.node("egress.vpngate.net"));
    const exit = await supervisor.acquireUsExit(h.node("us1.vpngate.net"));
    assert.equal(egress.status, "ready");
    assert.equal(exit.status, "ready");
    assert.equal(supervisor.status().active, 2);
    assert.equal(supervisor.health("vpngate:egress.vpngate.net")?.state, "ready");

    const released = await supervisor.release("vpngate:egress.vpngate.net");
    assert.equal(released, true);
    assert.equal(supervisor.status().active, 1);
    assert.equal(supervisor.health("vpngate:egress.vpngate.net"), null);
    assert.deepEqual(listFiles(h.tempRoot).length >= 1, true);

    const replacement = await supervisor.acquireEgress(h.node("egress2.vpngate.net"));
    assert.equal(replacement.status, "ready");
    assert.equal(supervisor.status().active, 2);

    const secondRelease = await supervisor.release("vpngate:egress.vpngate.net");
    assert.equal(secondRelease, false);
  } finally {
    await h.close();
  }
});

test("a tunnel-down listener added after acquisition observes a dead ready tunnel", async () => {
  const h = await setupHarness();
  try {
    const supervisor = h.makeSupervisor({ cap: 2 });
    const result = await supervisor.acquireEgress(h.node("egress.vpngate.net"));
    assert.equal(result.status, "ready");
    if (result.status !== "ready") return;
    await waitFor(() => findSpawn(h.log(), "openvpn") !== undefined);
    const observed: Array<{ identity: string; detail: string }> = [];
    const unsubscribe = supervisor.addTunnelDownListener((health, detail) => {
      observed.push({ identity: health.identity, detail });
    });
    const openvpn = childForProgram(h, "openvpn");
    assert.ok(openvpn !== undefined);
    openvpn.child.kill("SIGKILL");
    await waitFor(() => observed.length === 1);
    assert.equal(observed[0]?.identity, "vpngate:egress.vpngate.net");
    assert.match(observed[0]?.detail ?? "", /openvpn/);
    assert.equal(supervisor.health("vpngate:egress.vpngate.net")?.state, "dead");
    unsubscribe();
  } finally {
    await h.close();
  }
});
