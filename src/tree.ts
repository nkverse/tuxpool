/**
 * The tree pool.
 *
 * One Tuxler session per node. A node's exit is the tunnel its children dial
 * through, so a tree of depth D yields `branch^D` leasable leaves and consumes
 * every non-leaf as a tunnel. Depth multiplies rotation budget from level 2 down,
 * because children of the same parent share that parent's egress IP and therefore
 * that parent's bucket.
 *
 * Measured constraints this encodes:
 *   - the relay ignores a second change inside a few seconds -> `pacingMs`
 *   - a "successful" change can return an IP already held -> duplicate retry
 *   - the relay answers a US request with another country -> registry validation
 *   - a change that gets no reply is silence, not refusal -> reconnect and retry
 *   - a parent that cannot carry a tunnel wastes every child login -> gate it
 */
import net from "node:net";
import { once } from "node:events";
import type { Duplex } from "node:stream";

import { startSession, type TuxlerSession } from "./tuxler/control.ts";
import { XorSocket, tunneledTransport, type EndpointResolver } from "./tuxler/transport.ts";
import { cymruLookup, validateExit } from "./tuxler/validate.ts";
import { changesRemaining } from "./tuxler/account.ts";
import type { ChangeRequest } from "./tuxler/change.ts";
import { IpLedger } from "./ip-ledger.ts";

/** Distinguishes builder instances in the ledger's owner ids. */
let treeSequence = 0;

type NodeStatus = "pending" | "ready" | "dead";

export interface TreeNode {
  id: string;
  depth: number;
  parent: string | null;
  children: string[];
  status: NodeStatus;
  ip: string | null;
  port: number | null;
  country: string | null;
  city: string | null;
  changesSpent: number;
  lastError: string | null;
}

export interface TreeOptions {
  email: string;
  password: string;
  relayHost?: string;
  /** Where `serverN.ipsharkk.com` resolves. Identity in production; loopback in tests. */
  resolveEndpoint?: EndpointResolver;
  /** 0..3. 0 is a single root exit. */
  depth?: number;
  /** Child sessions per node. The relay was measured at >=5 concurrent tunnels per exit. */
  branch?: number;
  /** ISO-2, or "any". */
  country?: string;
  /** Minimum gap between two changes on the same session. */
  pacingMs?: number;
  changeTimeoutMs?: number;
  /**
   * Silence after which a session is unhealthy. Omit to derive it from the relay's
   * TIMEVAL; never set it below the heartbeat (~50 s) or a healthy idle session is
   * killed before the relay speaks.
   */
  silenceMs?: number;
  /** Retries for a duplicate, a rejected country, or a silent change. */
  retries?: number;
  /** How many node builds run at once. */
  concurrency?: number;
  /** Minutes to keep the tree alive after building. 0 builds and stops. */
  holdMinutes?: number;
  /**
   * The duplicate-IP ledger. Share one across every builder in a runner so two
   * roots cannot hand out the same live address; when omitted, the builder keeps
   * its own.
   */
  ledger?: IpLedger;
  /**
   * The change ledger shared across every builder a runner starts. Its home
   * bucket buys roots; every exit's own bucket buys the children dialled through
   * it (see `ChangeLedger`). A `LIMITS` reply with allowance left is a throttle
   * to retry, not an empty bucket.
   */
  changes?: ChangeLedger;
  onEvent?: (event: TreeEvent) => void;
}

/**
 * A `LIMITS` reply is a throttle, not an empty bucket, while allowance remains.
 * Live probes got it on `0/10` buckets and it charged nothing.
 */
export function limitIsThrottle(remaining: number | null): boolean {
  return remaining === null || remaining > 0;
}

