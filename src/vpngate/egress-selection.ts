/**
 * Runner-owned Tuxler egress selection.
 *
 * Candidate order is fixed: non-US VPN Gate nodes first, then US VPN Gate nodes
 * only when no non-US node passes, then the existing sweep feeds. Missing VPN
 * Gate privileges, a provider fetch failure or no passing VPN Gate candidate
 * degrades to the sweep feeds without stopping startup. A VPN Gate candidate
 * passes only through the existing login-only fresh-bucket probe and spends zero
 * Changes; a failing candidate carries its named probe verdict and its tunnel is
 * released before the next candidate is tried.
 */
import {
  fetchOwnEgressIp,
  formatCandidateResult,
  probeCandidateViaTuxler,
  sweepWithPool,
  type CandidateResult,
  type PoolProxyClient,
  type ProbeCandidateOptions,
  type SweepCandidate,
  type SweepFeed,
} from "../tuxler/sweep.ts";
import { formatProxyKey, formatProxyLabel, type ProxyConfig } from "../tuxler/proxy.ts";
import { exitIdentity, exitProxyKey } from "@tuxpool/protocol";
import { oneLine } from "../oneline.ts";
import { rankUsVpnGateNodes, rankVpnGateNodes, type VpnGateListResult, type VpnGateNode } from "./provider.ts";
import type {
  VpnTunnel,
  VpnTunnelAcquireResult,
  VpnTunnelHealth,
  VpnTunnelSupervisorStatus,
} from "./tunnel-supervisor.ts";

/** The slice of the VPN Gate provider client egress selection needs. */
export interface VpnGateListClient {
  fetchList(): Promise<VpnGateListResult>;
}

/** The slice of the Slot tunnel supervisor egress selection needs. */
export interface EgressTunnelSupervisor {
  acquireEgress(node: VpnGateNode): Promise<VpnTunnelAcquireResult>;
  /** Shared supervisor surface so the runner can reuse one supervisor for exits. */
  acquireUsExit(node: VpnGateNode): Promise<VpnTunnelAcquireResult>;
  release(target: string | VpnTunnel): Promise<boolean>;
  cleanup(): Promise<void>;
  status?(): VpnTunnelSupervisorStatus;
  addTunnelDownListener?(
    listener: (health: VpnTunnelHealth, detail: string) => void,
  ): () => void;
}

/** Injected probe seam for a VPN Gate candidate; defaults to the existing sweep probe. */
export type VpnGateCandidateProbe = (
  candidate: SweepCandidate,
  options: ProbeCandidateOptions,
) => Promise<CandidateResult>;

interface EgressFallbackRequest {
  email: string;
  password: string;
  ownIp: string;
  excludeIps: ReadonlySet<string>;
  excludeKeys: ReadonlySet<string>;
  log: (line: string) => void;
  /** Why VPN Gate was not selected, for the fallback log context. */
  vpnGateFailure: string | null;
}

/** Returns a passing sweep candidate, or null when no sweep candidate works. */
export type SweepEgressSelector = (
  request: EgressFallbackRequest,
) => Promise<SweepCandidate | null>;

type VpnGateProbeOverrides = Partial<
  Omit<
    ProbeCandidateOptions,
    | "email"
    | "password"
    | "ownIp"
    | "excludeIps"
    | "bucketPolicy"
    | "partialMinRemaining"
    | "start"
    | "confirmConnection"
  >
>;

interface VpnGateEgressOptions {
  provider: VpnGateListClient;
  supervisor: EgressTunnelSupervisor;
  /** Defaults to `probeCandidateViaTuxler`; tests inject a fake-session wrapper. */
  probe?: VpnGateCandidateProbe;
  probeOptions?: VpnGateProbeOverrides;
}

