/**
 * The pool registry kept as one JSON document on a GitHub branch.
 *
 * GitHub's Contents API has no transactions, so a read-modify-write can lose an
 * update when two runners touch the document at once. The write is therefore a
 * compare-and-swap on the blob SHA: every PUT names the SHA it read, and GitHub
 * rejects the write with 409/422 if someone else got there first. On that
 * rejection the whole change is replayed against a fresh read, so the two
 * updates compose instead of one overwriting the other.
 *
 * This is the zero-infrastructure shared store: no server, no database, just a
 * branch the runners already have credentials for. The duplicate rule itself is
 * not repeated here — `reconcile` from `registry.ts` is the single source of it.
 */
import { reconcile, type ExitRecord, type PoolRegistry, type RegisterResult } from "./registry.ts";

export interface GitHubRegistryOptions {
  token: string;
  owner: string;
  repo: string;
  /** Default "pool-state". Created from the default branch head if missing. */
  branch?: string;
  /** Default "registry.json". */
  path?: string;
  /** Default global fetch; injectable for tests. */
  fetchImpl?: typeof fetch;
  /** Default 5. */
  maxRetries?: number;
  /** Default "pool: update registry". */
  commitMessage?: string;
}

/** The one document the branch holds. `version` leaves room to migrate later. */
interface RegistryDocument {
  version: 1;
  updatedAt: number;
  exits: ExitRecord[];
}

const API_ROOT = "https://api.github.com";

function emptyDocument(): RegistryDocument {
  return { version: 1, updatedAt: 0, exits: [] };
}

function recordKey(record: Pick<ExitRecord, "ip" | "port">): string {
  return `${record.ip}:${record.port}`;
}

function isExitRecord(value: unknown): value is ExitRecord {
  if (typeof value !== "object" || value === null) return false;
  const record = value as Record<string, unknown>;
  return (
    typeof record.ip === "string" &&
    typeof record.port === "number" &&
    typeof record.slot === "string" &&
    typeof record.live === "boolean" &&
    typeof record.firstSeen === "number" &&
    typeof record.lastSeen === "number" &&
    (record.country === null || typeof record.country === "string") &&
    (record.city === null || typeof record.city === "string") &&
    (record.bucket === null || typeof record.bucket === "string")
  );
}

/** Parse a stored document, dropping entries that are not exit records. */
function parseDocument(text: string, path: string): RegistryDocument {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new Error(`GitHubRegistry: ${path} is not valid JSON`);
  }
  if (typeof parsed !== "object" || parsed === null) {
    throw new Error(`GitHubRegistry: ${path} is not a JSON object`);
  }
  const { updatedAt, exits } = parsed as { updatedAt?: unknown; exits?: unknown };
  if (!Array.isArray(exits)) {
    throw new Error(`GitHubRegistry: ${path} has no exits array`);
  }
  return {
    version: 1,
    updatedAt: typeof updatedAt === "number" ? updatedAt : 0,
    exits: exits.filter(isExitRecord),
  };
}

interface Change<T> {
  /** False when the change is a no-op, so no commit is made. */
  changed: boolean;
  result: T;
}

export class GitHubRegistry implements PoolRegistry {
  private readonly token: string;
  private readonly owner: string;
  private readonly repo: string;
  private readonly branch: string;
  private readonly path: string;
  private readonly fetchImpl: typeof fetch;
  private readonly maxRetries: number;
  private readonly commitMessage: string;

  /** Set once the branch is known to exist, so the check costs at most one round. */
  private branchReady = false;

  constructor(options: GitHubRegistryOptions) {
    this.token = options.token;
    this.owner = options.owner;
    this.repo = options.repo;
    this.branch = options.branch ?? "pool-state";
    this.path = options.path ?? "registry.json";
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.maxRetries = options.maxRetries ?? 5;
    this.commitMessage = options.commitMessage ?? "pool: update registry";
  }

