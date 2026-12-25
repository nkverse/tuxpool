/**
 * The Slot launcher boundary: how the Pool starts a Runner, reads run evidence
 * and cancels a launcher-owned run. The Pool core owns Slot policy and command
 * state; a launcher owns only the transport to the runner provider. Local
 * Docker is the default launcher; GitHub remains selectable through
 * TUXPOOL_SLOT_LAUNCHER or core config.
 */
import { workflowSlotName } from "./config.ts";
import { isSlotRunAlive, type LiveRun } from "./supervisor.ts";
import {
  DISPATCH_TIMEOUT_MS,
  SlotLauncherError,
  type SlotCancelRequest,
  type SlotLaunchRequest,
  type SlotLaunchResult,
  type SlotLauncher,
} from "./launcher-contract.ts";
import {
  DEFAULT_RUNNER_COMMAND,
  DEFAULT_RUNNER_IMAGE,
  LocalDockerSlotLauncher,
} from "../runtime/docker-launcher.ts";
import type { DockerClient, DockerHostConfig } from "../runtime/docker-types.ts";

export {
  DISPATCH_TIMEOUT_MS,
  SlotLauncherError,
  launcherFailureMessage,
  type SlotCancelRequest,
  type SlotLaunchRequest,
  type SlotLaunchResult,
  type SlotLauncher,
} from "./launcher-contract.ts";

export interface SlotLauncherEnv {
  GITHUB_REPO?: string;
  GITHUB_DISPATCH_TOKEN?: string;
  SLOT_WORKFLOW?: string;
  GITHUB_REF?: string;
  GITHUB_API_BASE?: string;
  TUXPOOL_SLOT_LAUNCHER?: string;
  TUXPOOL_RUNNER_IMAGE?: string;
  TUXPOOL_SERVER_ID?: string;
  TUXPOOL_POOL_ID?: string;
}

const DEFAULT_SLOT_LAUNCHER = "local";
const LOCAL_LAUNCHER_NAMES = new Set(["local", "docker", "local-docker"]);
const DEFAULT_SERVER_ID = "local";
const DEFAULT_POOL_ID = "tuxpool";

/** Options for resolving the default local Docker launcher from env. */
export interface SlotLauncherSelectionOptions {
  /** Injected Docker client; absent means the local launcher is unconfigured. */
  dockerClient?: DockerClient | null;
  /** Base container env passed on every local start. */
  dockerEnv?: Record<string, string>;
  /** Runner command prefix for local containers. */
  dockerCommand?: readonly string[];
  /** HostConfig overrides merged over the Runner defaults. */
  dockerHostConfig?: DockerHostConfig;
  /** Override the local run id generator in tests. */
  dockerRunIdFactory?: () => string;
}

/** The existing GitHub Actions workflow launcher, selected by TUXPOOL_SLOT_LAUNCHER=github. */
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

/**
 * Select the Slot launcher from env: local Docker is the default, with `local`,
 * `docker` and `local-docker` accepted, while `github` selects the workflow
 * fallback. Unknown names fail visibly as named failed Commands.
 */
export function selectSlotLauncher(
  env: SlotLauncherEnv,
  options: SlotLauncherSelectionOptions = {},
): SlotLauncher {
  const selected = (env.TUXPOOL_SLOT_LAUNCHER ?? DEFAULT_SLOT_LAUNCHER).trim().toLowerCase();
  const name = selected === "" ? DEFAULT_SLOT_LAUNCHER : selected;
  if (name === "github") return new GitHubSlotLauncher(env);
  if (LOCAL_LAUNCHER_NAMES.has(name)) {
    const image = (env.TUXPOOL_RUNNER_IMAGE ?? DEFAULT_RUNNER_IMAGE).trim();
    const serverId = (env.TUXPOOL_SERVER_ID ?? DEFAULT_SERVER_ID).trim() || DEFAULT_SERVER_ID;
    const poolId = (env.TUXPOOL_POOL_ID ?? DEFAULT_POOL_ID).trim() || DEFAULT_POOL_ID;
    return new LocalDockerSlotLauncher({
      client: options.dockerClient ?? null,
      image,
      serverId,
      poolId,
      env: options.dockerEnv ?? {},
      command: options.dockerCommand ?? DEFAULT_RUNNER_COMMAND,
      ...(options.dockerHostConfig === undefined
        ? {}
        : { hostConfig: options.dockerHostConfig }),
      ...(options.dockerRunIdFactory === undefined
        ? {}
        : { runIdFactory: options.dockerRunIdFactory }),
    });
  }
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