export interface RunnerEgressOptions {
  /** VPN Gate provider and tunnel supervisor; absent skips VPN Gate. */
  vpnGate?: VpnGateEgressOptions | null;
  /** Existing sweep feed selector used after VPN Gate is rejected or unavailable. */
  sweep?: SweepEgressSelector | null;
  /** Snapshot exclusions; best-effort and absent means no exclusions. */
  loadExclusions?: () =>
    | {
        excludeIps: ReadonlySet<string>;
        excludeKeys: ReadonlySet<string>;
      }
    | Promise<{
        excludeIps: ReadonlySet<string>;
        excludeKeys: ReadonlySet<string>;
      }>;
  /** This runner's direct public egress IP; defaults to `fetchOwnEgressIp`. */
  directEgressIp?: string | (() => string | Promise<string>);
}

interface EgressCandidateRejection {
  identity: string;
  kind: "vpngate" | "sweep";
  verdict: string;
  detail: string | null;
}

export interface EgressSelection {
  kind: "vpngate" | "sweep" | "direct";
  /** Dial config for direct Tuxler sockets; undefined means direct. */
  proxy?: ProxyConfig;
  /** Credential-free reported identity: `vpngate:<HostName>`, proxy key or null. */
  identity: string | null;
  tunnel?: VpnTunnel;
  observedIp?: string | null;
  vpnGateNode?: VpnGateNode | null;
  rejections: EgressCandidateRejection[];
  vpnGateFallbackReason: string | null;
}

export interface SelectRunnerEgressInput {
  email: string;
  password: string;
  ownIp: string;
  excludeIps: ReadonlySet<string>;
  excludeKeys: ReadonlySet<string>;
  log: (line: string) => void;
  vpnGate?: VpnGateEgressOptions | null;
  sweep?: SweepEgressSelector | null;
  /** Observes the cycle-start list fetch so inventory and exit-fill can reuse it. */
  onList?: (list: VpnGateListResult) => Promise<void> | void;
}

/** Resolve a configured or default runner direct egress IP. */
export async function resolveDirectEgressIp(
  value: string | (() => string | Promise<string>) | undefined,
): Promise<string> {
  if (typeof value === "string") return value.trim();
  if (typeof value === "function") return (await value()).trim();
  return fetchOwnEgressIp();
}

/** Rank non-US nodes first, then US nodes, each by quality. */
export function orderVpnGateEgressNodes(nodes: readonly VpnGateNode[]): VpnGateNode[] {
  const nonUs = rankVpnGateNodes(
    nodes.filter((node) => node.countryCode.toUpperCase() !== "US"),
  );
  const us = rankUsVpnGateNodes(nodes);
  return [...nonUs, ...us];
}

export function vpnGateSweepCandidate(node: VpnGateNode, tunnel: VpnTunnel): SweepCandidate {
  const proxy: ProxyConfig = {
    protocol: "socks5",
    host: tunnel.proxy.host,
    port: tunnel.proxy.port,
  };
  return {
    proxy,
    // The credential-free node identity, never the local loopback tunnel port.
    url:
      exitProxyKey({ source: "vpngate", protocol: "socks5", host: node.hostname, port: 0 }) ??
      exitIdentity({ ip: "", port: 0, source: "vpngate", protocol: "socks5", host: node.hostname }),
    proxyUrl: formatProxyLabel(proxy),
    protocol: "socks5",
    country: node.country,
    asnOrg: node.operator === "" ? null : node.operator,
    outIp: node.address,
    rttMs: node.ping,
    uptimePct: null,
    asnClass: "unclassifiable",
    source: "vpngate",
  };
}

/**
 * Select the Slot's fixed-cycle egress. Never throws for provider, probe or
 * tunnel failures: rejected candidates move to the next candidate, and VPN Gate
 * unavailability falls through to the sweep selector.
 */