/**
 * Changes the runner may still spend, split the way the relay meters them.
 *
 * A bucket is `(account, egress IP)`, so the children dialled through a root exit
 * spend that exit's bucket, not the home bucket the root was bought from
 * (docs/measurements.md §2). The home bucket therefore pays for depth-0 exits
 * only; every ready node's exit is a bucket for its own children. A bucket stays
 * `null` until a session through the exit reports a meter — and forever on an
 * unmetered account — because the relay's own `LIMITS` reply is then the only gate.
 */
export class ChangeLedger {
  /** The runner's own egress bucket: the only one that buys roots. */
  private home: number | null;
  /** Per-exit buckets, keyed by an instance-qualified node id; absent until reported. */
  private readonly buckets = new Map<string, number | null>();
  /** Changes spent since the slot started, across home and every exit bucket. */
  spent = 0;

  constructor(home: number | null) {
    this.home = home;
  }

  /** The home bucket's live remainder; `null` when the account is unmetered. */
  get homeRemaining(): number | null {
    return this.home;
  }

  /**
   * Allowance left in the bucket that pays for a child of `parentKey`; the home
   * bucket when `parentKey` is null. `null` means unmetered or not yet reported.
   */
  remainingFor(parentKey: string | null): number | null {
    if (parentKey === null) return this.home;
    return this.buckets.get(parentKey) ?? null;
  }

  /**
   * Record the bucket an exit hands to its children. Only the first child session
   * through an exit sees that bucket's opening state; later sessions report their
   * own spend, so overwriting would lose what the earlier children already spent.
   * An unmetered or not-yet-reported figure is not recorded, so a later session
   * can still supply it.
   */
  seed(parentKey: string, remaining: number | null): void {
    if (remaining === null || this.buckets.has(parentKey)) return;
    this.buckets.set(parentKey, remaining);
  }

  /** Spend one change from the bucket that pays for a child of `parentKey`. */
  spend(parentKey: string | null): void {
    const remaining = this.remainingFor(parentKey);
    if (remaining !== null) {
      if (parentKey === null) this.home = Math.max(0, remaining - 1);
      else this.buckets.set(parentKey, Math.max(0, remaining - 1));
    }
    this.spent += 1;
  }

  /**
   * Total allowance left across the home bucket and every known exit bucket.
   * `null` only when the account itself is unmetered: an unknown exit bucket says
   * nothing about the ones already reported.
   */
  get remaining(): number | null {
    if (this.home === null) return null;
    let total = this.home;
    for (const remaining of this.buckets.values()) {
      if (remaining !== null) total += remaining;
    }
    return total;
  }
}

export interface TreeEvent {
  at: number;
  node: string;
  kind: "spawn" | "ready" | "dead" | "duplicate" | "refused";
  detail: string;
}

export interface TreeReport {
  startedAt: number;
  durationMs: number;
  depthRequested: number;
  depthReached: number;
  branch: number;
  country: string;
  nodes: number;
  ready: number;
  leaves: number;
  leasable: number;
  uniqueIps: number;
  changesSpent: number;
  failures: Record<string, number>;
  byDepth: Array<{ depth: number; nodes: number; ready: number }>;
  exits: Array<{
    id: string;
    depth: number;
    ip: string;
    port: number;
    country: string | null;
    city: string | null;
    leasable: boolean;
  }>;
}

interface ExitRef {
  host: string;
  port: number;
}

const DEFAULTS = {
  relayHost: "server1.ipsharkk.com",
  depth: 3,
  branch: 5,
  country: "US",
  pacingMs: 5_000,
  changeTimeoutMs: 30_000,
  // No silence override on purpose. `startSession` derives it from the relay's
  // announced TIMEVAL (a live session beats every 50 s), and a hard 20 s here was
  // shorter than that heartbeat: a healthy idle session was declared silent and
  // destroyed, taking an in-flight change with it.
  retries: 2,
  concurrency: 4,
  holdMinutes: 0,
};

const noop = () => {};

/** How long to wait for the account frames that size a freshly opened exit's bucket. */
const SEED_BUCKET_WAIT_MS = 2_000;

