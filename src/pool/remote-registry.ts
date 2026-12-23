/**
 * The pool registry as an HTTP client for the pool Durable Object.
 *
 * `MemoryRegistry` cannot be shared across runners and the GitHub document pays
 * a commit per heartbeat. The Durable Object is the live store: one object owns
 * the records, applies the same duplicate rule, and answers over a small JSON
 * API. This adapter is only transport — the duplicate rule stays in the object,
 * and nothing above `PoolRegistry` knows the difference.
 *
 * Retries are deliberately narrow. A network drop, a timeout, a 429, or a 5xx
 * may be transient and is retried with exponential backoff. Any other 4xx means
 * the request itself is wrong (bad token, bad body), so retrying would only add
 * load to a problem the caller has to fix.
 */
import type {
  ExitRecord,
  PoolRegistry,
  RegisterResult,
  UnregisterRequest,
} from "./registry.ts";

export interface RemoteRegistryOptions {
  /** Base URL, e.g. https://tuxpool-edge.vonii.workers.dev (no trailing slash needed). */
  url: string;
  token: string;
  fetchImpl?: typeof fetch;
  /** Per-request timeout. Default 10_000. */
  timeoutMs?: number;
  /** Retries after the first attempt. Default 3. */
  maxRetries?: number;
  /** Backoff base in ms; doubles per attempt and is capped at 2 s. Default 200. Test hook. */
  retryBaseMs?: number;
}

/** A failed pool request. `status` is 0 when the failure was network or timeout. */
export class RemoteRegistryError extends Error {
  readonly status: number;
  readonly body: string;

  constructor(message: string, status: number, body: string) {
    super(message);
    this.name = "RemoteRegistryError";
    this.status = status;
    this.body = body;
  }
}

const MAX_RETRY_DELAY_MS = 2_000;
const MAX_BODY_CHARS = 500;

/** A body fragment small enough to log, with the bearer token scrubbed out. */
function truncate(text: string): string {
  return text.length > MAX_BODY_CHARS ? `${text.slice(0, MAX_BODY_CHARS)}…` : text;
}

export class RemoteRegistry implements PoolRegistry {
  private readonly url: string;
  private readonly token: string;
  private readonly fetchImpl: typeof fetch;
  private readonly timeoutMs: number;
  private readonly maxRetries: number;
  private readonly retryBaseMs: number;

  constructor(options: RemoteRegistryOptions) {
    this.url = options.url.replace(/\/+$/, "");
    this.token = options.token;
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.timeoutMs = options.timeoutMs ?? 10_000;
    this.maxRetries = options.maxRetries ?? 3;
    this.retryBaseMs = options.retryBaseMs ?? 200;
  }

  async register(record: ExitRecord, now?: number): Promise<RegisterResult> {
    const body: { record: ExitRecord; now?: number } = { record };
    if (now !== undefined) body.now = now;

    return this.request("POST", "/v1/register", body, (text) => {
      const parsed = this.parseJson(text, "register");
      if (typeof parsed !== "object" || parsed === null) {
        throw this.invalidResponse("register", text, "expected a RegisterResult object");
      }
      const { status, evicted } = parsed as { status?: unknown; evicted?: unknown };
      if (status !== "kept" && status !== "shadowed") {
        throw this.invalidResponse("register", text, `unexpected status ${JSON.stringify(status)}`);
      }
      if (!Array.isArray(evicted)) {
        throw this.invalidResponse("register", text, "expected an evicted array");
      }
      return { status, evicted: evicted as ExitRecord[] };
    });
  }

  async heartbeat(slot: string, now?: number): Promise<void> {
    const body: { slot: string; now?: number } = { slot };
    if (now !== undefined) body.now = now;

    await this.request("POST", "/v1/heartbeat", body, () => undefined);
  }

  async prune(ttlMs: number, now?: number): Promise<ExitRecord[]> {
    const body: { ttlMs: number; now?: number } = { ttlMs };
    if (now !== undefined) body.now = now;

    return this.request("POST", "/v1/prune", body, (text) => this.parseRecords(text, "prune"));
  }

  async unregister(request: UnregisterRequest): Promise<boolean> {
    const body: {
      ip: string;
      port: number;
      slot: string;
      now?: number;
      identity?: string;
      probeFailure?: string | null;
      probeOk?: boolean;
      lastProbeAt?: number | null;
      probeExpiresAt?: number | null;
    } = {
      ip: request.ip,
      port: request.port,
      slot: request.slot,
    };
    if (request.now !== undefined) body.now = request.now;
    if (request.identity !== undefined) body.identity = request.identity;
    if (request.probe?.probeFailure !== undefined) body.probeFailure = request.probe.probeFailure;
    if (request.probe?.probeOk !== undefined) body.probeOk = request.probe.probeOk;
    if (request.probe?.lastProbeAt !== undefined) body.lastProbeAt = request.probe.lastProbeAt;
    if (request.probe?.probeExpiresAt !== undefined) {
      body.probeExpiresAt = request.probe.probeExpiresAt;
    }

    return this.request("POST", "/v1/unregister", body, (text) => {
      const parsed = text === "" ? null : (JSON.parse(text) as { removed?: unknown });
      return parsed?.removed === true;
    });
  }

