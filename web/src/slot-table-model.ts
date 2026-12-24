/**
 * Presentation decisions for one slot inventory row.
 *
 * The server publishes the runtime label and tone, so this module only copies
 * them into the row shape the table renders. Kept out of the component so the
 * honesty rules (unmetered is not a number, no stale allowance) are cheap to test
 * without a browser. Pure: the caller passes the snapshot's `now` for ages.
 */

import { formatAge } from "./format.ts";
import {
  runtimePresentation,
  type GatewayNullReason,
  type RuntimeState,
  type SlotTone,
  type SlotView,
  type SupplyReason,
} from "@tuxpool/protocol";

export type SlotRowModel = {
  slot: string;
  /** True for an ephemeral auto slot named auto-<n>. */
  auto: boolean;
  /** Operator-facing kind wording that distinguishes auto from declared slots. */
  kindLabel: string;
  /** True while an auto slot is draining for removal. */
  retiring: boolean;
  /** The snapshot's raw runtime, for the table and the filter. */
  runtime: RuntimeState;
  /** The server's wording for `runtime`; never decided here. */
  runtimeLabel: string;
  /** The server's tone for `runtime`; never decided here. */
  runtimeTone: SlotTone;
  /** Spoken runtime description; carries connectivity so colour is not alone. */
  runtimeDescription: string;
  connected: boolean;
  /** The raw durable intent. */
  desired: "running" | "stopped";
  bucketLabel: string;
  countryLabel: string;
  spentLabel: string;
  /** The numeric spend, so sorting never parses the visible label. */
  spentValue: number;
  /** `unmetered`, a number, or `—` when no runner is connected. */
  allowanceLabel: string;
  /** Numeric allowance rank: real numbers first, then unmetered, then none. */
  allowanceRankValue: number;
  /** The exact supply/saturation reason the runner reported, or `null`. */
  supplyReason: SupplyReason | null;
  /** The supply reason as the cockpit words it: the exact reason, or `—`. */
  supplyReasonLabel: string;
  /** Cooldown countdown while cooling down, or `null`. */
  cooldownLabel: string | null;
  /** Why no gateway is published, or `null` when one is. */
  gatewayReason: GatewayNullReason | null;
  /** Distinct wording for each gateway-null reason, or `null`. */
  gatewayReasonLabel: string | null;
  /** The published gateway address, or its named null reason — never blank. */
  gatewayLabel: string;
  /** Channel health wording (status, first-dial failure, attempts), or `null`. */
  channelLabel: string | null;
  /** The latest spawn decision: outcome, named reason, concurrency, inventory vs demand. */
  spawnDecisionLabel: string | null;
  /** The pool-level auto-spawn decision with its named reason and counts. */
  autoSpawnDecisionLabel: string | null;
  /** The fresh-yield signal behind the decision, or `null` when none was carried. */
  freshYieldLabel: string | null;
  /** Runner-minutes backstop wording (consumed, reserved, ceiling, headroom). */
  runnerMinutesLabel: string | null;
  /** Egress VPN Gate node or fallback identity, or `—` when none reported. */
  egressNodeLabel: string;
  /** Active US VPN Gate exit tunnels, or `—` when no tunnel health was reported. */
  exitTunnelsLabel: string;
  /** How long ago the VPN Gate list last refreshed, or `—`. */
  lastRefreshLabel: string;
  /** Online US VPN Gate nodes from the latest refresh, or `—`. */
  onlineUsLabel: string;
  /** Effective per-slot VPN tunnel cap, or `—` when none reported. */
  tunnelCapLabel: string;
  /** Supervisor tunnel status summary, or `—`. */
  tunnelStatusLabel: string;
  /** Named graceful skip reason, or `—`. */
  tunnelSkipLabel: string;
  /** Most recent tunnel failure, or `—`. */
  tunnelFailureLabel: string;
  /** Last tunnel cleanup result, or `—`. */
  tunnelCleanupLabel: string;
  /** How long the slot has been in this runtime state. */
  waitedLabel: string;
  /** Time remaining on the published runtime window, or `null` when it has none. */
  deadlineLabel: string | null;
  ageLabel: string;
  runHref: string | null;
  runLabel: string;
}

const NONE = "—";

/** Clarified Slot allowance wording shared by the table header and Inspector. */
export const ALLOWANCE_LABEL = "Allowance (home + roots)";

/** Operator-facing explanation of the Pool-wide total shown as Allowance. */
export const ALLOWANCE_HELP =
  "Total live remaining Changes across the home Bucket and every Root Bucket. Tuxler allows 10 Changes per Bucket, so this total can exceed 10.";

