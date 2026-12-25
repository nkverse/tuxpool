/**
 * The Slot launcher boundary: how the Pool starts a Runner, reads run evidence
 * and cancels a launcher-owned run. The Pool core owns Slot policy and command
 * state; a launcher owns only the transport to the runner provider.
 */
import { workflowSlotName, type PoolDefaults } from "./config.ts";
import type { EffectivePoolDefaults, StartParams } from "./protocol.ts";
import { isSlotRunAlive, type LiveRun } from "./supervisor.ts";

/**
 * How long one launcher start or run-evidence read may take before it is
 * abandoned. Starts run one after another in a reconcile pass, so a hung call
 * would otherwise stall every slot behind it; the bound turns it into a named
 * failed command and the pass moves on.
 */
export const DISPATCH_TIMEOUT_MS = 15_000;

/** A launcher failure already named for the operator, never a raw secret-bearing error. */
export class SlotLauncherError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SlotLauncherError";
  }
}

/** Everything a launcher needs to start one Runner for a Slot. */
export interface SlotLaunchRequest {
  /** Canonical Slot name, e.g. `slot-0` or `auto-0`. */
  slot: string;
  /** Country or other free-form start argument from the Command. */
  arg: string | null;
  /** Numeric start overrides from the Command, when supplied. */
  params: StartParams | null;
  /** Stored Pool start defaults. */
  defaults: PoolDefaults;
  /** Effective auto-spawn, ceiling and tunnel-cap settings with provenance. */
  effective: EffectivePoolDefaults;
  /** Launcher inputs derived from the start request and Pool defaults. */
  inputs: Record<string, string>;
}

/** The successful result of starting one Runner. */
export interface SlotLaunchResult {
  /** Human result recorded on the delivered Command, e.g. `workflow dispatched`. */
  result: string;
  /** Launcher-assigned run id, stored on the Slot before a Runner connects. */
  runId: string | null;
  /** Opaque launcher handle, stored on Slot state when the launcher owns it. */
  ref: string | null;
}

/** A cancellation or teardown request for a launcher-owned run. */
export interface SlotCancelRequest {
  slot: string;
  runId: string | null;
  ref: string | null;
  reason: "removed" | "stop" | "drain";
}

/** The Slot launcher contract the Pool core depends on. */
export interface SlotLauncher {
  /** Stable launcher name for diagnostics, e.g. `github`. */
  readonly name: string;
  /** Whether the launcher has the configuration it needs to start a Runner. */
  isConfigured(): boolean;
  /** Operator-facing reason a start would fail when not configured. */
  unconfiguredReason(): string;
  /** Start one Runner for the Slot, or throw a named SlotLauncherError. */
  start(request: SlotLaunchRequest): Promise<SlotLaunchResult>;
  /**
   * Live queued or running launcher runs for the candidate Slots, or `null`
   * when evidence cannot be read. An absent Slot in a non-null set is not alive.
   */
  readRunEvidence(slots: readonly string[]): Promise<ReadonlySet<string> | null>;
  /** Cancel or remove a launcher-owned run; never blocks Slot removal. */
  cancel(request: SlotCancelRequest): Promise<void>;
}

export interface SlotLauncherEnv {
  GITHUB_REPO?: string;
  GITHUB_DISPATCH_TOKEN?: string;
  SLOT_WORKFLOW?: string;
  GITHUB_REF?: string;
  GITHUB_API_BASE?: string;
  TUXPOOL_SLOT_LAUNCHER?: string;
}

const DEFAULT_SLOT_LAUNCHER = "github";

/** Name a launcher failure for a failed Command without echoing raw exceptions. */
export function launcherFailureMessage(error: unknown): string {
  if (error instanceof SlotLauncherError) return error.message;
  const detail =
    error instanceof Error && error.message.trim() !== ""
      ? error.message.trim()
      : "unknown error";
  return `slot launcher failed (${detail})`;
}

/** The existing GitHub Actions workflow launcher, selected by default here. */
class GitHubSlotLauncher implements SlotLauncher {
  readonly name = "github";

  constructor(private readonly env: SlotLauncherEnv) {}

  isConfigured(): boolean {
    const token = this.env.GITHUB_DISPATCH_TOKEN;
    const repo = this.env.GITHUB_REPO;
    return token !== undefined && token !== "" && repo !== undefined && repo !== "";
  }

  unconfiguredReason(): string {
    return "workflow dispatch is not configured";
  }

