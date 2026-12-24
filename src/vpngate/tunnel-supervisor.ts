/**
 * One Slot's VPN Gate tunnel supervisor.
 *
 * Each tunnel decodes its OpenVPN configuration into a private temporary file,
 * creates its own Linux network namespace with a veth link to the host, starts
 * OpenVPN inside that namespace, starts microsocks bound to the namespace-side
 * veth address, and publishes a loopback-only TCP endpoint from the host. The
 * endpoint is ready only after a SOCKS5 CONNECT through it carries an HTTP
 * request through the node.
 *
 * The supervisor enforces one tunnel per VPN Gate node and the Slot's effective
 * tunnel cap with one tunnel always reserved for VPN Gate egress. Missing
 * binaries trigger one on-demand apt install; unavailable install, passwordless
 * sudo or the tun device is a named skip rather than a cycle failure, while
 * readiness failures are observable results and status. Cleanup stops children,
 * removes temporary configs, removes the rules it added and deletes namespaces
 * on cycle end, signal, process exit and readiness timeout.
 */
import {
  spawn as nodeSpawn,
  spawnSync as nodeSpawnSync,
  type ChildProcess,
  type SpawnOptions,
} from "node:child_process";
import dns from "node:dns/promises";
import fsSync from "node:fs";
import fs from "node:fs/promises";
import net from "node:net";
import os from "node:os";
import path from "node:path";

import {
  DEFAULT_VPN_TUNNEL_CAP,
  VPN_TUNNEL_CAP_MAX,
  VPN_TUNNEL_CAP_MIN,
  exitProxyKey,
} from "@tuxpool/protocol";

import type { TunnelSpawn } from "../tunnel.ts";
import { connectViaProxy } from "../tuxler/proxy.ts";
import { isLoopbackPeer } from "../tuxler/socks.ts";
import type { VpnGateNode } from "./provider.ts";

export type VpnTunnelRole = "egress" | "us-exit";

export type VpnTunnelSignal = "SIGINT" | "SIGTERM" | "SIGHUP";

export type VpnTunnelSkipReason =
  | "sudo-unavailable"
  | "install-unavailable"
  | "tun-unavailable";

type VpnTunnelRefusalReason =
  | "supervisor-stopped"
  | "invalid-node"
  | "node-in-use"
  | "cap-reached"
  | "us-exit-cap-reached"
  | "egress-limit-reached";

export type VpnTunnelFailureReason =
  | "config-failed"
  | "namespace-failed"
  | "network-setup-failed"
  | "endpoint-failed"
  | "openvpn-failed"
  | "microsocks-failed"
  | "openvpn-exited"
  | "microsocks-exited"
  | "readiness-timeout";

export type VpnTunnelState = "starting" | "ready" | "dead" | "failed" | "stopped";

export interface VpnTunnelEndpoint {
  protocol: "socks5";
  /** Loopback host only; the host-side endpoint is never exposed off-host. */
  host: string;
  port: number;
  url: string;
}

export interface VpnTunnelHealth {
  identity: string;
  hostname: string;
  role: VpnTunnelRole;
  state: VpnTunnelState;
  endpoint: VpnTunnelEndpoint | null;
  detail: string | null;
}

export interface VpnTunnel {
  /** Credential-free node identity: `vpngate:<HostName>`. */
  identity: string;
  hostname: string;
  role: VpnTunnelRole;
  endpoint: VpnTunnelEndpoint;
  /** Direct input for `connectViaProxy`. */
  proxy: { protocol: "socks5"; host: string; port: number };
  namespace: string;
  health: () => VpnTunnelHealth;
}

interface VpnTunnelAcquireReady {
  status: "ready";
  tunnel: VpnTunnel;
  /** True when this request joined an existing tunnel for the same node. */
  reused: boolean;
}

interface VpnTunnelAcquireRefused {
  status: "refused";
  reason: VpnTunnelRefusalReason;
  detail: string;
}

interface VpnTunnelAcquireSkipped {
  status: "skipped";
  reason: VpnTunnelSkipReason;
  detail: string;
}

interface VpnTunnelAcquireFailed {
  status: "failed";
  reason: VpnTunnelFailureReason;
  detail: string;
}

export type VpnTunnelAcquireResult =
  | VpnTunnelAcquireReady
  | VpnTunnelAcquireRefused
  | VpnTunnelAcquireSkipped
  | VpnTunnelAcquireFailed;

interface VpnTunnelStatusEntry extends VpnTunnelHealth {
  active: boolean;
}

export interface VpnTunnelSupervisorStatus {
  cap: number;
  /** Number of tunnel slots permanently reserved for VPN Gate egress. */
  egressReserved: 1;
  /** Concurrent US exit tunnel share: cap minus one reserved egress tunnel. */
  usExitCapacity: number;
  /** Tunnels currently starting or ready. */
  active: number;
  usExits: number;
  egress: VpnTunnelStatusEntry | null;
  tunnels: VpnTunnelStatusEntry[];
  skip: { reason: VpnTunnelSkipReason; detail: string } | null;
  lastFailure: {
    identity: string;
    reason: VpnTunnelFailureReason;
    detail: string;
    at: number;
  } | null;
  stopped: boolean;
}

export interface VpnTunnelHostForwarder {
  host: string;
  port: number;
  close: () => Promise<void>;
  closeSync?: () => void;
}

export interface VpnTunnelLifecycle {
  onSignal: (signal: VpnTunnelSignal, handler: () => void) => void;
  offSignal: (signal: VpnTunnelSignal, handler: () => void) => void;
  onExit: (handler: () => void) => void;
  offExit: (handler: () => void) => void;
}

export type VpnTunnelSyncCommand = (command: string, args: string[]) => void;

export interface VpnTunnelSupervisorOptions {
  /** Effective per-slot cap; defaults to the protocol default 32, clamped to 2..64. */
  cap?: number;
  /** Injected child-process seam; defaults to `child_process.spawn`. */
  spawn?: TunnelSpawn;
  log?: (line: string) => void;
  now?: () => number;
  /** Directory for per-tunnel temp configs; defaults to the OS temp directory. */
  tempRoot?: string;
  /** SOCKS CONNECT target used to prove the tunnel carries a request. */
  readinessTarget?: { host: string; port: number; path?: string };
  /** Total readiness window; defaults to 20 s. */
  readinessTimeoutMs?: number;
  /** Wait between readiness attempts; defaults to 250 ms. */
  readinessRetryMs?: number;
  /** Per-attempt SOCKS connect/request timeout; defaults to 3 s. */
  readinessAttemptTimeoutMs?: number;
  /** Timeout for preflight and namespace commands; defaults to 15 s. */
  commandTimeoutMs?: number;
  /** Timeout for the on-demand apt-get update and install; defaults to 180 s. */
  installTimeoutMs?: number;
  /** Time a child gets after SIGTERM before SIGKILL; defaults to 2 s. */
  stopTimeoutMs?: number;
  /** Test seam for the loopback host-side forwarder. */
  startForwarder?: (target: {
    host: string;
    port: number;
  }) => Promise<VpnTunnelHostForwarder>;
  /** Signal/exit hooks; `null` disables them (tests). */
  lifecycle?: VpnTunnelLifecycle | null;
  /** Called after async signal cleanup; defaults to exiting with 128+signal. */
  onSignalExit?: (signal: VpnTunnelSignal) => void;
  /** Synchronous command seam used by the process-exit cleanup path. */
  syncCommand?: VpnTunnelSyncCommand;
  /** Observes a formerly ready tunnel whose OpenVPN or microsocks child died. */
  onTunnelDown?: (health: VpnTunnelHealth, detail: string) => void;
  /** Logs child stdout/stderr lines for live diagnostics; defaults to env `TUXPOOL_VPN_DEBUG=1`. */
  debug?: boolean;
}

