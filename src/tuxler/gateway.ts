/**
 * One Slot's many Exits behind a single SOCKS5 port.
 *
 * The username is a constant, `lease`, so a consumer's proxy row is easy to build;
 * the password is the signed lease token, which names the Exit. Verification is
 * offline with the Slot's shared secret, so a token for another Slot, an expired
 * token, or an Exit this Slot no longer holds is answered on the wire and closed.
 */
import { verifyLeaseToken } from "@tuxpool/protocol";
import {
  startSocksServer,
  type SocksAuthenticator,
  type SocksServer,
  type TunnelDialer,
} from "./socks";

/** The one SOCKS5 username a gateway accepts. */
export const GATEWAY_USERNAME = "lease";

export interface GatewayOptions {
  secret: string;
  slot: string;
  /** exit key (`ip:port`) to the dialer that opens that exit's tunnel. */
  dials: ReadonlyMap<string, TunnelDialer>;
  host?: string;
  port?: number;
  refusalWindowMs?: number;
}

export function startGateway(options: GatewayOptions): Promise<SocksServer> {
  const exits = new Set(options.dials.keys());
  const auth: SocksAuthenticator = async (username, password) => {
    if (username !== GATEWAY_USERNAME) return null;
    const claims = await verifyLeaseToken(options.secret, password, {
      slot: options.slot,
      exits,
    });
    return claims === null ? null : (options.dials.get(claims.exit) ?? null);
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
