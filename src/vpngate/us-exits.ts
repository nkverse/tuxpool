/**
 * Runner VPN Gate US exit acquisition.
 *
 * Each pass fetches and ranks the provider list, excludes the Slot's active
 * egress node, and asks the tunnel supervisor for one US exit tunnel per
 * eligible node up to the supervisor's exit share of the cap. A ready tunnel
 * is handed to the caller's qualification check; a rejected candidate has its
 * tunnel released before the next ranked node is tried. Passing candidates are
 * held open by the caller for the Slot Gateway to dial; this module never
 * registers an Exit itself, so qualification stays ahead of registration.
 */
import { exitIdentity, parseExitIdentity, vpngateExitIdentity } from "@tuxpool/protocol";
import type { ExitFillQualified } from "../tuxler/exit-fill.ts";
import { oneLine } from "../oneline.ts";
import type { SweepVerdict } from "../tuxler/sweep.ts";
import type { AsnClass } from "../tuxler/validate.ts";
import { vpnGateSweepCandidate, type VpnGateListClient } from "./egress-selection.ts";
import { rankUsVpnGateNodes } from "./provider.ts";
import type { VpnGateListResult, VpnGateNode } from "./provider.ts";
import type {
  VpnTunnel,
  VpnTunnelAcquireResult,
  VpnTunnelHealth,
  VpnTunnelSupervisorStatus,
} from "./tunnel-supervisor.ts";

/** Named outcomes of one VPN Gate US exit attempt. */
type VpnGateExitVerdict =
  | "qualified"
  | "no-local-socks"
  | "echo-failed"
  | "non-us-echo"
  | "own-egress-ip"
  | "duplicate-ip"
  | "hosting-asn"
  | "unclassifiable-asn"
  | "non-us-registry"
  | "registry-error"
  | "egress-node"
  | "invalid-node"
  | "acquire-refused"
  | "acquire-error"
  | "not-kept";

interface VpnGateExitQualifiedOutcome {
  ok: true;
  qualified: ExitFillQualified;
}

interface VpnGateExitRejectedOutcome {
  ok: false;
  verdict: VpnGateExitVerdict;
  proxyVerdict: SweepVerdict;
  detail: string;
  asnOrg?: string | null;
  asnClass?: AsnClass | null;
}

export type VpnGateExitQualifyResult =
  | VpnGateExitQualifiedOutcome
  | VpnGateExitRejectedOutcome
  | { aborted: true };

interface VpnGateExitQualifyInput {
  node: VpnGateNode;
  tunnel: VpnTunnel;
  candidate: ReturnType<typeof vpnGateSweepCandidate>;
  identity: string;
}

export interface VpnGateExitSupervisor {
  acquireUsExit(node: VpnGateNode): Promise<VpnTunnelAcquireResult>;
  release(target: string | VpnTunnel): Promise<boolean>;
  cleanup?(): Promise<void>;
  status?(): VpnTunnelSupervisorStatus;
  addTunnelDownListener?(
    listener: (health: VpnTunnelHealth, detail: string) => void,
  ): () => void;
}

export interface VpnGateExitSource {
  provider: VpnGateListClient;
  supervisor: VpnGateExitSupervisor;
}

export interface VpnGateExitVerdictReport {
  node: VpnGateNode;
  tunnel: VpnTunnel | null;
  identity: string;
  verdict: VpnGateExitVerdict;
  proxyVerdict: SweepVerdict;
  detail: string;
  asnOrg?: string | null;
  asnClass?: AsnClass | null;
  country?: string | null;
}

export interface VpnGateUsExitPassOptions {
  provider: VpnGateListClient;
  supervisor: VpnGateExitSupervisor;
  /** Credential-free identity of the Slot's fixed egress node, when any. */
  activeEgressIdentity?: string | null;
  /**
   * Credential-free identities already held by the Slot or cooled after death;
   * these nodes are not re-acquired during a refresh or refill.
   */
  excludedIdentities?: () => ReadonlySet<string>;
  /**
   * Observes every provider fetch result with the ranked US nodes, so the
   * runner can publish its inventory and reconcile vanished nodes.
   */
  onList?: (list: VpnGateListResult, rankedUs: VpnGateNode[]) => Promise<void> | void;
  /** Checks a ready tunnel through echo, own/duplicate IP and ASN proof. */
  qualify: (input: VpnGateExitQualifyInput) => Promise<VpnGateExitQualifyResult>;
  onQualified: (qualified: ExitFillQualified) => Promise<boolean> | boolean;
  onVerdict?: (report: VpnGateExitVerdictReport) => Promise<void> | void;
  signal?: AbortSignal;
  log?: (line: string) => void;
}

export interface VpnGateUsExitPassOutcome {
  status: "completed" | "aborted" | "skipped" | "list-unavailable";
  candidates: number;
  probed: number;
  qualified: number;
  rejected: number;
  skipReason?: string;
}

