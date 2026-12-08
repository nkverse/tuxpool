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
 * concurrent sockets per Lease, and the cap also refuses new ones. A failed token
 * signature is logged once per Lease id, never once per attempt and never with the
 * token, so a misconfigured Slot is visible without flooding the run log.
 */
import type net from "node:net";

import {
  LEASE_TOKEN_VERSION,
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
const DEFAULT_LEASE_SOCKET_CAP = 128;
const MIN_LEASE_SOCKET_CAP = 1;
const MAX_LEASE_SOCKET_CAP = 1_024;
/** The refusals remembered for the log; a flood of made-up Lease ids cannot grow it. */
const MAX_SIGNATURE_REFUSALS_LOGGED = 1_024;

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
   * lowered cap closes the excess on the next sweep. Defaults to 128.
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

/** A token payload read without verifying it, only to name the Lease in a log. */
interface UnverifiedClaim {
  version: number;
  lease: string;
  slot: string;
  exit: string;
  expiresAt: number;
}

/**
 * Read the token payload the Router already reads: base64url JSON, no signature
 * check. It exists only so a failed authentication can name the Lease it came
 * from, and its fields are re-verified before anything is logged.
 */
function readUnverifiedClaim(token: string): UnverifiedClaim | null {
  const separator = token.indexOf(".");
  if (separator <= 0) return null;
  const encoded = token.slice(0, separator);
  if (!/^[A-Za-z0-9_-]+$/.test(encoded) || encoded.length % 4 === 1) return null;
  let raw: unknown;
  try {
    raw = JSON.parse(Buffer.from(encoded, "base64url").toString("utf8"));
  } catch {
    return null;
  }
  if (typeof raw !== "object" || raw === null) return null;
  const value = raw as Record<string, unknown>;
  if (typeof value.v !== "number" || !Number.isSafeInteger(value.v)) return null;
  if (typeof value.l !== "string" || value.l === "") return null;
  if (typeof value.s !== "string" || value.s === "") return null;
  if (typeof value.e !== "string" || value.e === "") return null;
  if (typeof value.x !== "number" || !Number.isSafeInteger(value.x)) return null;
  return {
    version: value.v,
    lease: value.l,
    slot: value.s,
    exit: value.e,
    expiresAt: value.x,
  };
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
  const signatureRefused = new Set<string>();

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
   * A null verification has several causes. Re-running it with the payload's own
   * claims isolates the HMAC: if that passes, the refusal was Slot, Exit, username
   * or expiry, not a bad signature. Only a genuine signature failure is logged,
   * once per Lease id, and never with the token.
   */
  const isSignatureFailure = async (
    token: string,
    unverified: UnverifiedClaim,
  ): Promise<boolean> => {
    if (unverified.version !== LEASE_TOKEN_VERSION) return false;
    if (unverified.expiresAt <= Date.now()) return false;
    const verified = await verifyLeaseToken(options.secret, token, {
      slot: unverified.slot,
      exits: new Set([unverified.exit]),
      username: unverified.lease,
    });
    return verified === null;
  };

  const auth: SocksAuthenticator = async (username, password, { socket }) => {
    const dials = heldDials();
    const claims = await verifyLeaseToken(options.secret, password, {
      slot: options.slot,
      exits: new Set(dials.keys()),
      username,
    });
    if (claims === null) {
      const unverified = readUnverifiedClaim(password);
      if (
        unverified !== null &&
        !signatureRefused.has(unverified.lease) &&
        (await isSignatureFailure(password, unverified))
      ) {
        if (signatureRefused.size >= MAX_SIGNATURE_REFUSALS_LOGGED) {
          const oldest = signatureRefused.values().next().value;
          if (oldest !== undefined) signatureRefused.delete(oldest);
        }
        signatureRefused.add(unverified.lease);
        note(`refused lease=${unverified.lease} reason=signature`);
      }
      return null;
    }
    if (socket.destroyed) return null;

    const limit = cap();
    const active = sessions.get(claims.lease)?.size ?? 0;
    if (active >= limit) {
      note(`refused lease=${claims.lease} reason=cap active=${active} cap=${limit}`);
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
