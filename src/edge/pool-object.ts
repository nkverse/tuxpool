/**
 * The pool, as one Durable Object.
 *
 * This is the single source of truth the cockpit and every runner talk to. A
 * Durable Object is exactly the right shape for it: one instance named `pool`,
 * one thread of execution, storage that survives eviction, and WebSockets that
 * hibernate. Concurrency stops being a problem — two runners registering the same
 * address simply run one after the other, so no compare-and-swap, no lost update,
 * and no second copy of the duplicate rule.
 *
 * `register` delegates the duplicate decision to `reconcile`, which already knows
 * that a live exit outranks a dead one and that age breaks the tie. Sockets are
 * accepted through the hibernation API, so a quiet pool costs nothing to keep a
 * cockpit attached to.
 *
 * Authentication is *not* here. The worker verifies the bearer token or the
 * signed ticket and forwards role/slot claims as headers; this object trusts them.
 */
import {
  buildDispatchInputs,
  defaultPoolConfig,
  validateCountry,
  validatePoolConfig,
  validateStartParams,
  type PoolConfig,
} from "../pool/config.ts";
import { reconcile, type ExitRecord, type RegisterResult } from "../pool/registry.ts";
import type {
  ClientMessage,
  CommandAction,
  CommandRecord,
  CommandRequest,
  PoolSnapshot,
  RunnerReport,
  ServerMessage,
  SlotView,
  StartParams,
} from "../pool/protocol.ts";
import { PROTOCOL_VERSION } from "../pool/protocol.ts";

export interface PoolEnv {
  POOL: DurableObjectNamespace;
  /** Shared secret for runners and the cockpit. Set with `wrangler secret put`. */
  POOL_TOKEN: string;
  /** `owner/repo` that hosts the slot workflow. */
  GITHUB_REPO: string;
  /** Token that may dispatch/cancel workflows; absent means commands stay local. */
  GITHUB_DISPATCH_TOKEN?: string;
  /** Workflow file name. Default `slot.yml`. */
  SLOT_WORKFLOW?: string;
  /** Git ref to dispatch. Default `main`. */
  GITHUB_REF?: string;
  /** GitHub API origin for dispatch. Default `https://api.github.com`; tests point it at a stub. */
  GITHUB_API_BASE?: string;
}

/** What the operator asked for; kept apart from the runtime view so it outlives it. */
interface DesiredEntry {
  state: "running" | "stopped";
  updatedAt: number;
}

/** The runtime half of a slot; `desired` is derived from intent when read. */
type RuntimeSlotView = Omit<SlotView, "desired">;

interface StoredState {
  version: 1;
  exits: Record<string, ExitRecord>;
  slots: Record<string, RuntimeSlotView>;
  /** Never pruned and never written by a runner event. */
  desired: Record<string, DesiredEntry>;
  /** `null` means no document was ever written, so the defaults are effective. */
  config: PoolConfig | null;
  commands: CommandRecord[];
  duplicatesRemoved: number;
}

interface SocketAttachment {
  role: "runner" | "ui";
  slot: string | null;
  runId: string | null;
}

const MAX_COMMANDS = 50;
const ALARM_MS = 60_000;
/** A slot that has not reported for this long is forgotten, not just hidden. */
const SLOT_TTL_MS = 30 * 60_000;
const DEFAULT_EXIT_TTL_MS = 180_000;
const MAX_EXIT_TTL_MS = 60 * 60_000;

const emptyState = (): StoredState => ({
  version: 1,
  exits: {},
  slots: {},
  desired: {},
  config: null,
  commands: [],
  duplicatesRemoved: 0,
});

const recordKey = (record: Pick<ExitRecord, "ip" | "port">): string =>
  `${record.ip}:${record.port}`;

const json = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json; charset=utf-8" },
  });

const fail = (message: string, status = 400): Response => json({ error: message }, status);

export class PoolObject implements DurableObject {
  private state: StoredState = emptyState();
  private loaded = false;
  /** Sockets in their close handler are no longer live runners. */
  private readonly closingSockets = new Set<WebSocket>();

  constructor(
    private readonly ctx: DurableObjectState,
    private readonly env: PoolEnv,
  ) {
    this.ctx.blockConcurrencyWhile(async () => {
      this.state = await this.load();
      this.loaded = true;
      await this.armAlarm();
    });
  }

