/**
 * One Slot's many Exits behind a single SOCKS5 port.
 *
 * The username is the Lease id the token already names, so a consumer's proxy row
 * is keyed by a non-secret identity; the password is the signed lease token, which
 * names the Exit. Verification is offline with the Slot's shared secret, and the
 * Gateway refuses a username that does not equal the token's Lease claim, a token
 * for another Slot, an expired token, or an Exit this Slot no longer holds. Every
 * refusal is answered on the wire and closed.
 */
import { verifyLeaseToken } from "@tuxpool/protocol";
import {
  startSocksServer,
  type SocksAuthenticator,
  type SocksServer,
  type TunnelDialer,
} from "./socks";

export interface GatewayOptions {
  secret: string;
  slot: string;
  /**
   * exit key (`ip:port`) to the dialer that opens that exit's tunnel. A function
   * is read on every authentication, so an Exit healed after start is usable
   * without restarting the listener.
   */
  dials: ReadonlyMap<string, TunnelDialer> | (() => ReadonlyMap<string, TunnelDialer>);
  host?: string;
  port?: number;
  refusalWindowMs?: number;
}

export function startGateway(options: GatewayOptions): Promise<SocksServer> {
  const auth: SocksAuthenticator = async (username, password) => {
    const dials =
      typeof options.dials === "function" ? options.dials() : options.dials;
    const claims = await verifyLeaseToken(options.secret, password, {
      slot: options.slot,
      exits: new Set(dials.keys()),
      username,
    });
    return claims === null ? null : (dials.get(claims.exit) ?? null);
  };
  return startSocksServer({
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
}