interface CommandResult {
  ok: boolean;
  code: number | null;
  signal: NodeJS.Signals | null;
  stdout: string;
  stderr: string;
  error: string | null;
}

interface ChildExit {
  code: number | null;
  signal: NodeJS.Signals | null;
  error: string | null;
  stderr: string;
}

interface RunningChild {
  child: ChildProcess;
  exited: Promise<ChildExit>;
  started: Promise<void>;
  exitInfo: ChildExit | null;
}

interface TunnelResources {
  namespace: string | null;
  createdNamespace: boolean;
  hostVeth: string | null;
  nsVeth: string | null;
  hostInterface: string | null;
  nsIp: string | null;
  addressIndex: number | null;
  dnsDir: string | null;
  dnsApplied: boolean;
  tempDir: string | null;
  openvpnReady: boolean;
  openvpnDns: string[];
  openvpn: RunningChild | null;
  microsocks: RunningChild | null;
  forwarder: VpnTunnelHostForwarder | null;
  iptablesRules: string[][];
  cleaning: boolean;
}

interface TunnelRecord {
  node: VpnGateNode;
  key: string;
  identity: string;
  role: VpnTunnelRole;
  state: VpnTunnelState;
  detail: string | null;
  endpoint: VpnTunnelEndpoint | null;
  tunnel: VpnTunnel | null;
  completion: Promise<VpnTunnelAcquireResult>;
  childExit: { label: string; exit: ChildExit } | null;
  resources: TunnelResources;
  cleanupPromise: Promise<void> | null;
}

interface EnvironmentOutcome {
  ready: boolean;
  reason?: VpnTunnelSkipReason;
  detail?: string;
}

class TunnelFailure extends Error {
  constructor(
    readonly reason: VpnTunnelFailureReason,
    readonly detail: string,
  ) {
    super(detail);
    this.name = "TunnelFailure";
  }
}

const PROCESS_SIGNALS: readonly VpnTunnelSignal[] = ["SIGINT", "SIGTERM", "SIGHUP"];
const SIGNAL_NUMBERS: Record<VpnTunnelSignal, number> = {
  SIGHUP: 1,
  SIGINT: 2,
  SIGTERM: 15,
};
const DEFAULT_READINESS_HOST = "api.ipify.org";
const DEFAULT_READINESS_PORT = 80;
const DEFAULT_READINESS_PATH = "/";
const DEFAULT_READINESS_TIMEOUT_MS = 20_000;
const DEFAULT_READINESS_RETRY_MS = 250;
const DEFAULT_READINESS_ATTEMPT_TIMEOUT_MS = 3_000;
const DEFAULT_COMMAND_TIMEOUT_MS = 15_000;
const DEFAULT_INSTALL_TIMEOUT_MS = 180_000;
const DEFAULT_STOP_TIMEOUT_MS = 2_000;
const MAX_CAPTURE_CHARS = 4096;
const MAX_DETAIL_CHARS = 400;
/** 64 /30 link-local subnets; the cap's maximum is 64 tunnels. */
const ADDRESS_SLOTS = 64;

function normalizeCap(raw: number | undefined): number {
  if (raw === undefined || !Number.isFinite(raw)) return DEFAULT_VPN_TUNNEL_CAP;
  const value = Math.trunc(raw);
  return Math.min(VPN_TUNNEL_CAP_MAX, Math.max(VPN_TUNNEL_CAP_MIN, value));
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function clampDetail(text: string): string {
  const clean = text.replace(/\s+/g, " ").trim();
  return clean.length > MAX_DETAIL_CHARS ? `${clean.slice(0, MAX_DETAIL_CHARS)}...` : clean;
}

function describeFailure(result: CommandResult): string {
  if (result.error !== null) return clampDetail(result.error);
  const stderr = result.stderr.trim();
  if (stderr !== "") return clampDetail(stderr);
  if (result.signal !== null) return `signal ${result.signal}`;
  return `exit ${result.code ?? "unknown"}`;
}

function formatChildExit(label: string, exit: ChildExit): string {
  const reason =
    exit.error !== null
      ? exit.error
      : exit.signal !== null
        ? `signal ${exit.signal}`
        : `exit ${exit.code ?? "unknown"}`;
  const stderr = exit.stderr.trim();
  return clampDetail(`${label} ${reason}${stderr === "" ? "" : `: ${stderr}`}`);
}

function processLifecycle(): VpnTunnelLifecycle {
  return {
    onSignal: (signal, handler) => {
      process.on(signal, handler);
    },
    offSignal: (signal, handler) => {
      process.off(signal, handler);
    },
    onExit: (handler) => {
      process.on("exit", handler);
    },
    offExit: (handler) => {
      process.off("exit", handler);
    },
  };
}

async function freeLoopbackPort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      if (address === null || typeof address === "string") {
        server.close();
        reject(new Error("the loopback port probe has no port"));
        return;
      }
      const port = address.port;
      server.close(() => resolve(port));
    });
  });
}

async function startLoopbackForwarder(target: {
  host: string;
  port: number;
}): Promise<VpnTunnelHostForwarder> {
  const sockets = new Set<net.Socket>();
  const server = net.createServer((client) => {
    const upstream = net.connect({ host: target.host, port: target.port });
    sockets.add(client);
    sockets.add(upstream);
    const drop = (): void => {
      client.destroy();
      upstream.destroy();
    };
    client.on("error", drop);
    upstream.on("error", drop);
    client.on("close", () => {
      sockets.delete(client);
      upstream.destroy();
    });
    upstream.on("close", () => {
      sockets.delete(upstream);
      client.destroy();
    });
    client.pipe(upstream);
    upstream.pipe(client);
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => resolve());
  });
  const address = server.address();
  if (address === null || typeof address === "string") {
    server.close();
    throw new Error("the host forwarder has no port");
  }
  return {
    host: "127.0.0.1",
    port: address.port,
    close: () =>
      new Promise<void>((resolve) => {
        for (const socket of sockets) socket.destroy();
        sockets.clear();
        server.close(() => resolve());
      }),
    closeSync: () => {
      for (const socket of sockets) socket.destroy();
      sockets.clear();
      server.close();
    },
  };
}

async function stopRunningChild(running: RunningChild, timeoutMs: number): Promise<void> {
  const { child, exited, exitInfo } = running;
  if (exitInfo !== null || child.exitCode !== null || child.signalCode !== null) {
    await exited;
    return;
  }
  child.kill("SIGTERM");
  const stopped = await Promise.race([
    exited.then(() => true),
    new Promise<boolean>((resolve) => {
      const timer = setTimeout(() => resolve(false), timeoutMs);
      timer.unref?.();
    }),
  ]);
  if (!stopped) {
    child.kill("SIGKILL");
    await exited;
  }
}

function deleteRuleArgs(rule: readonly string[]): string[] {
  const args = [...rule];
  const index = args.indexOf("-A");
  if (index !== -1) args[index] = "-D";
  return args;
}

export class VpnTunnelSupervisor {
  readonly cap: number;
  readonly usExitCapacity: number;

  private readonly spawn: TunnelSpawn;
  private readonly log: (line: string) => void;
  private readonly now: () => number;
  private readonly tempRoot: string;
  private readonly readinessTarget: { host: string; port: number; path: string };
  private readonly readinessTimeoutMs: number;
  private readonly readinessRetryMs: number;
  private readonly readinessAttemptTimeoutMs: number;
  private readonly commandTimeoutMs: number;
  private readonly installTimeoutMs: number;
  private readonly stopTimeoutMs: number;
  private readonly startForwarder: (
    target: { host: string; port: number },
  ) => Promise<VpnTunnelHostForwarder>;
  private readonly syncCommand: VpnTunnelSyncCommand;
  private readonly onSignalExit: (signal: VpnTunnelSignal) => void;
  private readonly debug: boolean;
  private readonly tunnelDownListeners = new Set<
    (health: VpnTunnelHealth, detail: string) => void
  >();
  private readonly lifecycle: VpnTunnelLifecycle | null;
  private readonly signalHandlers = new Map<VpnTunnelSignal, () => void>();
  private exitHandler: (() => void) | null = null;