/** Distinct cockpit wording for every gateway-null reason. */
const GATEWAY_REASON_LABELS: Record<GatewayNullReason, string> = {
  "channel-disconnected": "channel disconnected",
  "tunnel-not-published": "tunnel not published",
  "tunnel-failed": "tunnel failed",
  "lease-credential-missing": "lease credential missing",
};

/** Build the display model for one slot. */
export function slotRowModel(
  slot: SlotView,
  now: number,
  repo = "",
): SlotRowModel {
  const runtimeDescription = slot.connected
    ? `Runtime ${slot.runtimeLabel}`
    : `Runtime ${slot.runtimeLabel} — slot is not connected`;

  const since = slot.connected
    ? (slot.connectedAt ?? slot.lastSeen)
    : slot.lastSeen;

  const supplyReason = slot.supplyReason ?? null;
  const cooldownEndsAt = slot.cooldownEndsAt ?? null;
  const cooldownsUsed = slot.cooldownsUsed ?? 0;
  const cooldownLabel =
    supplyReason !== "cooling-down"
      ? null
      : `${
          cooldownEndsAt !== null && cooldownEndsAt > now
            ? `cooldown ends in ${formatAge(cooldownEndsAt - now)}`
            : "cooling down"
        }${cooldownsUsed > 0 ? ` · ${cooldownsUsed} used` : ""}`;
  const gatewayReason = slot.gateway === null ? (slot.gatewayReason ?? null) : null;
  const gatewayReasonLabel =
    gatewayReason === null ? null : GATEWAY_REASON_LABELS[gatewayReason];
  const gatewayLabel =
    slot.gateway === null
      ? (gatewayReasonLabel ?? NONE)
      : `${slot.gateway.host}:${slot.gateway.port}`;
  const channel = slot.channel ?? null;
  const channelLabel =
    channel === null
      ? null
      : [
          channel.status,
          ...(channel.firstDialFailed ? ["first dial failed"] : []),
          ...(channel.attempts > 0 ? [`attempt ${channel.attempts}`] : []),
          ...(channel.lastError === null ? [] : [channel.lastError]),
        ].join(" · ");
  const spawnDecision = slot.spawnDecision ?? null;
  const spawnDecisionLabel =
    spawnDecision === null
      ? null
      : `${spawnDecision.outcome} · ${spawnDecision.reason} · ${spawnDecision.concurrentRunners} concurrent · inventory ${spawnDecision.inventory} vs demand ${spawnDecision.demand}`;
  const autoSpawn = slot.autoSpawnDecision ?? null;
  const autoSpawnDecisionLabel =
    autoSpawn === null
      ? null
      : `${autoSpawn.reason} · desired ${autoSpawn.desiredAutoSlots} auto · ${autoSpawn.liveAutoSlots} live · ${autoSpawn.declaredSlots} declared · ${autoSpawn.onlineUsNodes} US nodes · max ${autoSpawn.maxTotalSlots} · cap ${autoSpawn.tunnelCap}`;
  const auto = slot.auto === true;
  const freshYield = spawnDecision?.freshYield ?? null;
  const freshYieldLabel =
    freshYield === null
      ? null
      : `${freshYield.freshIps} fresh · ${freshYield.duplicateIps} duplicate · ${freshYield.recentRoots} recent roots · ${freshYield.healthy ? "healthy" : "not healthy"}`;
  const runnerMinutes = slot.runnerMinutes ?? null;
  const runnerMinutesLabel =
    runnerMinutes === null
      ? null
      : `${runnerMinutes.consumedMinutes} consumed · ${runnerMinutes.reservedMinutes} reserved · ceiling ${runnerMinutes.ceilingMinutes} · headroom ${runnerMinutes.headroomMinutes} min`;
  const tunnelHealth = slot.tunnelHealth ?? null;
  const egressNodeLabel = tunnelHealth?.egressNode ?? NONE;
  const exitTunnelsLabel =
    tunnelHealth === null ? NONE : String(tunnelHealth.activeUsExitTunnels);
  const lastRefreshLabel =
    tunnelHealth === null || tunnelHealth.lastRefreshAt === null
      ? NONE
      : `${formatAge(Math.max(0, now - tunnelHealth.lastRefreshAt))} ago`;
  const onlineUsLabel =
    tunnelHealth === null ? NONE : String(tunnelHealth.onlineUsNodes);
  const tunnelCapLabel =
    tunnelHealth === null ? NONE : String(tunnelHealth.cap ?? NONE);
  const tunnelStatus = tunnelHealth?.status ?? null;
  const tunnelStatusLabel =
    tunnelStatus === null
      ? NONE
      : `${tunnelStatus.stopped ? "stopped" : "running"} · ${tunnelStatus.active} active · ` +
        `${tunnelStatus.usExits} US exits` +
        (tunnelStatus.egress === null ? "" : ` · egress ${tunnelStatus.egress.state}`);
  const tunnelSkip = tunnelHealth?.skip ?? null;
  const tunnelSkipLabel =
    tunnelSkip === null ? NONE : `${tunnelSkip.reason}: ${tunnelSkip.detail}`;
  const tunnelFailure = tunnelHealth?.lastFailure ?? null;
  const tunnelFailureLabel =
    tunnelFailure === null
      ? NONE
      : `${tunnelFailure.identity} ${tunnelFailure.reason}: ${tunnelFailure.detail}`;
  const tunnelCleanup = tunnelStatus?.cleanup ?? null;
  const tunnelCleanupLabel =
    tunnelCleanup === null
      ? NONE
      : `${tunnelCleanup.state}${tunnelCleanup.detail === null ? "" : `: ${tunnelCleanup.detail}`}`;

  return {
    slot: slot.slot,
    auto,
    kindLabel: auto ? "Auto slot" : "Declared slot",
    retiring: slot.retiring === true,
    runtime: slot.runtime,
    runtimeLabel: slot.runtimeLabel,
    runtimeTone: slot.runtimeTone,
    runtimeDescription,
    connected: slot.connected,
    desired: slot.desired,
    bucketLabel: slot.bucket ?? NONE,
    countryLabel: slot.country ?? NONE,
    spentLabel: String(slot.changesSpent),
    spentValue: slot.changesSpent,
    allowanceLabel: !slot.connected
      ? NONE
      : slot.allowance === null
        ? "unmetered"
        : String(slot.allowance),
    allowanceRankValue: !slot.connected
      ? Number.MAX_SAFE_INTEGER
      : slot.allowance === null
        ? Number.MAX_SAFE_INTEGER - 1
        : slot.allowance,
    supplyReason,
    supplyReasonLabel: supplyReason ?? NONE,
    cooldownLabel,
    gatewayReason,
    gatewayReasonLabel,
    gatewayLabel,
    channelLabel,
    spawnDecisionLabel,
    autoSpawnDecisionLabel,
    freshYieldLabel,
    runnerMinutesLabel,
    egressNodeLabel,
    exitTunnelsLabel,
    lastRefreshLabel,
    onlineUsLabel,
    tunnelCapLabel,
    tunnelStatusLabel,
    tunnelSkipLabel,
    tunnelFailureLabel,
    tunnelCleanupLabel,
    waitedLabel: formatAge(now - slot.runtimeSince),
    deadlineLabel:
      slot.runtimeDeadlineAt === null
        ? null
        : formatAge(Math.max(0, slot.runtimeDeadlineAt - now)),
    ageLabel: formatAge(now - since),
    runHref: runHref(repo, slot.runId),
    runLabel: slot.runId ?? NONE,
  };
}

