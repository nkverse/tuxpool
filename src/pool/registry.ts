/**
 * The pool's shared exit registry, and the rule that removes duplicates.
 *
 * Exits are held by independent runners, so nothing in one process can see
 * another's addresses. The relay happily hands the same address to two runners,
 * and either copy may be the only working one. The registry is therefore the one
 * place that knows every exit across every runner, and it settles a shared
 * address by *liveness and age*, never by arrival: a live exit outranks a dead
 * one, and among live copies the earlier one is the stable keeper. The losers are
 * evicted, not merely hidden, so a runner can drop the exit it lost.
 *
 * This interface is the seam: `MemoryRegistry` is for tests, a GitHub-state
 * adapter is the zero-infrastructure shared store used now, and a Durable Object
 * can implement the same three calls when the UI needs a live socket. Nothing
 * above it knows which one is behind the interface.
 */

import { exitIdentity, type ExitRecord } from "@tuxpool/protocol";

export type { ExitRecord };

export interface RegisterResult {
  /** `kept` when the caller's own record won; `shadowed` when it lost. */
  status: "kept" | "shadowed";
  /** Records removed as duplicates of the survivor. */
  evicted: ExitRecord[];
}

/**
 * Liveness evidence attached to an unregister call. A definitive probe failure
 * that retires an Exit is recorded here so the Pool ends its Leases as `dead`
 * instead of `unregistered`.
 */
export interface UnregisterProbeState {
  probeFailure?: string | null;
  probeOk?: boolean;
  lastProbeAt?: number | null;
  probeExpiresAt?: number | null;
}

export interface PoolRegistry {
  /** Add or refresh one exit and settle any duplicate of its IP. */
  register(record: ExitRecord, now?: number): Promise<RegisterResult>;
  /** Refresh `lastSeen` for every record a slot still holds. */
  heartbeat(slot: string, now?: number): Promise<void>;
  /** Drop records not seen within `ttlMs` — a runner that died without saying so. */
  prune(ttlMs: number, now?: number): Promise<ExitRecord[]>;
  /**
   * Remove one held exit. Only the slot holding it may remove it, so a runner
   * that lost a duplicate cannot delete the winner. Returns whether it removed.
   */
  unregister(
    ip: string,
    port: number,
    slot: string,
    now?: number,
    identity?: string,
    probe?: UnregisterProbeState,
  ): Promise<boolean>;
  list(): Promise<ExitRecord[]>;
}

function recordKey(record: ExitRecord): string {
  return exitIdentity(record);
}

/**
 * Which copy of an address survives. Live first; then the earlier exit, because a
 * longer-lived one is the stable keeper; port and slot break a remaining tie so
 * every runner reaches the same answer.
 */
function outranks(a: ExitRecord, b: ExitRecord): boolean {
  if (a.live !== b.live) return a.live;
  if (a.firstSeen !== b.firstSeen) return a.firstSeen < b.firstSeen;
  if (a.port !== b.port) return a.port < b.port;
  return a.slot < b.slot;
}

export interface ReconcileResult {
  keep: ExitRecord[];
  evicted: ExitRecord[];
}

/**
 * Group by source and IP and keep exactly one live-or-oldest record per
 * address. The source namespaces the group so a P2P Exit never evicts a Tuxler
 * Exit on the same IP.
 */
export function reconcile(records: readonly ExitRecord[]): ReconcileResult {
  const byAddress = new Map<string, ExitRecord[]>();
  for (const record of records) {
    const source = record.source ?? "tuxler";
    const key = `${source}:${record.ip}`;
    const group = byAddress.get(key);
    if (group === undefined) byAddress.set(key, [record]);
    else group.push(record);
  }

  const keep: ExitRecord[] = [];
  const evicted: ExitRecord[] = [];
  for (const group of byAddress.values()) {
    if (group.length === 1) {
      keep.push(group[0]);
      continue;
    }
    const survivor = group.reduce((best, candidate) => (outranks(candidate, best) ? candidate : best));
    keep.push(survivor);
    for (const record of group) {
      if (record !== survivor) evicted.push(record);
    }
  }
  return { keep, evicted };
}

/** The in-process registry: identical rules, no network. */
export class MemoryRegistry implements PoolRegistry {
  private readonly records = new Map<string, ExitRecord>();

  async register(record: ExitRecord, now = Date.now()): Promise<RegisterResult> {
    const key = recordKey(record);
    const existing = this.records.get(key);
    const stored: ExitRecord = {
      ...record,
      // A refresh must not make an old exit look new: the earlier `firstSeen`
      // is what lets it outrank a fresher copy of the same address.
      firstSeen: existing?.firstSeen ?? record.firstSeen,
      lastSeen: now,
    };
    this.records.set(key, stored);

    const { keep, evicted } = reconcile([...this.records.values()]);
    for (const record of evicted) this.records.delete(recordKey(record));

    const won = keep.some((record) => recordKey(record) === recordKey(stored));
    return { status: won ? "kept" : "shadowed", evicted };
  }

  async heartbeat(slot: string, now = Date.now()): Promise<void> {
    for (const record of this.records.values()) {
      if (record.slot === slot) record.lastSeen = now;
    }
  }

  async prune(ttlMs: number, now = Date.now()): Promise<ExitRecord[]> {
    const dropped: ExitRecord[] = [];
    for (const [key, record] of this.records) {
      if (now - record.lastSeen > ttlMs) {
        this.records.delete(key);
        dropped.push(record);
      }
    }
    return dropped;
  }

  async unregister(
    ip: string,
    port: number,
    slot: string,
    _now?: number,
    identity?: string,
    probe?: UnregisterProbeState,
  ): Promise<boolean> {
    const key = identity ?? `${ip}:${port}`;
    const record = this.records.get(key);
    if (record === undefined || record.slot !== slot) return false;
    if (probe !== undefined) {
      if (probe.probeFailure !== undefined) record.probeFailure = probe.probeFailure;
      if (probe.probeOk !== undefined) record.probeOk = probe.probeOk;
      if (probe.lastProbeAt !== undefined) record.lastProbeAt = probe.lastProbeAt;
      if (probe.probeExpiresAt !== undefined) record.probeExpiresAt = probe.probeExpiresAt;
    }
    this.records.delete(key);
    return true;
  }

  async list(): Promise<ExitRecord[]> {
    return [...this.records.values()].map((record) => ({ ...record }));
  }
}