async function releaseTunnel(
  supervisor: VpnGateExitSupervisor,
  tunnel: VpnTunnel,
  log: (line: string) => void,
): Promise<void> {
  try {
    await supervisor.release(tunnel);
  } catch (error) {
    log(
      `vpngate: releasing rejected ${tunnel.identity} failed (${oneLine(
        error instanceof Error ? error.message : String(error),
      )})`,
    );
  }
}

/** Run one ranked US exit acquisition pass. Never throws for provider or tunnel failures. */
export async function runVpnGateUsExitPass(
  options: VpnGateUsExitPassOptions,
): Promise<VpnGateUsExitPassOutcome> {
  const log = options.log ?? (() => {});
  const signal = options.signal;
  const outcome: VpnGateUsExitPassOutcome = {
    status: "completed",
    candidates: 0,
    probed: 0,
    qualified: 0,
    rejected: 0,
  };
  if (signal?.aborted) {
    outcome.status = "aborted";
    return outcome;
  }

  const emitVerdict = async (report: VpnGateExitVerdictReport): Promise<void> => {
    if (options.onVerdict === undefined) return;
    try {
      await options.onVerdict(report);
    } catch {
      log(`vpngate: verdict report for ${report.identity} failed`);
    }
  };

  let nodes: VpnGateNode[];
  let listResult: VpnGateListResult;
  try {
    listResult = await options.provider.fetchList();
    if (signal?.aborted) {
      outcome.status = "aborted";
      return outcome;
    }
    if (listResult.nodes.length === 0) {
      log(
        `vpngate: US exit list unavailable (${listResult.error === null ? listResult.outcome : oneLine(listResult.error)})`,
      );
      outcome.status = "list-unavailable";
      return outcome;
    }
    nodes = listResult.nodes;
  } catch (error) {
    log(
      `vpngate: US exit list fetch failed (${oneLine(
        error instanceof Error ? error.message : String(error),
      )})`,
    );
    outcome.status = "list-unavailable";
    return outcome;
  }

  const ranked = rankUsVpnGateNodes(nodes);
  if (options.onList !== undefined) {
    try {
      await options.onList(listResult, ranked);
    } catch (error) {
      log(
        `vpngate: list observer failed (${oneLine(
          error instanceof Error ? error.message : String(error),
        )})`,
      );
    }
  }
  const canonicalHostKey = (raw: string): string | null => {
    const identity = raw.trim();
    if (identity === "") return null;
    const parsed = parseExitIdentity(identity);
    if (parsed !== null && parsed.source === "vpngate") return parsed.host.toLowerCase();
    return identity.toLowerCase();
  };
  const egress = (() => {
    const raw = options.activeEgressIdentity;
    if (raw === undefined || raw === null) return null;
    const key = raw.trim();
    if (key === "") return null;
    return canonicalHostKey(key);
  })();
  const excluded = new Set(
    [...(options.excludedIdentities?.() ?? [])].flatMap((raw) => {
      const host = canonicalHostKey(raw);
      return host === null ? [] : [host];
    }),
  );
  const isEgressNode = (node: VpnGateNode): boolean => {
    if (egress === null) return false;
    const host = node.hostname.trim().toLowerCase();
    return egress === host;
  };
  const eligible = ranked.filter((node) => {
    const host = node.hostname.trim().toLowerCase();
    return !isEgressNode(node) && !excluded.has(host);
  });
  outcome.candidates = eligible.length;
  const excludedCount = ranked.length - eligible.length;
  log(
    `vpngate: US exits listed=${nodes.length} us=${ranked.length} eligible=${eligible.length}` +
      (excludedCount > 0 ? ` excluded=${excludedCount}` : ""),
  );
  if (ranked.length === 0) {
    log(`vpngate: US exit leg could not run (no online US node in ${nodes.length} listed)`);
    return outcome;
  }
  if (eligible.length === 0) {
    log("vpngate: US exit leg could not run (all online US nodes are excluded as the active egress)");
    return outcome;
  }

  for (let index = 0; index < eligible.length; index += 1) {
    if (signal?.aborted) {
      outcome.status = "aborted";
      return outcome;
    }
    const node = eligible[index]!;
    const identity =
      vpngateExitIdentity(node.hostname) ??
      exitIdentity({
        ip: "",
        port: 0,
        source: "vpngate",
        protocol: "socks5",
        host: node.hostname,
      });

    let acquired: VpnTunnelAcquireResult;
    try {
      acquired = await options.supervisor.acquireUsExit(node);
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      outcome.probed += 1;
      outcome.rejected += 1;
      log(
        `exit-fill vpngate ${identity} ${index + 1}/${eligible.length} ` +
          `verdict=acquire-error detail="${oneLine(detail)}"`,
      );
      await emitVerdict({
        node,
        tunnel: null,
        identity,
        verdict: "acquire-error",
        proxyVerdict: "error",
        detail,
      });
      continue;
    }

    if (signal?.aborted) {
      if (acquired.status === "ready") {
        await releaseTunnel(options.supervisor, acquired.tunnel, log);
      }
      outcome.status = "aborted";
      return outcome;
    }

    if (acquired.status === "skipped") {
      log(
        `vpngate: US exits skipped (${acquired.reason}): ${oneLine(acquired.detail)}`,
      );
      outcome.skipReason = acquired.reason;
      outcome.status = outcome.qualified > 0 ? "completed" : "skipped";
      return outcome;
    }

    if (acquired.status === "refused") {
      if (
        acquired.reason === "us-exit-cap-reached" ||
        acquired.reason === "cap-reached"
      ) {
        log(`vpngate: US exit tunnel cap reached: ${oneLine(acquired.detail)}`);
        break;
      }
      outcome.probed += 1;
      outcome.rejected += 1;
      if (acquired.reason === "supervisor-stopped") {
        outcome.status = "aborted";
        return outcome;
      }
      const verdict: VpnGateExitVerdict =
        acquired.reason === "node-in-use"
          ? "egress-node"
          : acquired.reason === "invalid-node"
            ? "invalid-node"
            : "acquire-refused";
      const proxyVerdict: SweepVerdict =
        verdict === "egress-node" ? "excluded" : "error";
      const detail = `${acquired.reason}: ${acquired.detail}`;
      log(
        `exit-fill vpngate ${identity} ${index + 1}/${eligible.length} ` +
          `verdict=${verdict} detail="${oneLine(detail)}"`,
      );
      await emitVerdict({
        node,
        tunnel: null,
        identity,
        verdict,
        proxyVerdict,
        detail,
      });
      continue;
    }

    if (acquired.status === "failed") {
      outcome.probed += 1;
      outcome.rejected += 1;
      const detail = `${acquired.reason}: ${acquired.detail}`;
      log(
        `exit-fill vpngate ${identity} ${index + 1}/${eligible.length} ` +
          `verdict=no-local-socks detail="${oneLine(detail)}"`,
      );
      await emitVerdict({
        node,
        tunnel: null,
        identity,
        verdict: "no-local-socks",
        proxyVerdict: "error",
        detail,
      });
      continue;
    }

    outcome.probed += 1;
    const tunnel = acquired.tunnel;
    const candidate = vpnGateSweepCandidate(node, tunnel);
    let result: VpnGateExitQualifyResult;
    try {
      result = await options.qualify({ node, tunnel, candidate, identity });
    } catch (error) {
      result = {
        ok: false,
        verdict: "echo-failed",
        proxyVerdict: "error",
        detail: `qualification failed: ${error instanceof Error ? error.message : String(error)}`,
      };
    }
    if (signal?.aborted || "aborted" in result) {
      await releaseTunnel(options.supervisor, tunnel, log);
      outcome.status = "aborted";
      return outcome;
    }
    if (!result.ok) {
      outcome.rejected += 1;
      log(
        `exit-fill vpngate ${identity} ${index + 1}/${eligible.length} ` +
          `verdict=${result.verdict} detail="${oneLine(result.detail)}"`,
      );
      await emitVerdict({
        node,
        tunnel,
        identity,
        verdict: result.verdict,
        proxyVerdict: result.proxyVerdict,
        detail: result.detail,
        ...(result.asnOrg === undefined || result.asnOrg === null
          ? {}
          : { asnOrg: result.asnOrg }),
        ...(result.asnClass === undefined || result.asnClass === null
          ? {}
          : { asnClass: result.asnClass }),
      });
      await releaseTunnel(options.supervisor, tunnel, log);
      continue;
    }

    let kept = false;
    try {
      kept = await options.onQualified(result.qualified);
    } catch (error) {
      log(
        `exit-fill: register ${identity} failed (${oneLine(
          error instanceof Error ? error.message : String(error),
        )})`,
      );
    }
    if (kept) {
      outcome.qualified += 1;
      log(
        `exit-fill vpngate ${identity} ${index + 1}/${eligible.length} ` +
          `qualified ip=${result.qualified.echoedIp} country=${result.qualified.registryCountry || "US"} ` +
          `asn="${result.qualified.asnOrg ?? "?"}" class=${result.qualified.asnClass} feed=vpngate`,
      );
      await emitVerdict({
        node,
        tunnel,
        identity,
        verdict: "qualified",
        proxyVerdict: "unbanned",
        detail: "qualified",
        asnOrg: result.qualified.asnOrg,
        asnClass: result.qualified.asnClass,
        country: "US",
      });
      continue;
    }
    outcome.rejected += 1;
    const detail = "not kept by the slot";
    log(
      `exit-fill vpngate ${identity} ${index + 1}/${eligible.length} ` +
        `verdict=not-kept detail="${detail}"`,
    );
    await emitVerdict({
      node,
      tunnel,
      identity,
      verdict: "not-kept",
      proxyVerdict: "excluded",
      detail,
      asnOrg: result.qualified.asnOrg,
      asnClass: result.qualified.asnClass,
    });
    await releaseTunnel(options.supervisor, tunnel, log);
  }
  return outcome;
}