  private readonly records = new Map<string, TunnelRecord>();
  private readonly usedAddresses = new Set<number>();
  private environmentPromise: Promise<EnvironmentOutcome> | null = null;
  private skip: { reason: VpnTunnelSkipReason; detail: string } | null = null;
  private lastFailure: VpnTunnelSupervisorStatus["lastFailure"] = null;
  private hostInterface: string | null = null;
  private forwardingEnabled = false;
  private stopped = false;
  private nextTunnelId = 0;
  private signalInFlight = false;

  constructor(options: VpnTunnelSupervisorOptions = {}) {
    this.cap = normalizeCap(options.cap);
    this.usExitCapacity = this.cap - 1;
    this.spawn = options.spawn ?? nodeSpawn;
    this.log = options.log ?? (() => {});
    this.now = options.now ?? Date.now;
    this.tempRoot = options.tempRoot ?? os.tmpdir();
    this.readinessTarget = {
      host: options.readinessTarget?.host ?? DEFAULT_READINESS_HOST,
      port: options.readinessTarget?.port ?? DEFAULT_READINESS_PORT,
      path: options.readinessTarget?.path ?? DEFAULT_READINESS_PATH,
    };
    this.readinessTimeoutMs = positiveOr(
      options.readinessTimeoutMs,
      DEFAULT_READINESS_TIMEOUT_MS,
    );
    this.readinessRetryMs = positiveOr(options.readinessRetryMs, DEFAULT_READINESS_RETRY_MS);
    this.readinessAttemptTimeoutMs = positiveOr(
      options.readinessAttemptTimeoutMs,
      DEFAULT_READINESS_ATTEMPT_TIMEOUT_MS,
    );
    this.commandTimeoutMs = positiveOr(options.commandTimeoutMs, DEFAULT_COMMAND_TIMEOUT_MS);
    this.installTimeoutMs = positiveOr(options.installTimeoutMs, DEFAULT_INSTALL_TIMEOUT_MS);
    this.stopTimeoutMs = positiveOr(options.stopTimeoutMs, DEFAULT_STOP_TIMEOUT_MS);
    this.startForwarder = options.startForwarder ?? startLoopbackForwarder;
    this.syncCommand =
      options.syncCommand ??
      ((command, args) => {
        nodeSpawnSync(command, args, { stdio: "ignore" });
      });
    this.onSignalExit =
      options.onSignalExit ??
      ((signal) => {
        process.exit(128 + SIGNAL_NUMBERS[signal]);
      });
    this.debug =
      options.debug ?? (process.env.TUXPOOL_VPN_DEBUG === "1");
    if (options.onTunnelDown !== undefined) {
      this.tunnelDownListeners.add(options.onTunnelDown);
    }
    this.lifecycle =
      options.lifecycle === null
        ? null
        : options.lifecycle ?? processLifecycle();
    this.attachLifecycle();
  }

  /**
   * Observe a formerly ready tunnel whose child died. Listeners may be added
   * after construction (for example once the Runner selects an egress tunnel);
   * the returned unsubscribe detaches only that listener.
   */
  addTunnelDownListener(
    listener: (health: VpnTunnelHealth, detail: string) => void,
  ): () => void {
    this.tunnelDownListeners.add(listener);
    return () => {
      this.tunnelDownListeners.delete(listener);
    };
  }

  /** Acquire tunneled access for VPN Gate egress. */
  acquireEgress(node: VpnGateNode): Promise<VpnTunnelAcquireResult> {
    return this.acquire(node, "egress");
  }

  /** Acquire tunneled access for a US VPN Gate exit. */
  acquireUsExit(node: VpnGateNode): Promise<VpnTunnelAcquireResult> {
    return this.acquire(node, "us-exit");
  }

  async acquire(node: VpnGateNode, role: VpnTunnelRole): Promise<VpnTunnelAcquireResult> {
    if (this.stopped) {
      return refused("supervisor-stopped", "the VPN tunnel supervisor is stopped");
    }
    const hostname = node.hostname.trim();
    const identity = exitProxyKey({
      source: "vpngate",
      protocol: "socks5",
      host: hostname,
      port: 0,
    });
    if (identity === null) {
      return refused("invalid-node", `invalid VPN Gate hostname "${hostname}"`);
    }
    const key = hostname.toLowerCase();
    const existing = this.records.get(key);
    if (existing !== undefined) {
      if (existing.state === "starting" || existing.state === "ready") {
        if (existing.role !== role) {
          return refused(
            "node-in-use",
            `${identity} is already tunneled as ${existing.role}`,
          );
        }
        const result = await existing.completion;
        if (result.status === "ready") return { ...result, reused: true };
        return result;
      }
      if (existing.cleanupPromise !== null) await existing.cleanupPromise;
      if (this.records.get(key) === existing) this.records.delete(key);
    }

    const active = [...this.records.values()].filter(
      (record) => record.state === "starting" || record.state === "ready",
    );
    const egressCount = active.filter((record) => record.role === "egress").length;
    const exitCount = active.filter((record) => record.role === "us-exit").length;
    if (role === "egress") {
      if (egressCount > 0) {
        return refused("egress-limit-reached", "the egress tunnel is already selected");
      }
      if (active.length >= this.cap) {
        return refused(
          "cap-reached",
          `tunnel cap ${this.cap} reached (${active.length} active)`,
        );
      }
    } else {
      if (active.length >= this.cap) {
        return refused(
          "cap-reached",
          `tunnel cap ${this.cap} reached (${active.length} active)`,
        );
      }
      if (exitCount >= this.usExitCapacity) {
        return refused(
          "us-exit-cap-reached",
          `US exit tunnel cap ${this.usExitCapacity} reached (one of ${this.cap} tunnels is reserved for VPN Gate egress)`,
        );
      }
    }

    let resolveCompletion!: (result: VpnTunnelAcquireResult) => void;
    const completion = new Promise<VpnTunnelAcquireResult>((resolve) => {
      resolveCompletion = resolve;
    });
    const record: TunnelRecord = {
      node,
      key,
      identity,
      role,
      state: "starting",
      detail: null,
      endpoint: null,
      tunnel: null,
      completion,
      childExit: null,
      resources: {
        namespace: null,
        createdNamespace: false,
        hostVeth: null,
        nsVeth: null,
        hostInterface: null,
        nsIp: null,
        addressIndex: null,
        dnsDir: null,
        dnsApplied: false,
        tempDir: null,
        openvpnReady: false,
        openvpnDns: [],
        openvpn: null,
        microsocks: null,
        forwarder: null,
        iptablesRules: [],
        cleaning: false,
      },
      cleanupPromise: null,
    };
    this.records.set(key, record);
    void this.startRecord(record).then(
      (result) => {
        if (record.state !== "ready" && this.records.get(key) === record) {
          this.records.delete(key);
        }
        resolveCompletion(result);
      },
      (error: unknown) => {
        const detail = clampDetail(messageOf(error));
        record.state = "failed";
        record.detail = detail;
        this.recordFailure(record, "readiness-timeout", detail);
        if (this.records.get(key) === record) this.records.delete(key);
        resolveCompletion({ status: "failed", reason: "readiness-timeout", detail });
      },
    );
    return completion;
  }

