/**
 * Who holds an exit IP, and whether that exit is still working.
 *
 * The pool keeps unique IPs, but uniqueness alone is not safety. The relay can hand
 * the same address to two roots in one runner, or to two runners at once. Purely
 * rejecting the second one is wrong in the case that matters: the first exit may
 * have died, and the newer exit — still connecting, possibly the only working
 * copy — is the one worth keeping. So the ledger answers "is this IP held by an
 * owner that is still live?" and not "have we seen this string before?".
 *
 * - live holder  -> the new exit is a duplicate, drop it and keep the held one.
 * - dead holder  -> the new exit takes over; the dead entry is replaced.
 *
 * Liveness is a callback, so a builder's own session/status is the authority and
 * the ledger never keeps a second copy of the tree's state.
 */

export interface IpOwner {
  /** Unique across every builder that shares this ledger. */
  id: string;
  /** True while this owner's exit is held and its session still answers. */
  isLive: () => boolean;
}

export type ClaimResult =
  | { kind: "claimed" }
  | { kind: "duplicate"; heldBy: string };

export interface IpLedgerReport {
  /** Addresses currently held by a live-or-claimed owner. */
  held: number;
  /** Claims refused because a live owner already held the address. */
  duplicates: number;
  /** Claims that replaced a holder whose exit was no longer live. */
  takeovers: number;
}

export class IpLedger {
  private readonly holders = new Map<string, IpOwner>();
  private duplicates = 0;
  private takeovers = 0;

  /**
   * Claim `ip` for `owner`. Refused only when another owner holds it and is still
   * live; a dead holder is replaced, because the newer exit is the working one.
   */
  claim(ip: string, owner: IpOwner): ClaimResult {
    const existing = this.holders.get(ip);
    if (existing !== undefined && existing.isLive()) {
      this.duplicates += 1;
      return { kind: "duplicate", heldBy: existing.id };
    }
    if (existing !== undefined) this.takeovers += 1;
    this.holders.set(ip, owner);
    return { kind: "claimed" };
  }

  /** Drop `ip` only if `ownerId` still holds it; a takeover is never undone. */
  release(ip: string, ownerId: string): void {
    const existing = this.holders.get(ip);
    if (existing !== undefined && existing.id === ownerId) this.holders.delete(ip);
  }

  heldBy(ip: string): string | null {
    return this.holders.get(ip)?.id ?? null;
  }

  report(): IpLedgerReport {
    return { held: this.holders.size, duplicates: this.duplicates, takeovers: this.takeovers };
  }
}