  private async load(): Promise<StoredState> {
    const stored = (await this.ctx.storage.get<StoredState>("pool")) ?? null;
    if (stored === null) return emptyState();
    // Storage outlives code, so never trust a document written by an older shape.
    return {
      version: 1,
      exits: stored.exits ?? {},
      slots: stored.slots ?? {},
      // A document written before intent existed simply has none; `running` is the
      // effective default, so no entry is the same as a running intent.
      desired: stored.desired ?? {},
      config: readStoredConfig(stored.config),
      commands: stored.commands ?? [],
      duplicatesRemoved: stored.duplicatesRemoved ?? 0,
    };
  }

  private async persist(): Promise<void> {
    await this.ctx.storage.put("pool", this.state);
  }

  private async armAlarm(): Promise<void> {
    const current = await this.ctx.storage.getAlarm();
    if (current === null) await this.ctx.storage.setAlarm(Date.now() + ALARM_MS);
  }

  async fetch(request: Request): Promise<Response> {
    if (!this.loaded) await this.ctx.storage.get("pool");
    const url = new URL(request.url);
    const path = url.pathname;

    if (path === "/socket") return this.openSocket(request);

    if (path === "/snapshot" && request.method === "GET") {
      return json(this.snapshot());
    }

    if (path === "/list" && request.method === "GET") {
      return json(await this.list());
    }

    if (path === "/config") {
      if (request.method === "GET") return json(this.config());
      if (request.method === "PUT") return this.handleConfig(request);
    }

    if (request.method !== "POST") return fail("method not allowed", 405);

    let body: unknown;
    try {
      body = await request.json();
    } catch {
      return fail("invalid json");
    }

    switch (path) {
      case "/register":
        return this.handleRegister(body);
      case "/heartbeat":
        return this.handleHeartbeat(body);
      case "/prune":
        return this.handlePrune(body);
      case "/unregister":
        return this.handleUnregister(body);
      case "/command":
        return this.handleCommand(request, body);
      default:
        return fail("not found", 404);
    }
  }

  // --- registry -----------------------------------------------------------

  private async handleRegister(body: unknown): Promise<Response> {
    const record = parseRecord((body as { record?: unknown } | null)?.record);
    if (record instanceof Response) return record;
    const result = await this.register(record);
    return json(result);
  }

  async register(record: ExitRecord): Promise<RegisterResult> {
    const key = recordKey(record);
    const existing = this.state.exits[key];
    // A refresh must not make an old exit look new: `firstSeen` is what lets it
    // outrank a fresher copy of the same address.
    const stored: ExitRecord = {
      ...record,
      firstSeen: existing?.firstSeen ?? record.firstSeen,
      lastSeen: Date.now(),
    };
    this.state.exits[key] = stored;

    const { keep, evicted } = reconcile(Object.values(this.state.exits));
    for (const loser of evicted) {
      delete this.state.exits[recordKey(loser)];
      this.state.duplicatesRemoved += 1;
    }

    const survived = keep.some((kept) => recordKey(kept) === key);
    await this.persist();
    this.broadcast();
    return { status: survived ? "kept" : "shadowed", evicted };
  }

  private async handleHeartbeat(body: unknown): Promise<Response> {
    const slot = (body as { slot?: unknown } | null)?.slot;
    if (typeof slot !== "string" || slot === "") return fail("slot required");
    await this.heartbeat(slot);
    return json({ ok: true });
  }

  async heartbeat(slot: string): Promise<void> {
    const now = Date.now();
    for (const record of Object.values(this.state.exits)) {
      if (record.slot === slot) record.lastSeen = now;
    }
    const view = this.state.slots[slot];
    if (view !== undefined) {
      view.lastSeen = now;
      view.connected = this.runnerSockets(slot).length > 0;
    }
    await this.persist();
    this.broadcast();
  }

  private async handlePrune(body: unknown): Promise<Response> {
    const raw = (body as { ttlMs?: unknown } | null)?.ttlMs;
    const ttlMs = typeof raw === "number" && Number.isFinite(raw) ? raw : DEFAULT_EXIT_TTL_MS;
    const dropped = await this.prune(ttlMs);
    return json(dropped);
  }