  /** Stop one tunnel by identity or hostname and free its capacity. */
  async release(target: string | VpnTunnel): Promise<boolean> {
    const key = this.lookupKey(target);
    if (key === null) return false;
    const record = this.records.get(key);
    if (record === undefined) return false;
    if (record.state === "starting") {
      try {
        await record.completion;
      } catch {
        // The acquisition failure already cleaned up on its own path.
      }
    }
    if (this.records.get(key) === record) this.records.delete(key);
    await this.stopResources(record, "stopped");
    this.log(`vpngate: tunnel ${record.identity} released`);
    return true;
  }

  /** Current health of a known tunnel. */
  health(target: string | VpnTunnel): VpnTunnelHealth | null {
    const key = this.lookupKey(target);
    if (key === null) return null;
    const record = this.records.get(key);
    if (record === undefined) return null;
    return this.healthOf(record);
  }

  /** The ready tunnel object for a node, for dial maps and liveness loops. */
  getTunnel(target: string | VpnTunnel): VpnTunnel | null {
    const key = this.lookupKey(target);
    if (key === null) return null;
    const record = this.records.get(key);
    if (record === undefined || record.tunnel === null) return null;
    if (record.state !== "starting" && record.state !== "ready") return null;
    return record.tunnel;
  }

  status(): VpnTunnelSupervisorStatus {
    const entries = [...this.records.values()].map((record) => {
      const health = this.healthOf(record);
      return {
        ...health,
        active: record.state === "starting" || record.state === "ready",
      };
    });
    const activeEntries = entries.filter((entry) => entry.active);
    const activeEgress = activeEntries.find((entry) => entry.role === "egress");
    const anyEgress = entries.find((entry) => entry.role === "egress");
    return {
      cap: this.cap,
      egressReserved: 1,
      usExitCapacity: this.usExitCapacity,
      active: activeEntries.length,
      usExits: activeEntries.filter((entry) => entry.role === "us-exit").length,
      egress: activeEgress ?? anyEgress ?? null,
      tunnels: entries,
      skip: this.skip === null ? null : { ...this.skip },
      lastFailure: this.lastFailure === null ? null : { ...this.lastFailure },
      stopped: this.stopped,
    };
  }

  /** Cycle-end cleanup: stop every tunnel and detach lifecycle handlers. */
  async cleanup(): Promise<void> {
    if (this.stopped) {
      const pending = [...this.records.values()].map((record) => record.cleanupPromise);
      await Promise.all(pending);
      return;
    }
    this.stopped = true;
    this.detachLifecycle();
    const records = [...this.records.values()];
    await Promise.all(records.map((record) => this.stopResources(record, "stopped")));
    this.records.clear();
  }

  /** Alias for cycle-end cleanup. */
  stop(): Promise<void> {
    return this.cleanup();
  }

  private lookupKey(target: string | VpnTunnel): string | null {
    if (typeof target !== "string") {
      const hostname = target.hostname.trim().toLowerCase();
      return hostname === "" ? null : hostname;
    }
    const raw = target.trim();
    if (raw === "") return null;
    const hostname = raw.startsWith("vpngate:") ? raw.slice("vpngate:".length) : raw;
    const key = hostname.toLowerCase();
    return key === "" ? null : key;
  }

  private healthOf(record: TunnelRecord): VpnTunnelHealth {
    return {
      identity: record.identity,
      hostname: record.node.hostname,
      role: record.role,
      state: record.state,
      endpoint: record.state === "ready" ? record.endpoint : null,
      detail: record.detail,
    };
  }

  private attachLifecycle(): void {
    if (this.lifecycle === null) return;
    for (const signal of PROCESS_SIGNALS) {
      const handler = (): void => {
        void this.handleSignal(signal);
      };
      this.signalHandlers.set(signal, handler);
      this.lifecycle.onSignal(signal, handler);
    }
    this.exitHandler = () => {
      this.cleanupSync();
    };
    this.lifecycle.onExit(this.exitHandler);
  }

  private detachLifecycle(): void {
    if (this.lifecycle === null) return;
    for (const [signal, handler] of this.signalHandlers) {
      this.lifecycle.offSignal(signal, handler);
    }
    this.signalHandlers.clear();
    if (this.exitHandler !== null) {
      this.lifecycle.offExit(this.exitHandler);
      this.exitHandler = null;
    }
  }

  private async handleSignal(signal: VpnTunnelSignal): Promise<void> {
    if (this.signalInFlight) return;
    this.signalInFlight = true;
    try {
      await this.cleanup();
    } finally {
      this.signalInFlight = false;
      this.onSignalExit(signal);
    }
  }

  private cleanupSync(): void {
    this.stopped = true;
    this.detachLifecycle();
    for (const record of this.records.values()) {
      const resources = record.resources;
      record.state = "stopped";
      record.endpoint = null;
      resources.cleaning = true;
      for (const running of [resources.openvpn, resources.microsocks]) {
        if (running === null) continue;
        try {
          if (running.exitInfo === null) running.child.kill("SIGKILL");
        } catch {
          // Best effort on process exit.
        }
      }
      try {
        resources.forwarder?.closeSync?.();
      } catch {
        // Best effort on process exit.
      }
      for (const rule of [...resources.iptablesRules].reverse()) {
        try {
          this.syncCommand("sudo", ["-n", "iptables", ...deleteRuleArgs(rule)]);
        } catch {
          // Best effort on process exit.
        }
      }
      if (resources.dnsDir !== null) {
        try {
          this.syncCommand("sudo", ["-n", "rm", "-rf", resources.dnsDir]);
        } catch {
          // Best effort on process exit.
        }
      }
      if (resources.tempDir !== null) {
        try {
          fsSync.rmSync(resources.tempDir, { recursive: true, force: true });
        } catch {
          // Best effort on process exit.
        }
      }
      if (resources.createdNamespace && resources.namespace !== null) {
        try {
          this.syncCommand("sudo", ["-n", "ip", "netns", "del", resources.namespace]);
        } catch {
          // Best effort on process exit.
        }
      }
      if (resources.addressIndex !== null) {
        this.usedAddresses.delete(resources.addressIndex);
      }
    }
    this.records.clear();
  }

  private ensureEnvironment(): Promise<EnvironmentOutcome> {
    if (this.environmentPromise === null) {
      this.environmentPromise = this.prepareEnvironment();
    }
    return this.environmentPromise;
  }

  private async prepareEnvironment(): Promise<EnvironmentOutcome> {
    const skip = (
      reason: VpnTunnelSkipReason,
      detail: string,
    ): EnvironmentOutcome => {
      const outcome: EnvironmentOutcome = { ready: false, reason, detail };
      this.skip = { reason, detail };
      this.log(`vpngate: tunnels skipped (${reason}): ${detail}`);
      return outcome;
    };

    const sudo = await this.runCommand("sudo", ["-n", "true"]);
    if (!sudo.ok) {
      return skip(
        "sudo-unavailable",
        `passwordless sudo is unavailable: ${describeFailure(sudo)}`,
      );
    }

    const tun = await this.runCommand("sh", ["-c", "test -c /dev/net/tun"]);
    if (!tun.ok) {
      return skip("tun-unavailable", `/dev/net/tun is unavailable: ${describeFailure(tun)}`);
    }

    const missing: string[] = [];
    for (const binary of ["openvpn", "microsocks"]) {
      const check = await this.binaryAvailable(binary);
      if (!check) missing.push(binary);
    }
    if (missing.length === 0) return { ready: true };

    const installOptions = { timeoutMs: this.installTimeoutMs };
    const update = await this.runCommand(
      "sudo",
      ["-n", "apt-get", "update", "-qq"],
      installOptions,
    );
    const install = await this.runCommand(
      "sudo",
      ["-n", "apt-get", "install", "-y", "-qq", "openvpn", "microsocks"],
      {
        ...installOptions,
        env: { ...process.env, DEBIAN_FRONTEND: "noninteractive" },
      },
    );
    if (!update.ok || !install.ok) {
      const failed = !update.ok ? update : install;
      return skip(
        "install-unavailable",
        `installing OpenVPN and microsocks failed: ${describeFailure(failed)}`,
      );
    }
    for (const binary of ["openvpn", "microsocks"]) {
      if (!(await this.binaryAvailable(binary))) {
        return skip(
          "install-unavailable",
          `${binary} is still unavailable after install`,
        );
      }
    }
    return { ready: true };
  }