export async function selectRunnerEgress(
  input: SelectRunnerEgressInput,
): Promise<EgressSelection> {
  const rejections: EgressCandidateRejection[] = [];
  let fallbackReason: string | null = "vpn-gate-disabled";

  if (input.vpnGate !== undefined && input.vpnGate !== null) {
    const { provider, supervisor } = input.vpnGate;
    const probe = input.vpnGate.probe ?? probeCandidateViaTuxler;
    let list: VpnGateListResult | null = null;
    try {
      list = await provider.fetchList();
    } catch (error) {
      fallbackReason = `fetch-failed: ${error instanceof Error ? error.message : String(error)}`;
      input.log(`egress: vpngate list fetch failed (${oneLine(fallbackReason)})`);
    }
    if (list !== null && input.onList !== undefined) {
      try {
        await input.onList(list);
      } catch (error) {
        input.log(
          `egress: vpngate list observer failed (${oneLine(
            error instanceof Error ? error.message : String(error),
          )})`,
        );
      }
    }
    if (list !== null) {
      if (list.error !== null || list.outcome !== "fresh") {
        fallbackReason =
          list.error === null ? `list-${list.outcome}` : `fetch-failed: ${list.error}`;
        input.log(`egress: vpngate list unavailable (${oneLine(fallbackReason)})`);
      } else if (list.nodes.length === 0) {
        fallbackReason = "list-empty";
        input.log("egress: vpngate list has no valid nodes");
      } else {
        fallbackReason = "no-passing-candidate";
        const ordered = orderVpnGateEgressNodes(list.nodes);
        for (const node of ordered) {
          const identity = exitIdentity({
            ip: "",
            port: 0,
            source: "vpngate",
            protocol: "socks5",
            host: node.hostname,
          });
          if (input.excludeKeys.has(identity)) {
            rejections.push({
              identity,
              kind: "vpngate",
              verdict: "excluded",
              detail: "steered away from an active Lease identity",
            });
            input.log(`egress: vpngate ${identity} rejected verdict=excluded (active lease) `);
            continue;
          }
          if (input.excludeIps.has(node.address)) {
            rejections.push({
              identity,
              kind: "vpngate",
              verdict: "excluded",
              detail: `node address ${node.address} is a running Slot's previous bucket egress IP`,
            });
            input.log(`egress: vpngate ${identity} rejected verdict=excluded (snapshot IP)`);
            continue;
          }
          let acquired: VpnTunnelAcquireResult;
          try {
            acquired = await supervisor.acquireEgress(node);
          } catch (error) {
            const detail = error instanceof Error ? error.message : String(error);
            rejections.push({ identity, kind: "vpngate", verdict: "error", detail });
            input.log(
              `egress: vpngate ${identity} rejected verdict=error detail="${oneLine(detail)}"`,
            );
            continue;
          }
          if (acquired.status === "skipped") {
            fallbackReason = `skipped:${acquired.reason}`;
            input.log(
              `egress: vpngate skipped (${acquired.reason}): ${oneLine(acquired.detail)}`,
            );
            break;
          }
          if (acquired.status !== "ready") {
            rejections.push({
              identity,
              kind: "vpngate",
              verdict: acquired.reason,
              detail: acquired.detail,
            });
            input.log(
              `egress: vpngate ${identity} rejected verdict=${acquired.reason} ` +
                `detail="${oneLine(acquired.detail)}"`,
            );
            continue;
          }
          const tunnel = acquired.tunnel;
          const candidate = vpnGateSweepCandidate(node, tunnel);
          let result: CandidateResult;
          try {
            result = await probe(candidate, {
              ...(input.vpnGate.probeOptions ?? {}),
              email: input.email,
              password: input.password,
              ownIp: input.ownIp,
              excludeIps: input.excludeIps,
              bucketPolicy: "fresh",
            });
          } catch (error) {
            const detail = error instanceof Error ? error.message : String(error);
            result = {
              candidate,
              verdict: "error",
              observedIp: null,
              ok: false,
              detail,
              ms: 0,
            };
          }
          if (!result.ok) {
            rejections.push({
              identity,
              kind: "vpngate",
              verdict: result.verdict,
              detail: result.detail,
            });
            input.log(formatCandidateResult(result, rejections.length, ordered.length));
            try {
              await supervisor.release(tunnel);
            } catch (error) {
              input.log(
                `egress: releasing rejected ${identity} failed (${oneLine(
                  error instanceof Error ? error.message : String(error),
                )})`,
              );
            }
            continue;
          }
          input.log(
            `egress: selected ${identity} country=${node.countryCode} ` +
              `observedIp=${result.observedIp ?? "?"} verdict=${result.verdict} bucketPolicy=fresh`,
          );
          return {
            kind: "vpngate",
            proxy: tunnel.proxy,
            identity,
            tunnel,
            observedIp: result.observedIp,
            vpnGateNode: node,
            rejections,
            vpnGateFallbackReason: null,
          };
        }
        if (fallbackReason === "no-passing-candidate") {
          input.log(
            `egress: vpngate no passing candidate after ${rejections.length} rejection(s); falling back`,
          );
        }
      }
    }
  }

  if (input.sweep !== undefined && input.sweep !== null) {
    let winner: SweepCandidate | null = null;
    try {
      winner = await input.sweep({
        email: input.email,
        password: input.password,
        ownIp: input.ownIp,
        excludeIps: input.excludeIps,
        excludeKeys: input.excludeKeys,
        log: input.log,
        vpnGateFailure: fallbackReason,
      });
    } catch (error) {
      input.log(
        `egress: sweep fallback failed (${oneLine(
          error instanceof Error ? error.message : String(error),
        )})`,
      );
      winner = null;
    }
    if (winner !== null) {
      const identity = formatProxyKey(winner.proxy);
      input.log(`egress: selected sweep proxy ${identity}`);
      return {
        kind: "sweep",
        proxy: winner.proxy,
        identity,
        observedIp: winner.outIp,
        rejections,
        vpnGateFallbackReason: fallbackReason,
      };
    }
  }

  input.log(
    `egress: no proxy selected (${fallbackReason ?? "sweep-empty"}); continuing direct`,
  );
  return {
    kind: "direct",
    identity: null,
    rejections,
    vpnGateFallbackReason: fallbackReason,
  };
}