  async prune(ttlMs: number): Promise<ExitRecord[]> {
    const now = Date.now();
    const ttl = Math.min(Math.max(ttlMs, 10_000), MAX_EXIT_TTL_MS);
    const dropped: ExitRecord[] = [];
    let changed = false;
    for (const [key, record] of Object.entries(this.state.exits)) {
      if (now - record.lastSeen > ttl) {
        delete this.state.exits[key];
        dropped.push(record);
        changed = true;
      }
    }
    for (const [slot, view] of Object.entries(this.state.slots)) {
      if (now - view.lastSeen > Math.max(ttl * 2, SLOT_TTL_MS)) {
        delete this.state.slots[slot];
        // A deleted slot view changes the snapshot even when no exit went with
        // it, so it must be persisted and pushed like any other mutation.
        changed = true;
      }
    }
    if (changed) {
      await this.persist();
      this.broadcast();
    }
    return dropped;
  }

  async list(): Promise<ExitRecord[]> {
    return Object.values(this.state.exits).map((record) => ({ ...record }));
  }

  // --- config -------------------------------------------------------------

  /** The effective document: stored config, or the defaults when none exists. */
  config(): PoolConfig {
    const stored = this.state.config;
    if (stored === null) return defaultPoolConfig(0);
    return {
      slots: [...stored.slots],
      defaults: { ...stored.defaults },
      updatedAt: stored.updatedAt,
    };
  }

  private async handleConfig(request: Request): Promise<Response> {
    let body: unknown;
    try {
      body = await request.json();
    } catch {
      return fail("invalid json");
    }
    // Validate before mutating anything: a refused write changes nothing.
    const error = validatePoolConfig(body);
    if (error !== null) return fail(error);

    const input = body as PoolConfig;
    const now = Date.now();
    const current = this.config();
    const next: PoolConfig = {
      slots: [...input.slots],
      defaults: {
        country: input.defaults.country,
        roots: input.defaults.roots,
        branch: input.defaults.branch,
        holdMinutes: input.defaults.holdMinutes,
        maxCycles: input.defaults.maxCycles,
      },
      // The server owns the timestamp; a client cannot backdate a write.
      updatedAt: now,
    };

    await this.applyConfig(current, next, request, now);
    return json(next);
  }

  /**
   * Inventory diff. Adding a slot is intent only, so configuring inventory never
   * spends a change. Removing a slot is also intent, plus a stop for a runner
   * that is still attached; the stopped record stays so a supervisor cycle
   * cannot resurrect the slot.
   */
  private async applyConfig(
    current: PoolConfig,
    next: PoolConfig,
    request: Request,
    now: number,
  ): Promise<void> {
    const before = new Set(current.slots);
    const after = new Set(next.slots);
    const issuedBy = request.headers.get("x-pool-role") === "runner" ? "runner" : "ui";

    for (const slot of next.slots) {
      if (!before.has(slot)) this.setDesired(slot, "running", now);
    }
    this.state.config = next;

    for (const slot of current.slots) {
      if (after.has(slot)) continue;
      this.setDesired(slot, "stopped", now);
      // Removing an idle slot is intent only; issuing a stop for a runner that
      // is not there would flood the command log on a first save.
      if (this.runnerSockets(slot).length === 0) continue;
      const command = this.newCommand("stop", slot, null, null, issuedBy, now);
      this.stop(command);
      this.recordCommand(command);
    }

    await this.persist();
    this.broadcast();
  }

  private async handleUnregister(body: unknown): Promise<Response> {
    const input = (body ?? {}) as { ip?: unknown; port?: unknown; slot?: unknown };
    if (typeof input.ip !== "string" || input.ip === "") return fail("ip required");
    if (typeof input.port !== "number" || !Number.isInteger(input.port)) {
      return fail("port required");
    }
    if (typeof input.slot !== "string" || input.slot === "") return fail("slot required");
    const removed = await this.unregister(input.ip, input.port, input.slot);
    return json({ removed });
  }

  /** Only the slot holding the exit may remove it, so a loser cannot delete a win. */
  async unregister(ip: string, port: number, slot: string): Promise<boolean> {
    const key = `${ip}:${port}`;
    const record = this.state.exits[key];
    if (record === undefined || record.slot !== slot) return false;
    delete this.state.exits[key];
    await this.persist();
    this.broadcast();
    return true;
  }

  // --- commands -----------------------------------------------------------