  async start(request: SlotLaunchRequest): Promise<SlotLaunchResult> {
    if (!this.isConfigured()) throw new SlotLauncherError(this.unconfiguredReason());
    const token = this.env.GITHUB_DISPATCH_TOKEN as string;
    const repo = this.env.GITHUB_REPO as string;
    const workflow = this.env.SLOT_WORKFLOW ?? "slot.yml";
    const apiBase = (this.env.GITHUB_API_BASE ?? "https://api.github.com").replace(/\/+$/, "");
    try {
      const response = await this.githubFetch(
        `${apiBase}/repos/${repo}/actions/workflows/${workflow}/dispatches`,
        {
          method: "POST",
          headers: {
            authorization: `Bearer ${token}`,
            accept: "application/vnd.github+json",
            "x-github-api-version": "2022-11-28",
            "content-type": "application/json",
            "user-agent": "tuxpool-edge",
          },
          body: JSON.stringify({ ref: this.env.GITHUB_REF ?? "main", inputs: request.inputs }),
        },
      );
      if (!response.ok) {
        throw new SlotLauncherError(
          describeDispatchFailure(response.status, await readDispatchDetail(response)),
        );
      }
      return { result: "workflow dispatched", runId: null, ref: null };
    } catch (error) {
      if (error instanceof SlotLauncherError) throw error;
      throw new SlotLauncherError(
        isAbortError(error)
          ? `dispatch failed (timed out after ${DISPATCH_TIMEOUT_MS}ms)`
          : `dispatch failed (${(error as Error).message})`,
      );
    }
  }

  /**
   * The slot workflow's recent runs as GitHub sees them now, or `null` when
   * that cannot be known (no transport, a refusal, a timeout, bad shape).
   * `null` is no evidence: the awaiting deadline decides on its own.
   */
  async readRunEvidence(slots: readonly string[]): Promise<ReadonlySet<string> | null> {
    if (!this.isConfigured()) return null;
    const token = this.env.GITHUB_DISPATCH_TOKEN as string;
    const repo = this.env.GITHUB_REPO as string;
    const workflow = this.env.SLOT_WORKFLOW ?? "slot.yml";
    const apiBase = (this.env.GITHUB_API_BASE ?? "https://api.github.com").replace(/\/+$/, "");
    try {
      const response = await this.githubFetch(
        `${apiBase}/repos/${repo}/actions/workflows/${workflow}/runs?per_page=100`,
        {
          method: "GET",
          headers: {
            authorization: `Bearer ${token}`,
            accept: "application/vnd.github+json",
            "x-github-api-version": "2022-11-28",
            "user-agent": "tuxpool-edge",
          },
        },
      );
      if (!response.ok) return null;
      const parsed = (await response.json()) as { workflow_runs?: unknown };
      if (!Array.isArray(parsed.workflow_runs)) return null;
      const runs = parsed.workflow_runs.flatMap((run): LiveRun[] => {
        if (run === null || typeof run !== "object") return [];
        const entry = run as Record<string, unknown>;
        if (typeof entry.name !== "string" || typeof entry.status !== "string") return [];
        return [{ displayTitle: entry.name, status: entry.status }];
      });
      const live = new Set<string>();
      for (const slot of slots) {
        const workflowSlot = workflowSlotName(slot);
        if (runs.some((run) => isSlotRunAlive(run, workflowSlot))) live.add(slot);
      }
      return live;
    } catch {
      return null;
    }
  }

