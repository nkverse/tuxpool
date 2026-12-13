/**
 * One Slot's many Exits behind a single SOCKS5 port.
 *
 * The username is the Lease id the token already names, so a consumer's proxy row
 * is keyed by a non-secret identity; the password is the signed lease token, which
 * names the Exit. Verification is offline with the Slot's shared secret, and the
 * Gateway refuses a username that does not equal the token's Lease claim, a token
 * for another Slot, an expired token, or an Exit this Slot no longer holds. Every
 * refusal is answered on the wire and closed.
 *
 * An authenticated socket is not trusted forever: the Gateway remembers the
 * verified claims for each one and sweeps every few seconds. A Lease that expires
 * or an Exit the Slot no longer holds closes its socket, so revoking a Lease or
 * retiring an Exit stops an already-open connection promptly. The same sweep caps
 * concurrent sockets per Lease, and the cap also refuses new ones. Every refusal
 * class (version, expired, slot, username, exit-not-held, signature) is logged
 * once per Lease id, never once per attempt and never with the token, so a
 * misconfigured Slot is visible without flooding the run log. Cap refusals are
 * the exception: they repeat at most once per Lease per minute, because a
 * browser fan-out over the cap would otherwise flood the log. A malformed token
 * with no readable Lease id is not logged at all: there is no Lease to name, and
 * logging the raw bytes would risk leaking token material.
 */
import type net from "node:net";

import {
  LEASE_TOKEN_VERSION,
  readLeaseTokenClaims,
  verifyLeaseToken,
  type LeaseClaims,
} from "@tuxpool/protocol";
import {
  startSocksServer,
  type SocksAuthenticator,
  type SocksServer,
  type TunnelDialer,
} from "./socks";

/** How often a socket is re-checked; a few seconds, and configurable. */
export const GATEWAY_SWEEP_MS_ENV = "TUXPOOL_GATEWAY_SWEEP_MS";
/** Concurrent authenticated sockets allowed for one Lease id, 1 to 1024. */
export const GATEWAY_LEASE_SOCKET_CAP_ENV = "TUXPOOL_GATEWAY_LEASE_SOCKET_CAP";

const DEFAULT_SWEEP_INTERVAL_MS = 3_000;
const DEFAULT_LEASE_SOCKET_CAP = 512;
const MIN_LEASE_SOCKET_CAP = 1;
const MAX_LEASE_SOCKET_CAP = 1_024;
/** The refusals remembered for the log; a flood of made-up Lease ids cannot grow it. */
const MAX_REFUSALS_LOGGED = 1_024;
/** A cap refusal repeats at most this often per Lease; see the header note. */
const CAP_REFUSAL_LOG_WINDOW_MS = 60_000;

export interface GatewayOptions {
  secret: string;
  slot: string;
  /**
   * exit key (`ip:port`) to the dialer that opens that exit's tunnel. A function
   * is read on every authentication and on every sweep, so an Exit healed or
   * retired after start is observed without restarting the listener.
   */
  dials: ReadonlyMap<string, TunnelDialer> | (() => ReadonlyMap<string, TunnelDialer>);
  host?: string;
  port?: number;
  refusalWindowMs?: number;
  /**
   * Concurrent sockets allowed for one Lease id. A number is fixed for the life
   * of the listener; a function is read on every authentication and sweep, so a
   * lowered cap closes the excess on the next sweep. Defaults to 512.
   */
  maxSocketsPerLease?: number | (() => number);
  /** How often open sockets are re-checked. Defaults to 3 seconds. */
  sweepIntervalMs?: number;
  /** One line per refusal and per sweep close; never carries the token. */
  log?: (line: string) => void;
}

/** The verified claims a socket authenticated with, kept until it closes. */
interface LeaseSession {
  readonly socket: net.Socket;
  readonly claims: LeaseClaims;
}