  private async handleCommand(request: Request, body: unknown): Promise<Response> {
    const input = (body ?? {}) as CommandRequest;
    const action = input.action;
    if (action !== "start" && action !== "stop" && action !== "rotate" && action !== "drain") {
      return fail("unknown action");
    }
    if (action !== "start" && (typeof input.slot !== "string" || input.slot === "")) {
      return fail("slot required");
    }
    // The worker forwards the verified role; a body field is never trusted.
    const issuedBy = request.headers.get("x-pool-role") === "runner" ? "runner" : "ui";
    const command = await this.command({
      action,
      ...(typeof input.slot === "string" ? { slot: input.slot } : {}),
      ...(typeof input.arg === "string" ? { arg: input.arg } : {}),
      ...(typeof input.params === "object" && input.params !== null
        ? { params: input.params }
        : {}),
    }, issuedBy);
    const status = command.status === "failed" ? 502 : 202;
    return json(command, status);
  }

  async command(request: CommandRequest, issuedBy = "ui"): Promise<CommandRecord> {
    const now = Date.now();
    const command = this.newCommand(
      request.action,
      request.slot ?? null,
      request.arg ?? null,
      request.params ?? null,
      issuedBy,
      now,
    );

    switch (request.action) {
      case "start": {
        // Country rides as `arg`; numeric parameters ride as `params`. Validate
        // both before touching intent or the network, so a bad value changes
        // nothing and dispatches nothing.
        const countryError =
          request.arg === undefined ? null : validateCountry(request.arg);
        const invalid = countryError ?? validateStartParams(request.params ?? {});
        if (invalid !== null) {
          command.status = "failed";
          command.result = invalid;
          break;
        }
        // Intent is recorded even when the dispatch is refused (a runner may
        // have connected between the click and this request).
        if (command.slot !== null) this.setDesired(command.slot, "running", now);
        await this.dispatch(command);
        break;
      }
      case "stop":
        if (command.slot !== null) this.setDesired(command.slot, "stopped", now);
        this.stop(command);
        break;
      default:
        // Drain and rotate act on a live runner; intent is left alone.
        this.deliver(command);
    }

    this.recordCommand(command);
    await this.persist();
    this.broadcast();
    return command;
  }

  private newCommand(
    action: CommandAction,
    slot: string | null,
    arg: string | null,
    params: StartParams | null,
    issuedBy: string,
    now: number,
  ): CommandRecord {
    return {
      id: crypto.randomUUID(),
      action,
      slot,
      arg,
      params,
      issuedAt: now,
      issuedBy,
      status: "queued",
      result: null,
    };
  }

  private recordCommand(command: CommandRecord): void {
    this.state.commands = [...this.state.commands, command].slice(-MAX_COMMANDS);
  }

  /** Record durable intent; only `start` and `stop` call this. */
  private setDesired(slot: string, state: DesiredEntry["state"], now: number): void {
    this.state.desired[slot] = { state, updatedAt: now };
  }

  /**
   * `stop` with no runner is already done: intent is durable, so there is nothing
   * to deliver and pretending it failed would be a lie.
   */
  private stop(command: CommandRecord): void {
    const slot = command.slot;
    if (slot === null) {
      command.status = "failed";
      command.result = "slot required";
      return;
    }
    const sockets = this.runnerSockets(slot);
    if (sockets.length === 0) {
      // Nothing to deliver: the durable intent is the ack. A view that exists
      // has no runner to report a phase, so `stopped` is the confirmed state.
      const view = this.state.slots[slot];
      if (view !== undefined) {
        view.phase = "stopped";
        view.lastSeen = Date.now();
      }
      command.status = "acked";
      command.result = "stopped; no runner connected";
      return;
    }
    this.sendToRunners(sockets, command);
  }

  /** Send a command to the runner holding the slot. */
  private deliver(command: CommandRecord): void {
    const slot = command.slot;
    if (slot === null) {
      command.status = "failed";
      command.result = "slot required";
      return;
    }
    const sockets = this.runnerSockets(slot);
    if (sockets.length === 0) {
      command.status = "failed";
      command.result = "slot is not connected";
      return;
    }
    // Rotating spends one change. The cockpit disables the control at zero, but
    // its snapshot can be one report stale; refuse here rather than deliver a
    // change the bucket cannot pay for. A later runner ack still wins.
    if (command.action === "rotate") {
      const allowance = this.state.slots[slot]?.allowance;
      if (allowance === 0) {
        command.status = "failed";
        command.result = "no change allowance left on this bucket";
        return;
      }
    }
    // Delivery is not confirmation: the phase changes only when the runner acks
    // or reports, so the cockpit never shows an optimistic state.
    this.sendToRunners(sockets, command);
  }