  async register(record: ExitRecord, now = Date.now()): Promise<RegisterResult> {
    return this.transact(now, (doc) => {
      const key = recordKey(record);
      // A refresh of an exit we already hold must not make it look new: keep the
      // stored `firstSeen`, because `reconcile` lets the earlier copy win. Only
      // `lastSeen` moves. A genuinely new exit adopts the caller's `firstSeen`.
      const held = doc.exits.find((existing) => recordKey(existing) === key);
      const stored: ExitRecord = {
        ...record,
        firstSeen: held === undefined ? record.firstSeen : held.firstSeen,
        lastSeen: now,
      };
      // Replace a prior copy of this exact exit, then let `reconcile` settle any
      // other copy of the same IP by liveness and age. The losers leave the
      // document, so a runner that lost can drop what it holds.
      const others = doc.exits.filter((existing) => recordKey(existing) !== key);
      const { keep, evicted } = reconcile([...others, stored]);
      doc.exits = keep;

      const won = keep.some((existing) => recordKey(existing) === key);
      return { changed: true, result: { status: won ? "kept" : "shadowed", evicted } };
    });
  }

  async heartbeat(slot: string, now = Date.now()): Promise<void> {
    await this.transact<void>(now, (doc) => {
      let matched = false;
      for (const record of doc.exits) {
        if (record.slot === slot) {
          record.lastSeen = now;
          matched = true;
        }
      }
      return { changed: matched, result: undefined };
    });
  }

  async prune(ttlMs: number, now = Date.now()): Promise<ExitRecord[]> {
    return this.transact(now, (doc) => {
      const dropped = doc.exits.filter((record) => now - record.lastSeen > ttlMs);
      if (dropped.length === 0) return { changed: false, result: [] };
      doc.exits = doc.exits.filter((record) => now - record.lastSeen <= ttlMs);
      return { changed: true, result: dropped };
    });
  }

  async list(): Promise<ExitRecord[]> {
    const { doc } = await this.read();
    return doc.exits.map((record) => ({ ...record }));
  }

  /**
   * Replay one change until it sticks. Each attempt starts from a fresh read so
   * the change composes with whatever another runner committed in between; a
   * 409/422 is the Contents API saying the SHA we sent was stale.
   */
  private async transact<T>(now: number, change: (doc: RegistryDocument) => Change<T>): Promise<T> {
    const attempts = this.maxRetries + 1;
    let lastStatus: number | undefined;
    for (let attempt = 0; attempt < attempts; attempt += 1) {
      const { doc, sha } = await this.read();
      const { changed, result } = change(doc);
      if (!changed) return result;

      doc.updatedAt = now;
      const response = await this.put(doc, sha);
      if (response.ok) return result;

      if (response.status === 409 || response.status === 422) {
        // Lost the race: someone else wrote between our read and our PUT.
        lastStatus = response.status;
        continue;
      }
      throw new Error(
        `GitHubRegistry: writing ${this.path} on ${this.branch} failed with HTTP ${response.status}${await this.bodyDetail(response)}`,
      );
    }
    throw new Error(
      `GitHubRegistry: writing ${this.path} on ${this.branch} kept losing the compare-and-swap race after ${this.maxRetries} retries (last HTTP ${lastStatus})`,
    );
  }

  /** Read the document and its blob SHA. A missing file is an empty registry. */
  private async read(): Promise<{ doc: RegistryDocument; sha: string | undefined }> {
    const response = await this.request(
      `/repos/${this.owner}/${this.repo}/contents/${this.path}?ref=${encodeURIComponent(this.branch)}`,
    );

    if (response.status === 404) {
      // Either the file is not written yet or the branch is not there at all;
      // `ensureBranch` tells them apart and creates the branch once if needed.
      await this.ensureBranch();
      return { doc: emptyDocument(), sha: undefined };
    }
    if (!response.ok) {
      throw new Error(
        `GitHubRegistry: reading ${this.path} failed with HTTP ${response.status}${await this.bodyDetail(response)}`,
      );
    }

    const body = (await response.json()) as { content?: unknown; sha?: unknown };
    if (typeof body.content !== "string" || typeof body.sha !== "string") {
      throw new Error(`GitHubRegistry: ${this.path} response had no content or SHA`);
    }
    const text = Buffer.from(body.content, "base64").toString("utf8");
    return { doc: parseDocument(text, this.path), sha: body.sha };
  }