/** Open a TCP stream to `target`, tunneled through `exits` in order (root first). */
export async function dialThrough(
  exits: ExitRef[],
  target: ExitRef,
  connectTimeoutMs = 9_000,
): Promise<Duplex> {
  const first = exits[0] ?? target;
  const raw = net.connect({ host: first.host, port: first.port });
  raw.setNoDelay(true);
  raw.setKeepAlive(true, 15_000);
  await Promise.race([
    once(raw, "connect"),
    new Promise<never>((_resolve, reject) => {
      const timer = setTimeout(() => {
        raw.destroy();
        reject(new Error(`connect to ${first.host}:${first.port} timed out`));
      }, connectTimeoutMs);
      raw.once("connect", () => clearTimeout(timer));
      raw.once("error", () => clearTimeout(timer));
    }),
  ]);

  let stream: Duplex = new XorSocket(raw);
  const hops = [...exits.slice(1), target];
  for (let index = 0; index < hops.length; index += 1) {
    const hop = hops[index]!;
    stream.write(Buffer.from(`<h>${hop.host}<p>${hop.port}</p></h>`, "latin1"));
    if (index < hops.length - 1) stream = new XorSocket(stream);
  }
  return stream;
}

async function mapLimit<T, R>(
  items: T[],
  limit: number,
  run: (item: T) => Promise<R>,
): Promise<R[]> {
  const out = new Array<R>(items.length);
  let cursor = 0;
  const workers = Array.from({ length: Math.max(1, Math.min(limit, items.length)) }, async () => {
    for (;;) {
      const index = cursor++;
      if (index >= items.length) return;
      out[index] = await run(items[index]!);
    }
  });
  await Promise.all(workers);
  return out;
}

export class TreeBuilder {
  private readonly options: Required<
    Omit<TreeOptions, "onEvent" | "ledger" | "silenceMs" | "changes" | "resolveEndpoint">
  > & {
    onEvent: (e: TreeEvent) => void;
    silenceMs?: number;
    changes?: ChangeLedger;
    resolveEndpoint?: EndpointResolver;
  };
  private readonly nodes = new Map<string, TreeNode>();
  private readonly sessions = new Map<string, TuxlerSession>();
  private readonly exits = new Map<string, ExitRef>();
  private readonly ledger: IpLedger;
  private readonly instanceId: number;
  private readonly failures: Record<string, number> = {};
  private readonly lastChangeAt = new Map<string, number>();
  private readonly tunnelFailures = new Map<string, number>();
  private readonly lookup = cymruLookup();
  private readonly startedAt = Date.now();
  private sequence = 0;

  constructor(options: TreeOptions) {
    this.options = {
      ...DEFAULTS,
      ...options,
      onEvent: options.onEvent ?? noop,
    };
    this.ledger = options.ledger ?? new IpLedger();
    this.instanceId = treeSequence++;
  }

  get tree(): TreeNode[] {
    return [...this.nodes.values()];
  }

  private emit(node: string, kind: TreeEvent["kind"], detail: string) {
    this.options.onEvent({ at: Date.now(), node, kind, detail });
  }

  private fail(kind: string) {
    this.failures[kind] = (this.failures[kind] ?? 0) + 1;
  }

  /**
   * A ledger key unique across every builder a runner starts: node ids restart at
   * `root` in each builder, so a bare id would make two roots share one bucket.
   */
  private bucketKey(nodeId: string): string {
    return `${this.instanceId}:${nodeId}`;
  }

  /** The bucket that pays for this node's changes: its parent's, or home for a root. */
  private payingBucket(node: TreeNode): string | null {
    return node.parent === null ? null : this.bucketKey(node.parent);
  }

  /**
   * The bucket that would pay to replace `nodeId`, or `null` when the ledger has
   * no figure for it. Used by the runner's `rotate` gate.
   */
  changeAllowance(nodeId: string): number | null {
    const node = this.nodes.get(nodeId);
    if (node === undefined) return null;
    return this.options.changes?.remainingFor(this.payingBucket(node)) ?? null;
  }