  private sendToRunners(sockets: WebSocket[], command: CommandRecord): void {
    const payload = JSON.stringify({ type: "command", command } satisfies ServerMessage);
    for (const socket of sockets) {
      try {
        socket.send(payload);
      } catch {
        /* a broken socket is handled by its close event */
      }
    }
    command.status = "delivered";
  }

  /** `start` goes to GitHub, because a slot with no runner has no socket. */
  private async dispatch(command: CommandRecord): Promise<void> {
    const slot = command.slot;
    if (slot === null) {
      command.status = "failed";
      command.result = "slot required";
      return;
    }
    // Refuse before touching the network: a second run would race the first.
    if (this.runnerSockets(slot).length > 0) {
      command.status = "failed";
      command.result = "slot is already connected";
      return;
    }
    const token = this.env.GITHUB_DISPATCH_TOKEN;
    const repo = this.env.GITHUB_REPO;
    if (token === undefined || token === "" || repo === undefined || repo === "") {
      command.status = "failed";
      command.result = "workflow dispatch is not configured";
      return;
    }

    const workflow = this.env.SLOT_WORKFLOW ?? "slot.yml";
    // The cockpit's values win; anything it omitted comes from the pool config,
    // never from the workflow's own defaults, so an edited default is honoured.
    const inputs = buildDispatchInputs(
      slot,
      command.arg,
      command.params,
      this.config().defaults,
    );
    const apiBase = (this.env.GITHUB_API_BASE ?? "https://api.github.com").replace(/\/+$/, "");
    try {
      const response = await fetch(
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
          body: JSON.stringify({ ref: this.env.GITHUB_REF ?? "main", inputs }),
        },
      );
      if (!response.ok) {
        command.status = "failed";
        command.result = `dispatch failed (${response.status})`;
        return;
      }
      // Dispatch is not a report: the slot's phase stays whatever the runner
      // last said until the new runner connects and reports.
      command.status = "delivered";
      command.result = "workflow dispatched";
    } catch (error) {
      command.status = "failed";
      command.result = `dispatch failed (${(error as Error).message})`;
    }
  }

  // --- sockets ------------------------------------------------------------

  private openSocket(request: Request): Response {
    if (request.headers.get("upgrade")?.toLowerCase() !== "websocket") {
      return fail("expected a websocket upgrade", 426);
    }
    const role = request.headers.get("x-pool-role") === "runner" ? "runner" : "ui";
    const slot = request.headers.get("x-pool-slot");
    const runId = request.headers.get("x-pool-run-id");
    const attachment: SocketAttachment = {
      role,
      slot: role === "runner" ? slot : null,
      runId,
    };

    const pair = new WebSocketPair();
    const client = pair[0] as unknown as WebSocket;
    const server = pair[1] as unknown as WebSocket;
    this.ctx.acceptWebSocket(server);
    server.serializeAttachment(attachment);

    if (role === "runner" && slot !== null) {
      const now = Date.now();
      const existing = this.state.slots[slot];
      this.state.slots[slot] = {
        slot,
        bucket: request.headers.get("x-pool-bucket") ?? existing?.bucket ?? null,
        country: request.headers.get("x-pool-country") ?? existing?.country ?? null,
        phase: existing?.phase ?? "building",
        connected: true,
        leasable: existing?.leasable ?? 0,
        uniqueIps: existing?.uniqueIps ?? 0,
        changesSpent: existing?.changesSpent ?? 0,
        allowance: existing?.allowance ?? null,
        runId: runId ?? existing?.runId ?? null,
        connectedAt: now,
        lastSeen: now,
      };
      void this.persist();
    }

    const hello: ServerMessage = {
      type: "hello",
      role,
      slot,
      snapshot: this.snapshot(),
    };
    try {
      server.send(JSON.stringify(hello));
    } catch {
      /* the client will reconnect */
    }

    return new Response(null, {
      status: 101,
      webSocket: client,
    } as ResponseInit & { webSocket: WebSocket });
  }

  async webSocketMessage(ws: WebSocket, message: string | ArrayBuffer): Promise<void> {
    if (typeof message !== "string") return;
    let parsed: ClientMessage;
    try {
      parsed = JSON.parse(message) as ClientMessage;
    } catch {
      return;
    }
    const attachment = (ws.deserializeAttachment() as SocketAttachment | null) ?? null;

    switch (parsed.type) {
      case "ping":
        this.send(ws, { type: "pong", at: Date.now() });
        return;
      case "report": {
        if (attachment?.role !== "runner" || !isReport(parsed.report)) return;
        this.applyReport(parsed.report);
        await this.persist();
        this.broadcast();
        return;
      }
      case "ack": {
        // Only the runner that owns the command's slot may ack it: a UI socket
        // or another slot's runner must not turn `delivered` into `acked`.
        if (attachment?.role !== "runner" || attachment.slot === null) return;
        const command = this.state.commands.find((entry) => entry.id === parsed.id);
        if (command === undefined || command.slot !== attachment.slot) return;
        command.status = parsed.ok ? "acked" : "failed";
        command.result = parsed.result ?? command.result;
        if (parsed.ok) {
          const view = this.state.slots[attachment.slot];
          if (view !== undefined) {
            if (command.action === "stop") view.phase = "stopped";
            else if (command.action === "drain") view.phase = "draining";
            // Rotate leaves the phase to the runner's own report.
          }
        }
        await this.persist();
        this.broadcast();
        return;
      }
      default:
        return;
    }
  }

  async webSocketClose(ws: WebSocket): Promise<void> {
    // A close handler can still see its socket in `getWebSockets`; exclude it so
    // the snapshot it broadcasts already reports the slot as disconnected.
    this.closingSockets.add(ws);
    try {
      const attachment = (ws.deserializeAttachment() as SocketAttachment | null) ?? null;
      if (attachment?.role === "runner" && attachment.slot !== null) {
        const view = this.state.slots[attachment.slot];
        if (view !== undefined) {
          view.connected = false;
          view.phase = view.phase === "stopped" ? "stopped" : "offline";
          // The tree is gone with the socket, so a stale report must not keep
          // advertising exits the pool no longer has.
          view.leasable = 0;
          view.uniqueIps = 0;
          view.lastSeen = Date.now();
        }
        await this.persist();
        this.broadcast();
      }
    } finally {
      this.closingSockets.delete(ws);
    }
  }

  async webSocketError(ws: WebSocket): Promise<void> {
    await this.webSocketClose(ws);
  }

  private send(ws: WebSocket, message: ServerMessage): void {
    try {
      ws.send(JSON.stringify(message));
    } catch {
      /* the close event will clean up */
    }
  }

  private runnerSockets(slot: string): WebSocket[] {
    return this.ctx.getWebSockets().filter((socket) => {
      if (this.closingSockets.has(socket)) return false;
      const attachment = socket.deserializeAttachment() as SocketAttachment | null;
      return attachment?.role === "runner" && attachment.slot === slot;
    });
  }

  private applyReport(report: RunnerReport): void {
    const now = Date.now();
    const existing = this.state.slots[report.slot];
    this.state.slots[report.slot] = {
      slot: report.slot,
      bucket: report.bucket,
      country: report.country,
      phase: report.phase,
      connected: true,
      leasable: report.leasable,
      uniqueIps: report.uniqueIps,
      changesSpent: report.changesSpent,
      allowance: report.allowance,
      runId: report.runId ?? existing?.runId ?? null,
      connectedAt: existing?.connectedAt ?? now,
      lastSeen: now,
    };
  }

  // --- snapshot -----------------------------------------------------------

  snapshot(): PoolSnapshot {
    const now = Date.now();
    const exits = Object.values(this.state.exits).sort(
      (a, b) => a.firstSeen - b.firstSeen || a.ip.localeCompare(b.ip),
    );
    // Intent outlives the runtime view, so a slot the operator stopped still shows
    // up after its runner is gone and after a prune.
    const names = new Set([
      ...Object.keys(this.state.slots),
      ...Object.keys(this.state.desired),
    ]);
    const slots = [...names]
      .map((slot) => this.slotView(slot, now))
      .sort((a, b) => a.slot.localeCompare(b.slot));
    const connected = slots.filter((slot) => slot.connected);

    return {
      version: PROTOCOL_VERSION,
      now,
      exits,
      slots,
      counts: {
        exits: exits.length,
        uniqueIps: new Set(exits.map((exit) => exit.ip)).size,
        // Only a connected slot holds anything; a stopped one may still be in the
        // list for history, but its exits were released on the way out.
        leasable: connected.reduce((total, slot) => total + slot.leasable, 0),
        slots: slots.length,
        connectedSlots: connected.length,
        duplicatesRemoved: this.state.duplicatesRemoved,
      },
      commands: this.state.commands,
      config: this.config(),
      repo: this.env.GITHUB_REPO ?? "",
    };
  }

  /** A runtime view, or an intent-only slot when no runner has reported yet. */
  private slotView(slot: string, now: number): SlotView {
    const intent = this.state.desired[slot];
    const desired = intent?.state ?? "running";
    const view = this.state.slots[slot];
    if (view === undefined) {
      return {
        slot,
        desired,
        bucket: null,
        country: null,
        phase: "offline",
        connected: false,
        leasable: 0,
        uniqueIps: 0,
        changesSpent: 0,
        allowance: null,
        runId: null,
        connectedAt: null,
        lastSeen: intent?.updatedAt ?? now,
      };
    }
    // A stored `connected` flag can outlive the socket after a worker restart.
    // The live socket set is the truth; the phase follows the intent when there
    // is no runner left to report one.
    const connected = this.runnerSockets(slot).length > 0;
    return {
      ...view,
      desired,
      connected,
      phase: connected ? view.phase : desired === "stopped" ? "stopped" : "offline",
    };
  }

  private broadcast(): void {
    const sockets = this.ctx.getWebSockets();
    if (sockets.length === 0) return;
    const payload = JSON.stringify({
      type: "snapshot",
      snapshot: this.snapshot(),
    } satisfies ServerMessage);
    for (const socket of sockets) {
      const attachment = socket.deserializeAttachment() as SocketAttachment | null;
      if (attachment?.role !== "ui") continue;
      try {
        socket.send(payload);
      } catch {
        /* ignore */
      }
    }
  }

  // --- alarm --------------------------------------------------------------

  async alarm(): Promise<void> {
    await this.prune(DEFAULT_EXIT_TTL_MS);
    await this.ctx.storage.setAlarm(Date.now() + ALARM_MS);
  }
}