/** `owner/repo` + run id → the run page; `null` when either is missing. */
function runHref(repo: string, runId: string | null): string | null {
  if (repo.trim() === "" || runId === null || runId === "") return null;
  return `https://github.com/${repo}/actions/runs/${runId}`;
}

/**
 * The table's rows are the configured inventory plus any runtime slot the pool
 * still holds. A configured slot the server has not sent a view for is desired
 * running and waiting for the supervisor: no runtime window, no counts and no
 * published actions. Only an empty config *and* empty runtime means no rows.
 */
export function deriveSlotRows(
  configSlots: readonly string[],
  runtimeSlots: readonly SlotView[],
  now: number,
): SlotView[] {
  const runtime = new Map(runtimeSlots.map((slot) => [slot.slot, slot]));
  const names = new Set<string>([...configSlots, ...runtimeSlots.map((slot) => slot.slot)]);
  return [...names].sort((a, b) => a.localeCompare(b)).map((name) => {
    const view = runtime.get(name);
    if (view !== undefined) return view;
    const presentation = runtimePresentation("awaiting-supervisor");
    return {
      slot: name,
      auto: false,
      retiring: false,
      autoSpawnDecision: null,
      desired: "running",
      bucket: null,
      country: null,
      connected: false,
      leasable: 0,
      uniqueIps: 0,
      changesSpent: 0,
      allowance: null,
      runId: null,
      gateway: null,
      holdUntil: null,
      supplyReason: null,
      cooldownEndsAt: null,
      cooldownsUsed: 0,
      channel: null,
      gatewayReason: null,
      spawnDecision: null,
      runnerMinutes: null,
      connectedAt: null,
      lastSeen: now,
      runtime: "awaiting-supervisor",
      runtimeLabel: presentation.label,
      runtimeTone: presentation.tone,
      runtimeSince: now,
      runtimeDeadlineMs: null,
      runtimeDeadlineAt: null,
      actions: [],
    };
  });
}