  /** Exits from the root down to `id`, inclusive. */
  private lineage(id: string): ExitRef[] {
    const chain: ExitRef[] = [];
    let cursor: string | null = id;
    while (cursor !== null) {
      const node: TreeNode | undefined = this.nodes.get(cursor);
      if (node === undefined) break;
      const exit = this.exits.get(node.id);
      if (exit !== undefined) chain.unshift(exit);
      cursor = node.parent;
    }
    return chain;
  }

  /**
   * Whether this node's exit is still held and answering. A claim in flight (the
   * node is still `pending`) counts as live, so two concurrent successes on the
   * same address cannot both claim it; a stopped session does not.
   */
  private nodeIsLive(nodeId: string): boolean {
    const node = this.nodes.get(nodeId);
    if (node === undefined || node.status === "dead") return false;
    const session = this.sessions.get(nodeId);
    return session === undefined || session.snapshot().state === "connected";
  }

  private async pace(id: string) {
    const last = this.lastChangeAt.get(id);
    if (last === undefined) return;
    const wait = last + this.options.pacingMs - Date.now();
    if (wait > 0) await new Promise((resolve) => setTimeout(resolve, wait));
  }

  private async openSession(node: TreeNode): Promise<TuxlerSession> {
    const chain = node.parent === null ? [] : this.lineage(node.parent);
    // Exit hosts are resolved the same way the session's own entry host is: identity
    // in production, loopback under the fake relay.
    const resolve = this.options.resolveEndpoint;
    const path = resolve === undefined ? chain : chain.map((exit) => resolve(exit.host, exit.port));
    return startSession({
      host: this.options.relayHost,
      port: 29_990,
      email: this.options.email,
      password: this.options.password,
      silenceMs: this.options.silenceMs,
      changeTimeoutMs: this.options.changeTimeoutMs,
      resolveEndpoint: this.options.resolveEndpoint,
      ...(node.parent === null
        ? {}
        : { transport: tunneledTransport((target) => dialThrough(path, target)) }),
    });
  }

  private async reopen(node: TreeNode): Promise<TuxlerSession | null> {
    this.sessions.get(node.id)?.stop();
    this.sessions.delete(node.id);
    try {
      const session = await this.openSession(node);
      this.sessions.set(node.id, session);
      return session;
    } catch (error) {
      node.lastError = `login:${(error as Error).message}`;
      this.fail("login");
      this.emit(node.id, "dead", node.lastError);
      return null;
    }
  }

