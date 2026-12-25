/**
 * The lease token: a compact, offline-verifiable credential for the Slot's SOCKS5
 * gateway.
 *
 * A Slot signs a token naming one Lease, itself, and one Exit it holds. The gateway
 * verifies it with the shared secret, so learning the gateway address is not enough
 * to use the Pool. The client's SOCKS5 username is the Lease id, which the gateway
 * cross-checks against the token's `lease` claim; the username itself is not signed
 * because the token already names the Lease. The payload is compact JSON and the
 * signature is HMAC-SHA256 over the base64url payload; both halves are base64url,
 * so the whole token stays inside the 255-byte SOCKS5 password field. WebCrypto
 * keeps one implementation working in browsers and Node 22.
 */

export const LEASE_TOKEN_VERSION = 1;

/** The SOCKS5 password field is one length byte: the token can never exceed this. */
export const MAX_LEASE_TOKEN_BYTES = 255;

/** What a token asserts. The gateway must also confirm the exit is still held. */
export interface LeaseClaims {
  version: number;
  lease: string;
  slot: string;
  exit: string;
  /** Epoch milliseconds after which the token is refused. */
  expiresAt: number;
}

/** The gateway's own facts: which Slot is listening, and which exits it still holds. */
export interface LeaseTokenExpectation {
  slot: string;
  exits: ReadonlySet<string>;
  /**
   * The SOCKS5 username the client presented. It is not inside the token; the
   * gateway cross-checks it against the Lease id the token already carries.
   */
  username: string;
}

/** The wire shape: one letter per field, because every byte counts. */
interface LeasePayload {
  v: number;
  l: string;
  s: string;
  e: string;
  x: number;
}

const encoder = new TextEncoder();
const decoder = new TextDecoder();

/** An `ArrayBuffer` copy: WebCrypto's `BufferSource` will not take a shared buffer. */
function utf8(value: string): ArrayBuffer {
  const bytes = encoder.encode(value);
  const buffer = new ArrayBuffer(bytes.byteLength);
  new Uint8Array(buffer).set(bytes);
  return buffer;
}

function base64Url(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function fromBase64Url(text: string): Uint8Array | null {
  if (!/^[A-Za-z0-9_-]+$/.test(text) || text.length % 4 === 1) return null;
  const padded = text
    .replace(/-/g, "+")
    .replace(/_/g, "/")
    .padEnd(Math.ceil(text.length / 4) * 4, "=");
  try {
    const binary = atob(padded);
    const bytes = new Uint8Array(binary.length);
    for (let index = 0; index < binary.length; index += 1) {
      bytes[index] = binary.charCodeAt(index);
    }
    return bytes;
  } catch {
    return null;
  }
}

async function hmac(secret: string, data: ArrayBuffer): Promise<Uint8Array> {
  const key = await crypto.subtle.importKey(
    "raw",
    utf8(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  return new Uint8Array(await crypto.subtle.sign("HMAC", key, data));
}

/** Length-independent comparison, so a wrong signature never leaks a prefix match. */
function equalBytes(left: Uint8Array, right: Uint8Array): boolean {
  if (left.length !== right.length) return false;
  let difference = 0;
  for (let index = 0; index < left.length; index += 1) {
    difference |= left[index] ^ right[index];
  }
  return difference === 0;
}

function parseClaims(raw: unknown): LeaseClaims | null {
  if (typeof raw !== "object" || raw === null) return null;
  const value = raw as Record<string, unknown>;
  if (typeof value.v !== "number" || !Number.isSafeInteger(value.v)) return null;
  if (typeof value.l !== "string" || value.l === "") return null;
  if (typeof value.s !== "string" || value.s === "") return null;
  if (typeof value.e !== "string" || value.e === "") return null;
  if (typeof value.x !== "number" || !Number.isSafeInteger(value.x)) return null;
  return { version: value.v, lease: value.l, slot: value.s, exit: value.e, expiresAt: value.x };
}

/**
 * Read the claims from a token payload without verifying the signature.
 *
 * The Router uses this to choose a route and the Gateway uses it only to name a
 * Lease in a refusal line. Neither may treat the result as authenticated: the
 * HMAC check stays in `verifyLeaseToken`. The shape rule is the same one the
 * verifier applies, so a payload this reader accepts is never one the verifier
 * would reject for its shape alone.
 */
export function readLeaseTokenClaims(token: string): LeaseClaims | null {
  if (token.length === 0 || token.length > MAX_LEASE_TOKEN_BYTES) return null;
  const separator = token.indexOf(".");
  if (separator <= 0 || separator === token.length - 1) return null;
  const payloadBytes = fromBase64Url(token.slice(0, separator));
  if (payloadBytes === null) return null;
  let raw: unknown;
  try {
    raw = JSON.parse(decoder.decode(payloadBytes));
  } catch {
    return null;
  }
  return parseClaims(raw);
}

export async function signLeaseToken(secret: string, claims: LeaseClaims): Promise<string> {
  const payload: LeasePayload = {
    v: claims.version,
    l: claims.lease,
    s: claims.slot,
    e: claims.exit,
    x: claims.expiresAt,
  };
  const encoded = base64Url(encoder.encode(JSON.stringify(payload)));
  const signature = base64Url(await hmac(secret, utf8(encoded)));
  const token = `${encoded}.${signature}`;
  if (token.length > MAX_LEASE_TOKEN_BYTES) {
    throw new Error(
      `the lease token is ${token.length} bytes; the SOCKS5 password limit is ${MAX_LEASE_TOKEN_BYTES}`,
    );
  }
  return token;
}

/** Returns the claims only when the signature, slot, exit and expiry all hold. */
export async function verifyLeaseToken(
  secret: string,
  token: string,
  expected: LeaseTokenExpectation,
): Promise<LeaseClaims | null> {
  if (token.length === 0 || token.length > MAX_LEASE_TOKEN_BYTES) return null;
  const separator = token.indexOf(".");
  if (separator === -1) return null;

  const encoded = token.slice(0, separator);
  const provided = fromBase64Url(token.slice(separator + 1));
  if (provided === null) return null;
  if (!equalBytes(provided, await hmac(secret, utf8(encoded)))) return null;

  const payloadBytes = fromBase64Url(encoded);
  if (payloadBytes === null) return null;
  let raw: unknown;
  try {
    raw = JSON.parse(decoder.decode(payloadBytes));
  } catch {
    return null;
  }

  const claims = parseClaims(raw);
  if (claims === null) return null;
  if (claims.version !== LEASE_TOKEN_VERSION) return null;
  if (claims.expiresAt <= Date.now()) return null;
  if (claims.slot !== expected.slot) return null;
  if (claims.lease !== expected.username) return null;
  if (!expected.exits.has(claims.exit)) return null;
  return claims;
}