  async list(): Promise<ExitRecord[]> {
    return this.request("GET", "/v1/list", undefined, (text) => this.parseRecords(text, "list"));
  }

  /**
   * One logical call with retries. A retry re-sends the same body; every
   * endpoint is idempotent enough for that (register and heartbeat overwrite a
   * value, prune and list only report).
   */
  private async request<T>(
    method: "GET" | "POST",
    path: string,
    body: unknown,
    decode: (text: string) => T,
  ): Promise<T> {
    const attempts = this.maxRetries + 1;
    let lastError: unknown;

    for (let attempt = 0; attempt < attempts; attempt += 1) {
      let response: Response;
      try {
        response = await this.fetchImpl(`${this.url}${path}`, {
          method,
          headers: {
            authorization: `Bearer ${this.token}`,
            "content-type": "application/json",
          },
          ...(body === undefined ? {} : { body: JSON.stringify(body) }),
          signal: this.timeoutSignal(),
        });
      } catch (error) {
        // Network failure or the timeout abort: the request never got an answer.
        lastError = error;
        if (attempt < attempts - 1) {
          await this.sleep(attempt);
          continue;
        }
        const detail = this.describe(lastError);
        throw new RemoteRegistryError(
          `RemoteRegistry: ${method} ${path} failed after ${attempts} attempt(s): ${detail}`,
          0,
          "",
        );
      }

      if (response.ok) {
        return decode(await response.text());
      }

      const retryable = response.status === 429 || response.status >= 500;
      if (retryable && attempt < attempts - 1) {
        // Drop the unread body so the retry starts clean.
        await response.body?.cancel().catch(() => {});
        await this.sleep(attempt);
        continue;
      }

      const text = await this.readBody(response);
      throw new RemoteRegistryError(
        `RemoteRegistry: ${method} ${path} failed with HTTP ${response.status}${text === "" ? "" : `: ${text}`}`,
        response.status,
        text,
      );
    }

    // Unreachable: the loop either returns or throws on its last attempt.
    throw new RemoteRegistryError(
      `RemoteRegistry: ${method} ${path} failed: ${this.describe(lastError)}`,
      0,
      "",
    );
  }

  /** Exponential backoff: base, 2x, 4x… capped at 2 s. */
  private sleep(attempt: number): Promise<void> {
    const delay = Math.min(this.retryBaseMs * 2 ** attempt, MAX_RETRY_DELAY_MS);
    return new Promise((resolve) => setTimeout(resolve, delay));
  }

  /** A fresh timeout per attempt, so a prior abort cannot poison the retry. */
  private timeoutSignal(): AbortSignal | undefined {
    if (typeof AbortSignal.timeout !== "function") return undefined;
    return AbortSignal.timeout(this.timeoutMs);
  }

  /** Read a bounded, token-free slice of an error body. */
  private async readBody(response: Response): Promise<string> {
    try {
      return this.redact(truncate((await response.text()).trim()));
    } catch {
      return "";
    }
  }

  private parseJson(text: string, operation: string): unknown {
    try {
      return JSON.parse(text);
    } catch {
      throw this.invalidResponse(operation, text, "response was not valid JSON");
    }
  }

  private parseRecords(text: string, operation: string): ExitRecord[] {
    const parsed = this.parseJson(text, operation);
    if (!Array.isArray(parsed)) {
      throw this.invalidResponse(operation, text, "expected an array of records");
    }
    return parsed as ExitRecord[];
  }

  /** A protocol error on a 2xx response: still a failure, never a silent success. */
  private invalidResponse(operation: string, text: string, detail: string): RemoteRegistryError {
    const body = this.redact(truncate(text));
    return new RemoteRegistryError(
      `RemoteRegistry: ${operation} response invalid: ${detail}${body === "" ? "" : `: ${body}`}`,
      200,
      body,
    );
  }

  private describe(error: unknown): string {
    if (error instanceof Error) {
      const name = error.name === "TimeoutError" ? "request timed out" : error.name;
      return this.redact(`${name}: ${error.message}`);
    }
    return this.redact(String(error));
  }

  /** Never let the bearer token reach a log line or a thrown message. */
  private redact(text: string): string {
    return this.token === "" ? text : text.split(this.token).join("[redacted]");
  }
}