  private async binaryAvailable(binary: string): Promise<boolean> {
    const result = await this.runCommand("sh", [
      "-c",
      `command -v ${binary} >/dev/null 2>&1`,
    ]);
    return result.ok;
  }

  private runCommand(
    command: string,
    args: string[],
    options: { env?: NodeJS.ProcessEnv; input?: string; timeoutMs?: number } = {},
  ): Promise<CommandResult> {
    const timeoutMs = options.timeoutMs ?? this.commandTimeoutMs;
    let child: ChildProcess;
    try {
      const spawnOptions: SpawnOptions = {
        stdio: [options.input === undefined ? "ignore" : "pipe", "pipe", "pipe"],
      };
      if (options.env !== undefined) spawnOptions.env = options.env;
      child = this.spawn(command, args, spawnOptions);
      if (options.input !== undefined) {
        child.stdin?.on("error", () => {
          // The child may exit before reading all input; close handles status.
        });
        child.stdin?.end(options.input);
      }
    } catch (error) {
      return Promise.resolve({
        ok: false,
        code: null,
        signal: null,
        stdout: "",
        stderr: "",
        error: messageOf(error),
      });
    }
    return new Promise<CommandResult>((resolve) => {
      let stdout = "";
      let stderr = "";
      let settled = false;
      let timer: NodeJS.Timeout | null = null;
      const finish = (result: CommandResult): void => {
        if (settled) return;
        settled = true;
        if (timer !== null) clearTimeout(timer);
        resolve(result);
      };
      child.stdout?.on("data", (chunk: Buffer | string) => {
        if (stdout.length < MAX_CAPTURE_CHARS) stdout += chunk.toString();
      });
      child.stderr?.on("data", (chunk: Buffer | string) => {
        if (stderr.length < MAX_CAPTURE_CHARS) stderr += chunk.toString();
      });
      child.once("error", (error) => {
        finish({
          ok: false,
          code: null,
          signal: null,
          stdout,
          stderr,
          error: error.message,
        });
      });
      child.once("close", (code, signal) => {
        finish({ ok: code === 0, code, signal, stdout, stderr, error: null });
      });
      timer = setTimeout(() => {
        try {
          child.kill("SIGKILL");
        } catch {
          // The command may already have exited.
        }
        finish({
          ok: false,
          code: null,
          signal: "SIGKILL",
          stdout,
          stderr,
          error: `${command} timed out after ${timeoutMs} ms`,
        });
      }, timeoutMs);
    });
  }

  private async startRecord(record: TunnelRecord): Promise<VpnTunnelAcquireResult> {
    const environment = await this.ensureEnvironment();
    if (!environment.ready) {
      record.state = "failed";
      record.detail = environment.detail ?? "tunnel environment unavailable";
      return {
        status: "skipped",
        reason: environment.reason ?? "install-unavailable",
        detail: record.detail,
      };
    }
    try {
      const endpoint = await this.launchTunnel(record);
      record.state = "ready";
      record.endpoint = endpoint;
      record.detail = null;
      const tunnel: VpnTunnel = {
        identity: record.identity,
        hostname: record.node.hostname,
        role: record.role,
        endpoint,
        proxy: { protocol: "socks5", host: endpoint.host, port: endpoint.port },
        namespace: record.resources.namespace ?? "",
        health: () => this.health(record.identity) ?? this.healthOf(record),
      };
      record.tunnel = tunnel;
      this.log(
        `vpngate: tunnel ${record.identity} ready on ${endpoint.host}:${endpoint.port}`,
      );
      return { status: "ready", tunnel, reused: false };
    } catch (error) {
      const failure =
        error instanceof TunnelFailure
          ? error
          : new TunnelFailure("readiness-timeout", clampDetail(messageOf(error)));
      record.state = "failed";
      record.detail = failure.detail;
      record.endpoint = null;
      await this.stopResources(record, "failed");
      this.recordFailure(record, failure.reason, failure.detail);
      this.log(
        `vpngate: tunnel ${record.identity} failed (${failure.reason}): ${failure.detail}`,
      );
      return { status: "failed", reason: failure.reason, detail: failure.detail };
    }
  }