  /**
   * Cancel the queued or in-progress workflow run correlated to a removed Slot.
   * A stored run id is cancelled directly; otherwise the workflow's live runs
   * are matched by their display title for this Slot only. Every failure is
   * logged without credentials and never blocks removal.
   */
  async cancel(request: SlotCancelRequest): Promise<void> {
    const token = this.env.GITHUB_DISPATCH_TOKEN;
    const repo = this.env.GITHUB_REPO;
    if (token === undefined || token === "" || repo === undefined || repo === "") return;
    const { slot, runId } = request;
    const workflow = this.env.SLOT_WORKFLOW ?? "slot.yml";
    const apiBase = (this.env.GITHUB_API_BASE ?? "https://api.github.com").replace(/\/+$/, "");
    const headers = {
      authorization: `Bearer ${token}`,
      accept: "application/vnd.github+json",
      "x-github-api-version": "2022-11-28",
      "user-agent": "tuxpool-edge",
    };
    const cancel = async (id: string): Promise<void> => {
      try {
        const response = await this.githubFetch(
          `${apiBase}/repos/${repo}/actions/runs/${encodeURIComponent(id)}/cancel`,
          { method: "POST", headers },
        );
        if (!response.ok) {
          console.error(`slot-cancel-failed slot=${slot} run=${id}: HTTP ${response.status}`);
        }
      } catch (error) {
        console.error(
          `slot-cancel-failed slot=${slot} run=${id}: ${
            isAbortError(error) ? "timed out" : "network error"
          }`,
        );
      }
    };

    const storedRunId = runId === null ? "" : runId.trim();
    if (storedRunId !== "") {
      await cancel(storedRunId);
      return;
    }

    try {
      const response = await this.githubFetch(
        `${apiBase}/repos/${repo}/actions/workflows/${workflow}/runs?per_page=100`,
        { method: "GET", headers },
      );
      if (!response.ok) {
        console.error(`slot-cancel-failed slot=${slot}: run lookup HTTP ${response.status}`);
        return;
      }
      const parsed = (await response.json()) as { workflow_runs?: unknown };
      if (!Array.isArray(parsed.workflow_runs)) {
        console.error(`slot-cancel-failed slot=${slot}: invalid run lookup body`);
        return;
      }
      const workflowSlot = workflowSlotName(slot);
      const matching: string[] = [];
      for (const raw of parsed.workflow_runs) {
        if (raw === null || typeof raw !== "object") continue;
        const entry = raw as Record<string, unknown>;
        const id =
          typeof entry.id === "number"
            ? String(entry.id)
            : typeof entry.id === "string"
              ? entry.id
              : null;
        const displayTitle =
          typeof entry.display_title === "string"
            ? entry.display_title
            : typeof entry.name === "string"
              ? entry.name
              : "";
        const status = typeof entry.status === "string" ? entry.status : "";
        if (id !== null && isSlotRunAlive({ displayTitle, status }, workflowSlot)) {
          matching.push(id);
        }
      }
      for (const id of matching) await cancel(id);
    } catch (error) {
      console.error(
        `slot-cancel-failed slot=${slot}: ${isAbortError(error) ? "timed out" : "network error"}`,
      );
    }
  }

  /** One GitHub call with a bound, so a hung request cannot stall a pass. */
  private async githubFetch(url: string, init: RequestInit): Promise<Response> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), DISPATCH_TIMEOUT_MS);
    try {
      return await fetch(url, { ...init, signal: controller.signal });
    } finally {
      clearTimeout(timer);
    }
  }
}

/** Selected but not yet implemented launcher name: every attempt fails visibly. */
class UnconfiguredSlotLauncher implements SlotLauncher {
  constructor(private readonly selectedName: string) {}

  get name(): string {
    return this.selectedName;
  }

  isConfigured(): boolean {
    return false;
  }

  unconfiguredReason(): string {
    return `slot launcher "${this.selectedName}" is not configured`;
  }

  async start(): Promise<SlotLaunchResult> {
    throw new SlotLauncherError(this.unconfiguredReason());
  }

  async readRunEvidence(): Promise<ReadonlySet<string> | null> {
    return null;
  }

  async cancel(): Promise<void> {}
}

/** Select the Slot launcher from env; GitHub is the default until the local launcher lands. */
export function selectSlotLauncher(env: SlotLauncherEnv): SlotLauncher {
  const selected = (env.TUXPOOL_SLOT_LAUNCHER ?? DEFAULT_SLOT_LAUNCHER).trim().toLowerCase();
  const name = selected === "" ? DEFAULT_SLOT_LAUNCHER : selected;
  if (name === "github") return new GitHubSlotLauncher(env);
  return new UnconfiguredSlotLauncher(name);
}

function isAbortError(error: unknown): boolean {
  return (
    error !== null &&
    typeof error === "object" &&
    "name" in error &&
    (error as { name?: unknown }).name === "AbortError"
  );
}

/** A failed dispatch is an operator-facing fact, not just a status code. */
function describeDispatchFailure(status: number, detail: string | null): string {
  const reason =
    status === 401
      ? "the dispatch token was rejected"
      : status === 403
        ? "GitHub refused access; the account may be suspended or the token lacks repository access"
        : status === 404
          ? "repository or workflow not found; check GITHUB_REPO and SLOT_WORKFLOW, and that the account is active"
          : "GitHub rejected the dispatch";
  const suffix = detail === null ? "" : ` — ${detail}`;
  return `dispatch failed (${status}): ${reason}${suffix}`;
}

/** GitHub's own refusal text, bounded so a command stays a one-line status. */
async function readDispatchDetail(response: Response): Promise<string | null> {
  let text: string;
  try {
    text = (await response.text()).trim();
  } catch {
    return null;
  }
  if (text === "") return null;
  try {
    const parsed: unknown = JSON.parse(text);
    if (parsed !== null && typeof parsed === "object" && !Array.isArray(parsed)) {
      const message = (parsed as { message?: unknown }).message;
      if (typeof message === "string" && message.trim() !== "") {
        return message.replace(/\s+/g, " ").trim().slice(0, 160);
      }
    }
  } catch {
    // Not JSON; fall through to the raw text.
  }
  return text.replace(/\s+/g, " ").slice(0, 160);
}
