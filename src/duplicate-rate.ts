/**
 * Does a fresh Root return an IP this home Bucket already gave us?
 *
 * The live probe spends real Changes, one per buy, and records what came back.
 * This module turns that sequence into one summary, so the only part of the
 * experiment that depends on the relay is the buys themselves. Nothing here
 * guesses: a buy that delivered no address is a refusal, never a distinct exit.
 *
 * Duplicate identity is IP-based, matching the in-runner ledger and the shared
 * registry. A new port on an already-seen address is still a repeat; the probe
 * keeps it in its own column so a reader can tell port reuse from IP reuse.
 */

/** The third of the bucket's allowance a buy was spent from. */
export type DepletionBand = "first" | "middle" | "last";

/** What one buy returned, relative to every buy before it. */
export type BuyVerdict = "distinct" | "repeat-same-port" | "repeat-new-port" | "refusal";

/** One buy of one fresh Root from the home Bucket. */
export interface BuyObservation {
  /** 1-based buy number within the run. */
  index: number;
  /** The relay's own outcome kind, e.g. `changed`, `limit`, `no-change`. */
  kind: string;
  /** The address the reply named, when it named one. */
  ip: string | null;
  port: number | null;
  /** The home Bucket's used count read before this buy spent its Change. */
  changesUsed: number | null;
  /** The home Bucket's allowance at the same read. */
  changesLimit: number | null;
  /**
   * The home Bucket's used count read after this buy, when the read succeeded.
   * The counter is the ground truth: the relay answered some buys with a
   * `changed` reply that moved nothing and metered nothing.
   */
  changesUsedAfter?: number | null;
}

export interface ClassifiedBuy extends BuyObservation {
  verdict: BuyVerdict;
  /** `null` when the bucket read carried no usable used/limit pair. */
  band: DepletionBand | null;
}

interface BandTally {
  band: DepletionBand;
  buys: number;
  distinct: number;
  repeats: number;
  refusals: number;
  /** Same IP and the same port as the first time that IP appeared. */
  sameIpSamePort: number;
  /** Same IP on a different port: still a duplicate, but not port reuse. */
  sameIpNewPort: number;
  /** Repeats ÷ delivered addresses in this band; `null` when nothing was delivered. */
  duplicateRate: number | null;
}

export interface DuplicateRateSummary {
  buys: ClassifiedBuy[];
  /** Count per relay outcome kind, in first-seen order. */
  outcomes: Record<string, number>;
  distinct: number;
  repeats: number;
  refusals: number;
  sameIpSamePort: number;
  sameIpNewPort: number;
  /** Repeats ÷ delivered addresses; `null` when the run delivered nothing. */
  duplicateRate: number | null;
  bands: BandTally[];
  /** Buys whose bucket read carried no usable depletion, kept out of the bands. */
  unbanded: { buys: number; distinct: number; repeats: number; refusals: number };
  /**
   * Changes the home Bucket actually metered. Read from the before/after counter
   * delta when every buy has both readings; otherwise counted from `changed`
   * replies, and `changesMetered` says which.
   */
  changesSpent: number;
  changesMetered: "bucket" | "replies";
  changesLimit: number | null;
}

const BANDS: readonly DepletionBand[] = ["first", "middle", "last"];

/** A duplicate verdict in either column: same IP on the same or a new port. */
export function isRepeat(verdict: BuyVerdict): boolean {
  return verdict === "repeat-same-port" || verdict === "repeat-new-port";
}

/**
 * The Allowance a Bucket reading leaves, or `null` when the read carried no
 * usable used/limit pair. An unmetered Bucket reports no limit, and saying "0
 * left" there would stop a probe that has plenty to spend — so `null` means "no
 * figure", never "nothing left".
 */
export function remainingAllowance(
  changesUsed: number | null,
  changesLimit: number | null,
): number | null {
  if (changesUsed === null || changesLimit === null) return null;
  return Math.max(0, changesLimit - changesUsed);
}

/**
 * Why the live probe must stop before the next buy, from the Bucket reading
 * alone. Only a **known** remaining figure of zero is a cap; an unmetered Bucket
 * has no figure to stop on, so `--buys` is its only bound.
 */
export function probeStopReason(
  changesUsed: number | null,
  changesLimit: number | null,
): "limit" | null {
  const remaining = remainingAllowance(changesUsed, changesLimit);
  return remaining !== null && remaining <= 0 ? "limit" : null;
}

/**
 * Which third of the Bucket's allowance a buy was spent from.
 *
 * The band belongs to the bucket, not to the buy number: a ten-change allowance
 * spends its first third on used 0–3, its middle on 4–6 and its last on 7–10.
 * A bucket with no readable used/limit pair has no band, so an unread bucket is
 * never folded into "first" as if it were fresh.
 */