  private async launchTunnel(record: TunnelRecord): Promise<VpnTunnelEndpoint> {
    const resources = record.resources;
    const node = record.node;

    let tempDir: string;
    try {
      tempDir = await fs.mkdtemp(path.join(this.tempRoot, "tpx-"));
      resources.tempDir = tempDir;
      const configPath = path.join(tempDir, "openvpn.conf");
      await fs.writeFile(configPath, node.openVpnConfig, { encoding: "utf8", mode: 0o600 });
    } catch (error) {
      throw new TunnelFailure(
        "config-failed",
        `could not write the OpenVPN config: ${clampDetail(messageOf(error))}`,
      );
    }
    const configPath = path.join(tempDir, "openvpn.conf");

    const id = this.nextTunnelId;
    this.nextTunnelId += 1;
    const namespace = `tpx-${process.pid.toString(36)}-${id.toString(36)}`;
    const vethSuffix = `${(process.pid % 1296).toString(36)}${id.toString(36)}`;
    const hostVeth = `tpxh${vethSuffix}`.slice(0, 15);
    const nsVeth = `tpxn${vethSuffix}`.slice(0, 15);
    resources.namespace = namespace;
    resources.hostVeth = hostVeth;
    resources.nsVeth = nsVeth;

    let addressIndex = -1;
    for (let index = 0; index < ADDRESS_SLOTS; index += 1) {
      if (!this.usedAddresses.has(index)) {
        addressIndex = index;
        break;
      }
    }
    if (addressIndex === -1) {
      throw new TunnelFailure(
        "network-setup-failed",
        "no free tunnel address slot (all 64 are in use)",
      );
    }
    this.usedAddresses.add(addressIndex);
    resources.addressIndex = addressIndex;
    const hostIp = `169.254.${addressIndex * 4}.1`;
    const nsIp = `169.254.${addressIndex * 4}.2`;
    resources.nsIp = nsIp;

    const hostInterface = await this.detectHostInterface();
    resources.hostInterface = hostInterface;

    if (!this.forwardingEnabled) {
      await this.sudoChecked(
        ["sysctl", "-w", "net.ipv4.ip_forward=1"],
        "network-setup-failed",
        "enable IP forwarding",
      );
      this.forwardingEnabled = true;
    }

    const addNamespace = await this.runCommand("sudo", [
      "-n",
      "ip",
      "netns",
      "add",
      namespace,
    ]);
    if (!addNamespace.ok) {
      throw new TunnelFailure(
        "namespace-failed",
        `creating namespace ${namespace} failed: ${describeFailure(addNamespace)}`,
      );
    }
    resources.createdNamespace = true;

    await this.sudoIp(["-n", namespace, "link", "set", "lo", "up"], "bring up loopback");
    await this.sudoIp(
      ["link", "add", hostVeth, "type", "veth", "peer", "name", nsVeth],
      "create veth pair",
    );
    await this.sudoIp(
      ["link", "set", nsVeth, "netns", namespace],
      "move veth into namespace",
    );
    await this.sudoIp(
      ["-n", namespace, "addr", "add", `${nsIp}/30`, "dev", nsVeth],
      "assign namespace veth address",
    );
    await this.sudoIp(["-n", namespace, "link", "set", nsVeth, "up"], "bring up namespace veth");
    await this.sudoIp(
      ["addr", "add", `${hostIp}/30`, "dev", hostVeth],
      "assign host veth address",
    );
    await this.sudoIp(["link", "set", hostVeth, "up"], "bring up host veth");
    await this.sudoIp(
      ["-n", namespace, "route", "add", "default", "via", hostIp, "dev", nsVeth],
      "add namespace default route",
    );

    await this.addIptablesRule(
      resources,
      [
        "-t",
        "nat",
        "-A",
        "POSTROUTING",
        "-s",
        `${nsIp}/32`,
        "-o",
        hostInterface,
        "-j",
        "MASQUERADE",
      ],
      "add namespace NAT rule",
    );
    await this.addIptablesRule(
      resources,
      ["-A", "FORWARD", "-i", hostVeth, "-j", "ACCEPT"],
      "allow namespace forwarding",
    );
    await this.addIptablesRule(
      resources,
      [
        "-A",
        "FORWARD",
        "-o",
        hostVeth,
        "-m",
        "conntrack",
        "--ctstate",
        "RELATED,ESTABLISHED",
        "-j",
        "ACCEPT",
      ],
      "allow established return traffic",
    );

    // A network namespace has its own loopback, so the host's
    // systemd-resolved stub at 127.0.0.53 is unreachable inside it. ip netns
    // exec bind-mounts /etc/netns/<namespace>/resolv.conf over /etc/resolv.conf
    // when present; without it hostname dials through microsocks fail with a
    // generic SOCKS5 CONNECT error even though IP readiness passes.
    await this.configureNamespaceDns(resources, namespace);

    resources.openvpn = this.spawnTunnelChild(
      "sudo",
      [
        "-n",
        "ip",
        "netns",
        "exec",
        namespace,
        "openvpn",
        "--cd",
        tempDir,
        "--config",
        configPath,
        // VPN Gate's generated configs omit redirect-gateway; without it the
        // namespace default route via the host veth stays in use and the local
        // SOCKS endpoint would exit on the runner's own IP instead of the node.
        "--redirect-gateway",
        "def1",
      ],
      "openvpn",
      record,
    );
    try {
      await resources.openvpn.started;
    } catch (error) {
      throw new TunnelFailure(
        "openvpn-failed",
        `could not start openvpn: ${clampDetail(messageOf(error))}`,
      );
    }

    await this.waitForOpenvpnInit(record);
    if (
      !record.resources.dnsApplied &&
      record.resources.dnsDir !== null &&
      record.resources.openvpnDns.length > 0
    ) {
      await this.writeNamespaceResolver(
        record.resources.dnsDir,
        record.resources.openvpnDns,
      );
      record.resources.dnsApplied = true;
      if (this.debug && record.resources.namespace !== null) {
        const namespace = record.resources.namespace;
        const cat = await this.runCommand("sudo", [
          "-n",
          "ip",
          "netns",
          "exec",
          namespace,
          "cat",
          "/etc/resolv.conf",
        ]);
        const lookup = await this.runCommand("sudo", [
          "-n",
          "ip",
          "netns",
          "exec",
          namespace,
          "getent",
          "hosts",
          "api.ipify.org",
        ]);
        this.log(
          `vpngate: namespace ${namespace} dns servers=${record.resources.openvpnDns.join(",")} ` +
            `cat="${clampDetail(cat.stdout)}" getent ok=${lookup.ok} ` +
            `out="${clampDetail(lookup.stdout)}" err="${clampDetail(lookup.stderr)}"`,
        );
      }
    }

    const nsPort = await freeLoopbackPort();
    resources.microsocks = this.spawnTunnelChild(
      "sudo",
      [
        "-n",
        "ip",
        "netns",
        "exec",
        namespace,
        "microsocks",
        "-i",
        nsIp,
        "-p",
        String(nsPort),
      ],
      "microsocks",
      record,
    );
    try {
      await resources.microsocks.started;
    } catch (error) {
      throw new TunnelFailure(
        "microsocks-failed",
        `could not start microsocks: ${clampDetail(messageOf(error))}`,
      );
    }

    let forwarder: VpnTunnelHostForwarder;
    try {
      forwarder = await this.startForwarder({ host: nsIp, port: nsPort });
    } catch (error) {
      throw new TunnelFailure(
        "endpoint-failed",
        `could not publish the host SOCKS endpoint: ${clampDetail(messageOf(error))}`,
      );
    }
    resources.forwarder = forwarder;
    const host = forwarder.host.trim();
    if (!isLoopbackPeer(host)) {
      throw new TunnelFailure(
        "endpoint-failed",
        `the host SOCKS endpoint must bind loopback, got ${host || "an empty host"}`,
      );
    }
    if (!Number.isInteger(forwarder.port) || forwarder.port < 1 || forwarder.port > 65_535) {
      throw new TunnelFailure(
        "endpoint-failed",
        `the host SOCKS endpoint has an invalid port ${String(forwarder.port)}`,
      );
    }
    const endpoint: VpnTunnelEndpoint = {
      protocol: "socks5",
      host,
      port: forwarder.port,
      url: `socks5h://${host}:${forwarder.port}`,
    };
    await this.waitForReadiness(record, endpoint);
    return endpoint;
  }

  private async configureNamespaceDns(
    resources: TunnelResources,
    namespace: string,
  ): Promise<void> {
    const dir = `/etc/netns/${namespace}`;
    const mkdir = await this.runCommand("sudo", ["-n", "mkdir", "-p", dir]);
    if (!mkdir.ok) {
      throw new TunnelFailure(
        "network-setup-failed",
        `creating namespace DNS directory failed: ${describeFailure(mkdir)}`,
      );
    }
    resources.dnsDir = dir;
    await this.writeNamespaceResolver(dir, ["1.1.1.1", "8.8.8.8"]);
    if (this.debug) {
      const check = await this.runCommand("sudo", [
        "-n",
        "ip",
        "netns",
        "exec",
        namespace,
        "cat",
        "/etc/resolv.conf",
      ]);
      this.log(
        `vpngate: namespace ${namespace} resolv.conf check ok=${check.ok} ` +
          `stdout="${clampDetail(check.stdout)}" stderr="${clampDetail(check.stderr)}"`,
      );
    }
  }

  private async writeNamespaceResolver(
    dir: string,
    servers: readonly string[],
  ): Promise<void> {
    const input = `${servers.map((server) => `nameserver ${server}`).join("\n")}\n`;
    const write = await this.runCommand(
      "sudo",
      ["-n", "tee", `${dir}/resolv.conf`],
      { input },
    );
    if (!write.ok) {
      throw new TunnelFailure(
        "network-setup-failed",
        `writing namespace DNS resolver failed: ${describeFailure(write)}`,
      );
    }
  }

  private async detectHostInterface(): Promise<string> {
    if (this.hostInterface !== null) return this.hostInterface;
    const result = await this.runCommand("ip", ["route", "show", "default"]);
    if (!result.ok) {
      throw new TunnelFailure(
        "network-setup-failed",
        `could not read the host default route: ${describeFailure(result)}`,
      );
    }
    const match = /\bdev\s+(\S+)/.exec(result.stdout);
    if (match === null) {
      throw new TunnelFailure(
        "network-setup-failed",
        "the host has no default route interface for tunnel NAT",
      );
    }
    this.hostInterface = match[1]!;
    return this.hostInterface;
  }

  private async sudoIp(args: string[], label: string): Promise<void> {
    await this.sudoChecked(["ip", ...args], "network-setup-failed", label);
  }

  private async sudoChecked(
    args: string[],
    reason: VpnTunnelFailureReason,
    label: string,
  ): Promise<void> {
    const result = await this.runCommand("sudo", ["-n", ...args]);
    if (!result.ok) {
      throw new TunnelFailure(reason, `${label} failed: ${describeFailure(result)}`);
    }
  }