function isReport(value: unknown): value is RunnerReport {
  if (value === null || typeof value !== "object") return false;
  const report = value as Record<string, unknown>;
  return (
    typeof report.slot === "string" &&
    typeof report.phase === "string" &&
    typeof report.leasable === "number" &&
    typeof report.uniqueIps === "number" &&
    typeof report.changesSpent === "number"
  );
}

/** Storage outlives code: a config that fails today's validation reverts to defaults. */
function readStoredConfig(value: unknown): PoolConfig | null {
  if (value === null || typeof value !== "object") return null;
  if (validatePoolConfig(value) !== null) return null;
  const config = value as PoolConfig;
  if (typeof config.updatedAt !== "number") return null;
  return config;
}

/** Validate a record at the boundary; storage must never hold a malformed exit. */
function parseRecord(value: unknown): ExitRecord | Response {
  if (value === null || typeof value !== "object") return fail("record required");
  const record = value as Record<string, unknown>;
  const ip = record.ip;
  const port = record.port;
  const slot = record.slot;
  if (typeof ip !== "string" || ip === "") return fail("record.ip required");
  if (typeof port !== "number" || !Number.isInteger(port) || port <= 0) {
    return fail("record.port must be a positive integer");
  }
  if (typeof slot !== "string" || slot === "") return fail("record.slot required");
  const firstSeen = typeof record.firstSeen === "number" ? record.firstSeen : Date.now();
  return {
    ip,
    port,
    country: typeof record.country === "string" ? record.country : null,
    city: typeof record.city === "string" ? record.city : null,
    slot,
    bucket: typeof record.bucket === "string" ? record.bucket : null,
    live: record.live === true,
    firstSeen,
    lastSeen: typeof record.lastSeen === "number" ? record.lastSeen : firstSeen,
  };
}