export interface SweepEgressSelectorOptions {
  feeds: readonly SweepFeed[];
  pool?: PoolProxyClient | null;
  fetchImpl?: typeof fetch;
  /** Test seam for the login-only sweep probe; defaults to the real probe. */
  probe?: VpnGateCandidateProbe;
  bucketPolicy?: "fresh" | "partially-spent";
  partialMinRemaining?: number;
  confirm?: ProbeCandidateOptions["confirmConnection"];
  start?: ProbeCandidateOptions["start"];
  limit?: number;
  concurrency?: number;
  timeBoxMs?: number;
  now?: () => number;
}

/** Build the existing sweep-with-Pool fallback as a runner egress selector seam. */
export function createSweepEgressSelector(
  options: SweepEgressSelectorOptions,
): SweepEgressSelector {
  const probe = options.probe ?? probeCandidateViaTuxler;
  return async (request) => {
    const outcome = await sweepWithPool({
      feeds: options.feeds,
      ...(options.pool === undefined || options.pool === null ? {} : { pool: options.pool }),
      ...(options.fetchImpl === undefined ? {} : { fetchImpl: options.fetchImpl }),
      ...(options.limit === undefined ? {} : { limit: options.limit }),
      ...(options.concurrency === undefined ? {} : { concurrency: options.concurrency }),
      ...(options.timeBoxMs === undefined ? {} : { timeBoxMs: options.timeBoxMs }),
      ...(options.now === undefined ? {} : { now: options.now }),
      excludeIps: request.excludeIps,
      excludeKeys: request.excludeKeys,
      probe: (candidate) =>
        probe(candidate, {
          email: request.email,
          password: request.password,
          ownIp: request.ownIp,
          excludeIps: request.excludeIps,
          bucketPolicy: options.bucketPolicy ?? "fresh",
          ...(options.partialMinRemaining === undefined
            ? {}
            : { partialMinRemaining: options.partialMinRemaining }),
          ...(options.confirm === undefined ? {} : { confirmConnection: options.confirm }),
          ...(options.start === undefined ? {} : { start: options.start }),
        }),
      log: request.log,
    });
    if (outcome.winner === null) {
      request.log(
        `egress: sweep found no passing candidate${request.vpnGateFailure === null ? "" : ` after ${request.vpnGateFailure}`}`,
      );
    }
    return outcome.winner;
  };
}