  private async addIptablesRule(
    resources: TunnelResources,
    rule: string[],
    label: string,
  ): Promise<void> {
    const result = await this.runCommand("sudo", ["-n", "iptables", ...rule]);
    if (!result.ok) {
      throw new TunnelFailure(
        "network-setup-failed",
        `${label} failed: ${describeFailure(result)}`,
      );
    }
    resources.iptablesRules.push([...rule]);
  }

  private spawnTunnelChild(
    command: string,
    args: string[],
    label: "openvpn" | "microsocks",
    record: TunnelRecord,
  ): RunningChild {
    let child: ChildProcess;
    try {
      child = this.spawn(command, args, { stdio: ["ignore", "pipe", "pipe"] });
    } catch (error) {
      throw new TunnelFailure(
        label === "openvpn" ? "openvpn-failed" : "microsocks-failed",
        `could not start ${label}: ${clampDetail(messageOf(error))}`,
      );
    }
    let resolveExited!: (exit: ChildExit) => void;
    const exited = new Promise<ChildExit>((resolve) => {
      resolveExited = resolve;
    });
    let resolveStarted!: () => void;
    let rejectStarted!: (error: Error) => void;
    const started = new Promise<void>((resolve, reject) => {
      resolveStarted = resolve;
      rejectStarted = reject;
    });
    // An error can arrive before any caller awaits started; prevent an
    // unhandled rejection while the acquire path still observes it.
    started.catch(() => {});
    const running: RunningChild = { child, exited, started, exitInfo: null };
    let stderr = "";
    let stdout = "";
    const onOutput = (source: "stdout" | "stderr", chunk: Buffer | string): void => {
      const text = chunk.toString();
      if (source === "stderr" && stderr.length < MAX_CAPTURE_CHARS) stderr += text;
      if (source === "stdout" && label === "openvpn" && stdout.length < MAX_CAPTURE_CHARS) {
        stdout += text;
        if (stdout.includes("Initialization Sequence Completed")) {
          record.resources.openvpnReady = true;
        }
        for (const match of stdout.matchAll(/dhcp-option DNS ([0-9a-fA-F:.]+)/g)) {
          const server = match[1] ?? "";
          if (net.isIP(server) !== 0 && !record.resources.openvpnDns.includes(server)) {
            record.resources.openvpnDns.push(server);
          }
        }
      }
      if (!this.debug) return;
      for (const line of text.split(/\r?\n/)) {
        const trimmed = line.trim();
        if (trimmed !== "") {
          this.log(`vpngate: ${label} ${record.identity} ${source}: ${clampDetail(trimmed)}`);
        }
      }
    };
    child.stdout?.on("data", (chunk: Buffer | string) => onOutput("stdout", chunk));
    child.stderr?.on("data", (chunk: Buffer | string) => onOutput("stderr", chunk));
    const finish = (exit: ChildExit): void => {
      if (running.exitInfo !== null) return;
      const full: ChildExit = {
        ...exit,
        stderr: stderr.trim().slice(0, MAX_DETAIL_CHARS),
      };
      running.exitInfo = full;
      resolveExited(full);
      this.onTunnelChildExit(record, label, full);
    };
    child.once("spawn", () => {
      resolveStarted();
    });
    child.once("error", (error) => {
      const failure = error instanceof Error ? error : new Error(String(error));
      rejectStarted(failure);
      finish({ code: null, signal: null, error: failure.message, stderr: "" });
    });
    child.once("close", (code, signal) => {
      finish({ code, signal, error: null, stderr: "" });
    });
    return running;
  }

  private onTunnelChildExit(
    record: TunnelRecord,
    label: "openvpn" | "microsocks",
    exit: ChildExit,
  ): void {
    if (record.resources.cleaning || this.stopped) return;
    if (record.state === "starting") {
      if (record.childExit === null) record.childExit = { label, exit };
      return;
    }
    if (record.state !== "ready") return;
    const reason: VpnTunnelFailureReason =
      label === "openvpn" ? "openvpn-exited" : "microsocks-exited";
    const detail = formatChildExit(label, exit);
    record.state = "dead";
    record.detail = detail;
    record.endpoint = null;
    this.recordFailure(record, reason, detail);
    this.log(`vpngate: tunnel ${record.identity} died (${reason}): ${detail}`);
    const tunnel = record.tunnel;
    void this.stopResources(record, "dead").then(() => {
      if (tunnel === null) return;
      for (const listener of [...this.tunnelDownListeners]) {
        try {
          listener(tunnel.health(), detail);
        } catch (error) {
          this.log(`vpngate: onTunnelDown failed (${clampDetail(messageOf(error))})`);
        }
      }
    });
  }

  private async waitForOpenvpnInit(record: TunnelRecord): Promise<void> {
    const timeoutMs = this.readinessTimeoutMs;
    const deadline = Date.now() + timeoutMs;
    for (;;) {
      if (record.resources.openvpnReady) return;
      if (this.stopped || record.resources.cleaning) {
        throw new TunnelFailure(
          "readiness-timeout",
          "the supervisor stopped during OpenVPN initialization",
        );
      }
      if (record.childExit !== null) {
        const { label, exit } = record.childExit;
        throw new TunnelFailure(
          label === "openvpn" ? "openvpn-exited" : "microsocks-exited",
          formatChildExit(label, exit),
        );
      }
      const remaining = deadline - Date.now();
      if (remaining <= 0) {
        throw new TunnelFailure(
          "readiness-timeout",
          `OpenVPN initialization did not complete within ${timeoutMs} ms`,
        );
      }
      await new Promise((resolve) =>
        setTimeout(resolve, Math.max(1, Math.min(this.readinessRetryMs, remaining))),
      );
    }
  }

  private async waitForReadiness(
    record: TunnelRecord,
    endpoint: VpnTunnelEndpoint,
  ): Promise<void> {
    const timeoutMs = this.readinessTimeoutMs;
    const deadline = Date.now() + timeoutMs;
    let lastError = "no readiness attempt completed";
    for (;;) {
      if (this.stopped || record.resources.cleaning) {
        throw new TunnelFailure("readiness-timeout", "the supervisor stopped during readiness");
      }
      if (record.childExit !== null) {
        const { label, exit } = record.childExit;
        throw new TunnelFailure(
          label === "openvpn" ? "openvpn-exited" : "microsocks-exited",
          formatChildExit(label, exit),
        );
      }
      const remaining = deadline - Date.now();
      if (remaining <= 0) {
        throw new TunnelFailure(
          "readiness-timeout",
          `SOCKS5 readiness through the node failed within ${timeoutMs} ms: ${lastError}`,
        );
      }
      if (!record.resources.openvpnReady) {
        lastError = "OpenVPN initialization did not complete";
        await new Promise((resolve) =>
          setTimeout(resolve, Math.max(1, Math.min(this.readinessRetryMs, remaining))),
        );
        continue;
      }
      try {
        if (
          !record.resources.dnsApplied &&
          record.resources.dnsDir !== null &&
          record.resources.openvpnDns.length > 0
        ) {
          await this.writeNamespaceResolver(
            record.resources.dnsDir,
            record.resources.openvpnDns,
          );
          record.resources.dnsApplied = true;
          if (this.debug && record.resources.namespace !== null) {
            const namespace = record.resources.namespace;
            const cat = await this.runCommand("sudo", [
              "-n",
              "ip",
              "netns",
              "exec",
              namespace,
              "cat",
              "/etc/resolv.conf",
            ]);
            const lookup = await this.runCommand("sudo", [
              "-n",
              "ip",
              "netns",
              "exec",
              namespace,
              "getent",
              "hosts",
              "api.ipify.org",
            ]);
            this.log(
              `vpngate: namespace ${namespace} dns servers=${record.resources.openvpnDns.join(",")} ` +
                `cat="${clampDetail(cat.stdout)}" getent ok=${lookup.ok} ` +
                `out="${clampDetail(lookup.stdout)}" err="${clampDetail(lookup.stderr)}"`,
            );
          }
        }
        await this.probeReadiness(
          endpoint,
          Math.max(1, Math.min(this.readinessAttemptTimeoutMs, remaining)),
        );
        if (record.childExit !== null) continue;
        return;
      } catch (error) {
        lastError = clampDetail(messageOf(error));
      }
      if (Date.now() >= deadline) continue;
      await new Promise((resolve) =>
        setTimeout(resolve, Math.max(1, Math.min(this.readinessRetryMs, deadline - Date.now()))),
      );
    }
  }