export async function startGateway(options: GatewayOptions): Promise<SocksServer> {
  if (options.secret.trim() === "") {
    throw new Error("LEASE_SECRET is required; the Gateway refuses to serve without it");
  }
  const capOption = options.maxSocketsPerLease ?? DEFAULT_LEASE_SOCKET_CAP;
  const initialCap = typeof capOption === "function" ? capOption() : capOption;
  if (!Number.isInteger(initialCap) || initialCap < MIN_LEASE_SOCKET_CAP || initialCap > MAX_LEASE_SOCKET_CAP) {
    throw new Error(
      `the lease socket cap must be a whole number from ${MIN_LEASE_SOCKET_CAP} to ${MAX_LEASE_SOCKET_CAP}, got ${String(initialCap)}`,
    );
  }
  const sweepIntervalMs = options.sweepIntervalMs ?? DEFAULT_SWEEP_INTERVAL_MS;
  if (!Number.isFinite(sweepIntervalMs) || sweepIntervalMs <= 0) {
    throw new Error(`the sweep interval must be a positive number, got ${String(sweepIntervalMs)}`);
  }

  const trace = options.log ?? (() => {});
  /** A witness, never a participant: a broken logger cannot stop a listener. */
  const note = (text: string): void => {
    try {
      trace(text.replace(/\s+/g, " ").trim().slice(0, 400));
    } catch {
      // swallowed on purpose
    }
  };

  const cap = (): number => {
    const raw = typeof capOption === "function" ? capOption() : capOption;
    if (!Number.isFinite(raw)) return DEFAULT_LEASE_SOCKET_CAP;
    return Math.min(MAX_LEASE_SOCKET_CAP, Math.max(MIN_LEASE_SOCKET_CAP, Math.trunc(raw)));
  };
  const heldDials = (): ReadonlyMap<string, TunnelDialer> =>
    typeof options.dials === "function" ? options.dials() : options.dials;

  /** One set per Lease id, in authentication order; the sweep keeps the oldest. */
  const sessions = new Map<string, Set<LeaseSession>>();
  /** (`lease`, reason) pairs already logged; bounded, evicting the oldest. */
  const refusalLogged = new Set<string>();
  /** Lease id to when its cap refusal was last logged; bounded like the above. */
  const capRefusalLoggedAt = new Map<string, number>();

  const sessionsFor = (lease: string): Set<LeaseSession> => {
    const existing = sessions.get(lease);
    if (existing !== undefined) return existing;
    const created = new Set<LeaseSession>();
    sessions.set(lease, created);
    return created;
  };

  const forget = (lease: string, session: LeaseSession): void => {
    const set = sessions.get(lease);
    if (set === undefined) return;
    set.delete(session);
    if (set.size === 0) sessions.delete(lease);
  };

  /**
   * Why a token was refused, stepwise in the verifier's own order after the
   * shape check `readLeaseTokenClaims` already applied: version, then expiry,
   * then — only once the HMAC is known good — slot, username and held exit.
   * Re-running the verifier with the payload's own claims isolates the HMAC:
   * if that relaxed pass fails, the signature itself is wrong, and no other
   * field of an unverified payload may be trusted enough to log. If it passes,
   * the first field that disagrees with this Gateway's expectations is the
   * class. A malformed token never reaches here (no readable Lease id), and
   * `null` means every expectation now holds, e.g. the held set moved between
   * the failed verification and this classification.
   */
  const classifyRefusal = async (
    token: string,
    username: string,
    unverified: LeaseClaims,
    heldExits: ReadonlySet<string>,
  ): Promise<string | null> => {
    if (unverified.version !== LEASE_TOKEN_VERSION) return "version";
    if (unverified.expiresAt <= Date.now()) return "expired";
    const verified = await verifyLeaseToken(options.secret, token, {
      slot: unverified.slot,
      exits: new Set([unverified.exit]),
      username: unverified.lease,
    });
    if (verified === null) return "signature";
    if (unverified.slot !== options.slot) return "slot";
    if (unverified.lease !== username) return "username";
    if (!heldExits.has(unverified.exit)) return "exit-not-held";
    return null;
  };

  const auth: SocksAuthenticator = async (username, password, { socket }) => {
    const dials = heldDials();
    const claims = await verifyLeaseToken(options.secret, password, {
      slot: options.slot,
      exits: new Set(dials.keys()),
      username,
    });
    if (claims === null) {
      // A malformed token has no readable Lease id and is deliberately not
      // logged: naming it would mean logging raw token bytes.
      const unverified = readLeaseTokenClaims(password);
      if (unverified !== null) {
        const reason = await classifyRefusal(
          password,
          username,
          unverified,
          new Set(dials.keys()),
        );
        if (reason !== null) {
          const key = `${unverified.lease}\u0000${reason}`;
          if (!refusalLogged.has(key)) {
            if (refusalLogged.size >= MAX_REFUSALS_LOGGED) {
              const oldest = refusalLogged.values().next().value;
              if (oldest !== undefined) refusalLogged.delete(oldest);
            }
            refusalLogged.add(key);
            note(`refused lease=${unverified.lease} reason=${reason}`);
          }
        }
      }
      return null;
    }
    if (socket.destroyed) return null;

    const limit = cap();
    const active = sessions.get(claims.lease)?.size ?? 0;
    if (active >= limit) {
      const now = Date.now();
      const lastLogged = capRefusalLoggedAt.get(claims.lease);
      if (lastLogged === undefined || now - lastLogged >= CAP_REFUSAL_LOG_WINDOW_MS) {
        if (lastLogged === undefined && capRefusalLoggedAt.size >= MAX_REFUSALS_LOGGED) {
          const oldest = capRefusalLoggedAt.keys().next().value;
          if (oldest !== undefined) capRefusalLoggedAt.delete(oldest);
        }
        // Delete first so a refreshed entry counts as newest for eviction.
        capRefusalLoggedAt.delete(claims.lease);
        capRefusalLoggedAt.set(claims.lease, now);
        note(`refused lease=${claims.lease} reason=cap active=${active} cap=${limit}`);
      }
      return null;
    }

    const session: LeaseSession = { socket, claims };
    sessionsFor(claims.lease).add(session);
    if (socket.destroyed) {
      forget(claims.lease, session);
      return null;
    }
    socket.once("close", () => forget(claims.lease, session));
    return dials.get(claims.exit) ?? null;
  };

  const server = await startSocksServer({
    host: options.host,
    port: options.port,
    refusalWindowMs: options.refusalWindowMs,
    // An authenticated client carries its own dialer; the single-exit one must
    // never serve it.
    dial: async () => {
      throw new Error("an authenticated client must never reach the single-exit dialer");
    },
    auth,
  });

  const sweep = (): void => {
    const held = new Set(heldDials().keys());
    const now = Date.now();
    const limit = cap();
    for (const [lease, set] of sessions) {
      let index = 0;
      for (const session of [...set]) {
        if (session.socket.destroyed) {
          forget(lease, session);
          continue;
        }
        index += 1;
        const reason =
          session.claims.expiresAt <= now
            ? "expired"
            : !held.has(session.claims.exit)
              ? "exit"
              : index > limit
                ? "cap"
                : null;
        if (reason === null) continue;
        note(`closed lease=${lease} reason=${reason}`);
        session.socket.destroy();
      }
    }
  };

  const timer = setInterval(sweep, sweepIntervalMs);
  timer.unref();

  return {
    ...server,
    close: async () => {
      clearInterval(timer);
      await server.close();
    },
  };
}