  /**
   * Make sure `branch` exists, at most once per instance. If it is missing it is
   * created from the repository's default branch head — an empty state branch,
   * not a copy of whatever the default branch holds.
   */
  private async ensureBranch(): Promise<void> {
    if (this.branchReady) return;

    const refPath = `/repos/${this.owner}/${this.repo}/git/ref/heads/${encodeURIComponent(this.branch)}`;
    const existing = await this.request(refPath);
    if (existing.ok) {
      this.branchReady = true;
      return;
    }
    if (existing.status !== 404) {
      throw new Error(
        `GitHubRegistry: checking branch ${this.branch} failed with HTTP ${existing.status}${await this.bodyDetail(existing)}`,
      );
    }

    const repoResponse = await this.request(`/repos/${this.owner}/${this.repo}`);
    if (!repoResponse.ok) {
      throw new Error(
        `GitHubRegistry: reading repository ${this.owner}/${this.repo} failed with HTTP ${repoResponse.status}${await this.bodyDetail(repoResponse)}`,
      );
    }
    const repoBody = (await repoResponse.json()) as { default_branch?: unknown };
    if (typeof repoBody.default_branch !== "string") {
      throw new Error(`GitHubRegistry: repository ${this.owner}/${this.repo} has no default branch`);
    }

    const defaultRefPath = `/repos/${this.owner}/${this.repo}/git/ref/heads/${encodeURIComponent(repoBody.default_branch)}`;
    const defaultRef = await this.request(defaultRefPath);
    if (!defaultRef.ok) {
      throw new Error(
        `GitHubRegistry: reading the head of ${repoBody.default_branch} failed with HTTP ${defaultRef.status}${await this.bodyDetail(defaultRef)}`,
      );
    }
    const refBody = (await defaultRef.json()) as { object?: { sha?: unknown } };
    const sha = refBody.object?.sha;
    if (typeof sha !== "string") {
      throw new Error(`GitHubRegistry: the head of ${repoBody.default_branch} had no SHA`);
    }

    const created = await this.request(`/repos/${this.owner}/${this.repo}/git/refs`, {
      method: "POST",
      body: JSON.stringify({ ref: `refs/heads/${this.branch}`, sha }),
    });
    // 422 means another runner created the branch between our check and this
    // POST; that is success for our purpose.
    if (!created.ok && created.status !== 422) {
      throw new Error(
        `GitHubRegistry: creating branch ${this.branch} failed with HTTP ${created.status}${await this.bodyDetail(created)}`,
      );
    }
    this.branchReady = true;
  }

  private async put(doc: RegistryDocument, sha: string | undefined): Promise<Response> {
    const body = {
      message: this.commitMessage,
      content: Buffer.from(JSON.stringify(doc), "utf8").toString("base64"),
      branch: this.branch,
      ...(sha === undefined ? {} : { sha }),
    };
    return this.request(`/repos/${this.owner}/${this.repo}/contents/${this.path}`, {
      method: "PUT",
      body: JSON.stringify(body),
    });
  }

  private request(path: string, init: RequestInit = {}): Promise<Response> {
    const headers: Record<string, string> = {
      Authorization: `Bearer ${this.token}`,
      Accept: "application/vnd.github+json",
      "X-GitHub-Api-Version": "2022-11-28",
    };
    if (init.body !== undefined && init.body !== null) headers["Content-Type"] = "application/json";
    return this.fetchImpl(`${API_ROOT}${path}`, { ...init, headers });
  }

  /** A short piece of an error body, for a clear failure without the token. */
  private async bodyDetail(response: Response): Promise<string> {
    try {
      const text = (await response.text()).trim();
      return text === "" ? "" : `: ${text.slice(0, 200)}`;
    } catch {
      return "";
    }
  }
}