  private async probeReadiness(
    endpoint: VpnTunnelEndpoint,
    timeoutMs: number,
  ): Promise<void> {
    // Resolve the echo hostname on the host before handing an IP to microsocks:
    // the namespace resolver is new and may still be waiting for the tunnel,
    // while the readiness check only needs to prove the tunnel's egress IP.
    let targetHost = this.readinessTarget.host;
    if (net.isIP(targetHost) === 0) {
      const resolved = await dns.lookup(targetHost, { family: 4 });
      targetHost = resolved.address;
    }
    const socket = await connectViaProxy(
      { protocol: "socks5", host: endpoint.host, port: endpoint.port },
      { host: targetHost, port: this.readinessTarget.port },
      timeoutMs,
    );
    await new Promise<void>((resolve, reject) => {
      let settled = false;
      let timer: NodeJS.Timeout | null = null;
      let raw = "";
      const cleanup = (): void => {
        if (timer !== null) clearTimeout(timer);
        socket.off("data", onData);
        socket.off("error", onError);
        socket.off("end", onEnd);
        socket.off("close", onClose);
      };
      const succeed = (): void => {
        if (settled) return;
        settled = true;
        cleanup();
        socket.destroy();
        resolve();
      };
      const fail = (error: Error): void => {
        if (settled) return;
        settled = true;
        cleanup();
        socket.destroy();
        reject(error);
      };
      const onData = (chunk: Buffer): void => {
        raw += chunk.toString("utf8");
        const split = raw.indexOf("\r\n\r\n");
        if (split === -1) return;
        const body = raw.slice(split + 4);
        const trace = /(?:^|\n)ip=([^\s]+)/.exec(body);
        const observed = trace !== null && net.isIP(trace[1]!.trim()) !== 0
          ? trace[1]!.trim()
          : net.isIP(body.trim()) !== 0
            ? body.trim()
            : null;
        if (observed === null) return;
        if (this.debug) {
          this.log(`vpngate: readiness echo observed=${observed}`);
        }
        succeed();
      };
      const onError = (error: Error): void => fail(error);
      const onEnd = (): void => fail(new Error("the readiness target closed without a response"));
      const onClose = (): void =>
        fail(new Error("the readiness target closed without a response"));
      timer = setTimeout(
        () => fail(new Error(`readiness request timed out after ${timeoutMs} ms`)),
        timeoutMs,
      );
      socket.on("data", onData);
      socket.once("error", onError);
      socket.once("end", onEnd);
      socket.once("close", onClose);
      socket.write(
        `GET ${this.readinessTarget.path} HTTP/1.0\r\nHost: ${this.readinessTarget.host}\r\nConnection: close\r\n\r\n`,
      );
    });
  }

  private stopResources(record: TunnelRecord, finalState: VpnTunnelState): Promise<void> {
    if (record.cleanupPromise !== null) return record.cleanupPromise;
    record.state = finalState;
    record.endpoint = null;
    const resources = record.resources;
    resources.cleaning = true;
    const run = async (): Promise<void> => {
      const openvpn = resources.openvpn;
      const microsocks = resources.microsocks;
      resources.openvpn = null;
      resources.microsocks = null;
      if (openvpn !== null) {
        try {
          await stopRunningChild(openvpn, this.stopTimeoutMs);
        } catch (error) {
          this.log(
            `vpngate: stopping openvpn for ${record.identity} failed (${clampDetail(messageOf(error))})`,
          );
        }
      }
      if (microsocks !== null) {
        try {
          await stopRunningChild(microsocks, this.stopTimeoutMs);
        } catch (error) {
          this.log(
            `vpngate: stopping microsocks for ${record.identity} failed (${clampDetail(messageOf(error))})`,
          );
        }
      }
      const forwarder = resources.forwarder;
      resources.forwarder = null;
      if (forwarder !== null) {
        try {
          await forwarder.close();
        } catch (error) {
          this.log(
            `vpngate: closing the host endpoint for ${record.identity} failed (${clampDetail(messageOf(error))})`,
          );
        }
      }
      const rules = resources.iptablesRules;
      resources.iptablesRules = [];
      for (const rule of [...rules].reverse()) {
        const result = await this.runCommand("sudo", [
          "-n",
          "iptables",
          ...deleteRuleArgs(rule),
        ]);
        if (!result.ok) {
          this.log(
            `vpngate: removing an iptables rule for ${record.identity} failed (${describeFailure(result)})`,
          );
        }
      }
      if (resources.createdNamespace && resources.namespace !== null) {
        resources.createdNamespace = false;
        const result = await this.runCommand("sudo", [
          "-n",
          "ip",
          "netns",
          "del",
          resources.namespace,
        ]);
        if (!result.ok) {
          this.log(
            `vpngate: deleting namespace ${resources.namespace} failed (${describeFailure(result)})`,
          );
          if (resources.hostVeth !== null) {
            await this.runCommand("sudo", ["-n", "ip", "link", "del", resources.hostVeth]);
          }
        }
      }
      if (resources.dnsDir !== null) {
        const dnsDir = resources.dnsDir;
        resources.dnsDir = null;
        const result = await this.runCommand("sudo", ["-n", "rm", "-rf", dnsDir]);
        if (!result.ok) {
          this.log(
            `vpngate: removing namespace DNS directory ${dnsDir} failed (${describeFailure(result)})`,
          );
        }
      }
      if (resources.tempDir !== null) {
        const tempDir = resources.tempDir;
        resources.tempDir = null;
        try {
          await fs.rm(tempDir, { recursive: true, force: true });
        } catch (error) {
          this.log(
            `vpngate: removing temp config for ${record.identity} failed (${clampDetail(messageOf(error))})`,
          );
        }
      }
      if (resources.addressIndex !== null) {
        this.usedAddresses.delete(resources.addressIndex);
        resources.addressIndex = null;
      }
    };
    record.cleanupPromise = run().catch((error: unknown) => {
      this.log(
        `vpngate: cleanup for ${record.identity} failed (${clampDetail(messageOf(error))})`,
      );
    });
    return record.cleanupPromise;
  }

  private recordFailure(
    record: TunnelRecord,
    reason: VpnTunnelFailureReason,
    detail: string,
  ): void {
    this.lastFailure = {
      identity: record.identity,
      reason,
      detail,
      at: this.now(),
    };
  }
}

function refused(
  reason: VpnTunnelRefusalReason,
  detail: string,
): VpnTunnelAcquireRefused {
  return { status: "refused", reason, detail };
}

function positiveOr(value: number | undefined, fallback: number): number {
  if (value === undefined || !Number.isFinite(value) || value <= 0) return fallback;
  return value;
}

/** Create one Slot-owned VPN tunnel supervisor. */
export function createVpnTunnelSupervisor(
  options: VpnTunnelSupervisorOptions = {},
): VpnTunnelSupervisor {
  return new VpnTunnelSupervisor(options);
}