  private async acquire(node: TreeNode): Promise<boolean> {
    const retries = this.options.retries;
    const changes = this.options.changes;
    const paying = this.payingBucket(node);
    let rounds = 0;

    for (;;) {
      // Each change comes out of the bucket that meters it: home pays for a root,
      // an exit's own bucket pays for its children. A zero here is that bucket
      // being spent, not the runner's whole allowance.
      const remaining = changes?.remainingFor(paying) ?? null;
      if (changes !== undefined && remaining !== null && remaining <= 0) {
        node.status = "dead";
        node.lastError = "budget-exhausted";
        return false;
      }
      await this.pace(node.id);
      this.lastChangeAt.set(node.id, Date.now());
      node.changesSpent += 1;
      changes?.spend(paying);

      const session = this.sessions.get(node.id);
      if (session === undefined) {
        node.status = "dead";
        return false;
      }

      const request: ChangeRequest = {
        country: this.options.country,
        city: "any",
        nearby: false,
      };

      let outcome;
      try {
        outcome = await session.requestChange(request, this.options.changeTimeoutMs);
      } catch (error) {
        // Silence is not a refusal. Re-dial through the same parent and try again
        // before giving up the node.
        this.fail("silent");
        this.emit(node.id, "dead", `silent: ${(error as Error).message}`);
        if (rounds >= retries) {
          node.status = "dead";
          node.lastError = "silent";
          return false;
        }
        rounds += 1;
        if ((await this.reopen(node)) === null) {
          node.status = "dead";
          return false;
        }
        continue;
      }

      if (outcome.kind === "changed" && outcome.port > 0) {
        if (this.options.country !== "any") {
          const verdict = await validateExit({
            ip: outcome.ip,
            countryIso: outcome.location.countryIso,
            lookup: this.lookup,
            requiredCountry: this.options.country,
          });
          if (!verdict.accepted) {
            this.fail(`reject:${verdict.reason}`);
            this.emit(node.id, "refused", `rejected ${outcome.ip}: ${verdict.detail}`);
            if (rounds >= retries) {
              node.status = "dead";
              node.lastError = verdict.reason;
              return false;
            }
            rounds += 1;
            continue;
          }
        }

        // A duplicate is refused only while its holder is still live. A dead
        // holder is replaced by this newer, working exit instead of blocking it:
        // the relay can return an address whose earlier copy has since died, and
        // that newer connection is the one worth keeping.
        const claim = this.ledger.claim(outcome.ip, {
          id: `${this.instanceId}:${node.id}`,
          isLive: () => this.nodeIsLive(node.id),
        });
        if (claim.kind === "duplicate") {
          this.fail("duplicate");
          this.emit(node.id, "duplicate", `${outcome.ip} held by ${claim.heldBy}`);
          if (rounds >= retries) {
            node.status = "dead";
            node.lastError = "duplicate";
            return false;
          }
          rounds += 1;
          continue;
        }
        node.ip = outcome.ip;
        node.port = outcome.port;
        node.country = outcome.location.country;
        node.city = outcome.location.city;
        node.status = "ready";
        node.lastError = null;
        // The exit port lives on the relay host this session was redirected to,
        // not on the entry host we dialled. Dialling server1 for it gets ECONNREFUSED.
        this.exits.set(node.id, { host: session.snapshot().host, port: outcome.port });
        this.emit(
          node.id,
          "ready",
          `${outcome.ip} ${outcome.location.country ?? "?"}/${outcome.location.city ?? "?"}`,
        );
        return true;
      }

      // A `LIMITS` reply is not always an empty bucket: the relay returns it on
      // 0/10 buckets as a throttle and charges nothing. Retry it while the runner
      // still has allowance; stop only once the allowance is truly spent.
      if (
        outcome.kind === "limit" &&
        limitIsThrottle(changes?.remainingFor(paying) ?? null) &&
        rounds < retries
      ) {
        this.fail("limit-throttle");
        this.emit(node.id, "refused", `${outcome.tag} — throttled, retrying`);
        rounds += 1;
        if ((await this.reopen(node)) === null) {
          node.status = "dead";
          return false;
        }
        continue;
      }

      node.lastError = `${outcome.kind}:${outcome.tag}`;
      this.fail(outcome.kind);
      this.emit(node.id, "refused", node.lastError);
      // A refusal is terminal for this node: the bucket either has no supply or
      // no budget, and retrying in place only spends more.
      node.status = "dead";
      return false;
    }
  }