export function depletionBand(
  changesUsed: number | null,
  changesLimit: number | null,
): DepletionBand | null {
  if (changesUsed === null || changesLimit === null || changesLimit <= 0) return null;
  const ratio = Math.max(0, changesUsed) / changesLimit;
  if (ratio < 1 / 3) return "first";
  if (ratio < 2 / 3) return "middle";
  return "last";
}

function ratio(numerator: number, denominator: number): number | null {
  return denominator === 0 ? null : numerator / denominator;
}

function emptyBand(band: DepletionBand): BandTally {
  return {
    band,
    buys: 0,
    distinct: 0,
    repeats: 0,
    refusals: 0,
    sameIpSamePort: 0,
    sameIpNewPort: 0,
    duplicateRate: null,
  };
}

function classifyOne(buy: BuyObservation, seen: Map<string, number | null>): BuyVerdict {
  const delivered = buy.kind === "changed" && buy.ip !== null;
  if (!delivered) {
    // A reply with no address still names the address it left us on when it has
    // one, so a later delivery of that same IP is a repeat rather than "new".
    if (buy.ip !== null && !seen.has(buy.ip)) seen.set(buy.ip, buy.port);
    return "refusal";
  }

  const ip = buy.ip as string;
  const firstPort = seen.get(ip);
  if (firstPort === undefined && !seen.has(ip)) {
    seen.set(ip, buy.port);
    return "distinct";
  }
  return firstPort !== null && buy.port !== null && firstPort === buy.port
    ? "repeat-same-port"
    : "repeat-new-port";
}

/**
 * Fold the buys of one run into the summary the probe prints.
 *
 * A duplicate is decided by IP across every buy, in order of arrival, so the
 * figures describe what a refiller would have seen at the moment of each buy.
 */
export function classifyBuys(buys: readonly BuyObservation[]): DuplicateRateSummary {
  const seen = new Map<string, number | null>();
  const outcomes: Record<string, number> = {};
  const bands = BANDS.map(emptyBand);
  const unbanded = { buys: 0, distinct: 0, repeats: 0, refusals: 0 };

  const classified: ClassifiedBuy[] = buys.map((buy) => {
    const verdict = classifyOne(buy, seen);
    const band = depletionBand(buy.changesUsed, buy.changesLimit);
    const repeated = isRepeat(verdict);
    const tally = band === null ? null : bands[BANDS.indexOf(band)];

    outcomes[buy.kind] = (outcomes[buy.kind] ?? 0) + 1;
    if (tally !== null) {
      tally.buys += 1;
      if (verdict === "distinct") tally.distinct += 1;
      if (verdict === "refusal") tally.refusals += 1;
      if (repeated) tally.repeats += 1;
      if (verdict === "repeat-same-port") tally.sameIpSamePort += 1;
      if (verdict === "repeat-new-port") tally.sameIpNewPort += 1;
    } else {
      unbanded.buys += 1;
      if (verdict === "distinct") unbanded.distinct += 1;
      if (verdict === "refusal") unbanded.refusals += 1;
      if (repeated) unbanded.repeats += 1;
    }

    return {
      ...buy,
      verdict,
      band,
    };
  });

  for (const tally of bands) {
    tally.duplicateRate = ratio(tally.repeats, tally.distinct + tally.repeats);
  }

  const distinct = classified.filter((buy) => buy.verdict === "distinct").length;
  const repeats = classified.filter((buy) => isRepeat(buy.verdict)).length;
  const refusals = classified.filter((buy) => buy.verdict === "refusal").length;
  const limit = classified.find((buy) => buy.changesLimit !== null)?.changesLimit ?? null;

  // A `changed` reply is not proof of a Change: the live run returned the same
  // exit with the counter unchanged. Meter by the bucket's own before/after delta
  // when the reads allow it, and fall back to counting replies when they do not.
  const deltas = classified.map((buy) =>
    buy.changesUsed === null || buy.changesUsedAfter === null || buy.changesUsedAfter === undefined
      ? null
      : Math.max(0, buy.changesUsedAfter - buy.changesUsed),
  );
  const metered = deltas.length > 0 && deltas.every((delta) => delta !== null);
  const changedReplies = classified.filter((buy) => buy.kind === "changed").length;

  return {
    buys: classified,
    outcomes,
    distinct,
    repeats,
    refusals,
    sameIpSamePort: classified.filter((buy) => buy.verdict === "repeat-same-port").length,
    sameIpNewPort: classified.filter((buy) => buy.verdict === "repeat-new-port").length,
    duplicateRate: ratio(repeats, distinct + repeats),
    bands,
    unbanded,
    changesSpent: metered
      ? deltas.reduce<number>((total, delta) => total + (delta ?? 0), 0)
      : changedReplies,
    changesMetered: metered ? "bucket" : "replies",
    changesLimit: limit,
  };
}