  /**
   * Learn the bucket an exit hands to its children from the first session dialled
   * through it. `LOGIN_FINISHED` lands before the account frames, so a bare read
   * races them; the wait is short next to a login that already took ~1.7 s.
   */
  private async seedBucket(parent: TreeNode, session: TuxlerSession): Promise<void> {
    const changes = this.options.changes;
    // An unmetered account has no per-exit figure worth reading.
    if (changes === undefined || changes.homeRemaining === null) return;
    const deadline = Date.now() + SEED_BUCKET_WAIT_MS;
    for (;;) {
      const remaining = changesRemaining(session.snapshot().account);
      if (remaining !== null) {
        changes.seed(this.bucketKey(parent.id), remaining);
        return;
      }
      // A relay that never reports leaves the bucket unknown, and then only its
      // own `LIMITS` reply gates the spend.
      if (session.snapshot().state !== "connected" || Date.now() >= deadline) return;
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
  }

  private async spawn(parent: TreeNode | null): Promise<TreeNode | null> {
    const id = parent === null ? "root" : `${parent.id}/${this.sequence++}`;
    const node: TreeNode = {
      id,
      depth: parent === null ? 0 : parent.depth + 1,
      parent: parent?.id ?? null,
      children: [],
      status: "pending",
      ip: null,
      port: null,
      country: null,
      city: null,
      changesSpent: 0,
      lastError: null,
    };
    this.nodes.set(id, node);

    if (parent !== null && (this.tunnelFailures.get(parent.id) ?? 0) >= 2) {
      node.status = "dead";
      node.lastError = `parent ${parent.id} refused two child logins`;
      this.fail("bad-parent");
      this.emit(id, "dead", node.lastError);
      return null;
    }

    // Checked before a login: a spent bucket should not open a session or spend a
    // change it can never send. Other roots continue while home still has allowance.
    const paying = this.options.changes?.remainingFor(this.payingBucket(node)) ?? null;
    if (this.options.changes !== undefined && paying !== null && paying <= 0) {
      node.status = "dead";
      node.lastError = "budget-exhausted";
      this.emit(id, "dead", node.lastError);
      return null;
    }

    this.emit(
      id,
      "spawn",
      parent === null ? `direct to ${this.options.relayHost}` : `via ${node.depth} exit(s)`,
    );

    try {
      const session = await this.openSession(node);
      this.sessions.set(id, session);
      // A session dialled through an exit is metered on that exit's address, so it
      // is the first honest reading of the bucket its siblings and children spend.
      if (parent !== null) await this.seedBucket(parent, session);
    } catch (error) {
      node.status = "dead";
      node.lastError = `login:${(error as Error).message}`;
      this.fail("login");
      if (parent !== null) {
        // A failed child login is the only honest test of "can this exit tunnel".
        // Logins are free, so two refusals are cheaper than a synthetic probe that
        // disagrees with the real path.
        this.tunnelFailures.set(parent.id, (this.tunnelFailures.get(parent.id) ?? 0) + 1);
      }
      this.emit(id, "dead", node.lastError);
      return null;
    }

    return (await this.acquire(node)) ? node : null;
  }

  async build(): Promise<TreeReport> {
    const root = await this.spawn(null);
    const levels = new Map<number, TreeNode[]>();
    if (root === null) {
      return this.report(0);
    }
    levels.set(0, [root]);

    for (let depth = 1; depth <= this.options.depth; depth += 1) {
      const parents = levels.get(depth - 1) ?? [];
      if (parents.length === 0) break;

      const requests: TreeNode[] = [];
      for (const parent of parents) {
        for (let index = 0; index < this.options.branch; index += 1) {
          requests.push(parent);
        }
      }

      const built = await mapLimit(requests, this.options.concurrency, (parent) => this.spawn(parent));
      const children = built.filter((node): node is TreeNode => node !== null);
      for (const child of children) {
        this.nodes.get(child.parent!)?.children.push(child.id);
      }
      if (children.length === 0) break;
      levels.set(depth, children);
    }

    const reached = Math.max(
      ...nodesDepth([...this.nodes.values()]),
      -1,
    );
    return this.report(reached);
  }

  private report(depthReached: number): TreeReport {
    const nodes = [...this.nodes.values()];
    const ready = nodes.filter((node) => node.status === "ready");
    const leaves = ready.filter((node) => node.children.length === 0);
    const byDepth = [...new Set(nodes.map((node) => node.depth))]
      .sort((a, b) => a - b)
      .map((depth) => ({
        depth,
        nodes: nodes.filter((node) => node.depth === depth).length,
        ready: ready.filter((node) => node.depth === depth).length,
      }));

    return {
      startedAt: this.startedAt,
      durationMs: Date.now() - this.startedAt,
      depthRequested: this.options.depth,
      depthReached,
      branch: this.options.branch,
      country: this.options.country,
      nodes: nodes.length,
      ready: ready.length,
      leaves: leaves.length,
      leasable: leaves.filter((node) => this.exits.has(node.id)).length,
      uniqueIps: new Set(
        ready.filter((node) => node.ip !== null).map((node) => node.ip),
      ).size,
      changesSpent: nodes.reduce((total, node) => total + node.changesSpent, 0),
      failures: { ...this.failures },
      byDepth,
      exits: leaves
        .filter((node) => node.ip !== null && node.port !== null)
        .map((node) => ({
          id: node.id,
          depth: node.depth,
          ip: node.ip!,
          port: node.port!,
          country: node.country,
          city: node.city,
          leasable: this.exits.has(node.id),
        })),
    };
  }

  snapshot(): TreeReport {
    return this.report(Math.max(...nodesDepth([...this.nodes.values()]), -1));
  }

  /**
   * Remove a ready exit the shared registry shadowed.
   *
   * Leaf only: a parent is a tunnel, so dropping one would strand its children.
   * The leaf's session and tunnel are released, and its IP is handed back to the
   * ledger, so it stops being leasable or held.
   */
  dropNode(nodeId: string): void {
    const node = this.nodes.get(nodeId);
    if (node === undefined || node.children.length > 0) return;
    node.status = "dead";
    node.lastError = "duplicate:shadowed";
    this.sessions.get(nodeId)?.stop();
    this.sessions.delete(nodeId);
    this.exits.delete(nodeId);
    if (node.ip !== null) this.ledger.release(node.ip, `${this.instanceId}:${node.id}`);
  }

  /**
   * Replace one ready leaf with a fresh exit under the same parent.
   *
   * Used by the cockpit's `rotate` command: the old leaf's session and tunnel are
   * released (dropNode), then a new child is bought for the same parent. A parent
   * cannot be replaced — dropping a tunnel strands its children — so it returns null.
   */
  async replace(nodeId: string): Promise<TreeNode | null> {
    const node = this.nodes.get(nodeId);
    if (node === undefined || node.status !== "ready" || node.children.length > 0) return null;

    const parent = node.parent === null ? null : (this.nodes.get(node.parent) ?? null);
    this.dropNode(nodeId);
    if (parent !== null) {
      const index = parent.children.indexOf(nodeId);
      if (index !== -1) parent.children.splice(index, 1);
    }

    const replacement = await this.spawn(parent);
    if (replacement === null) return null;
    // Roots are re-linked by `build`'s level map; only children live in a parent's
    // `children` array, and spend keeps its budget through `spawn`.
    if (parent !== null) parent.children.push(replacement.id);
    return replacement;
  }

  stop() {
    for (const session of this.sessions.values()) {
      try {
        session.stop();
      } catch {
        /* closing a broken session must not stop the rest */
      }
    }
    // Hand the addresses back so a later builder on the same ledger can claim a
    // still-good one instead of seeing a holder that never answers again.
    for (const node of this.nodes.values()) {
      if (node.ip !== null) this.ledger.release(node.ip, `${this.instanceId}:${node.id}`);
    }
    this.sessions.clear();
  }
}

function nodesDepth(nodes: TreeNode[]): number[] {
  return nodes.filter((node) => node.status === "ready").map((node) => node.depth);
}

export async function buildTree(options: TreeOptions): Promise<TreeReport> {
  const builder = new TreeBuilder(options);
  try {
    const report = await builder.build();
    if ((options.holdMinutes ?? 0) > 0) {
      await new Promise((resolve) => setTimeout(resolve, (options.holdMinutes ?? 0) * 60_000));
      return builder.snapshot();
    }
    return report;
  } finally {
    builder.stop();
  }
}
