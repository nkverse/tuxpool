/**
 * Edge authentication: the shared bearer token, and the short-lived ticket a
 * WebSocket may carry in its URL.
 *
 * A WebSocket handshake from a browser cannot set an `Authorization` header, so
 * the worker trades a bearer token for a signed ticket that travels as a query
 * parameter. The ticket names the role and slot the Durable Object should trust,
 * is signed with HMAC-SHA-256, and expires quickly so a leaked URL is not a
 * standing credential.
 */

export interface TicketClaims {
  role: "runner" | "ui";
  slot: string | null;
  runId: string | null;
  bucket: string | null;
  country: string | null;
  expiresAt: number;
}

const DEFAULT_TTL_MS = 120_000;
const BEARER_PREFIX = "bearer ";

/**
 * Compare `Bearer <token>` without leaking where the first difference is.
 * Shape errors (no header, wrong scheme, empty token) return early; the content
 * comparison always touches every byte of both values. A length mismatch is
 * folded into the difference, so it is never a shortcut either.
 */
export function bearerMatches(header: string | null, token: string): boolean {
  if (header === null || token === "") return false;
  if (header.length <= BEARER_PREFIX.length) return false;
  if (header.slice(0, BEARER_PREFIX.length).toLowerCase() !== BEARER_PREFIX) return false;

  const provided = new TextEncoder().encode(header.slice(BEARER_PREFIX.length));
  const expected = new TextEncoder().encode(token);
  return bytesEqual(provided, expected);
}

/** Issue a ticket for `claims`, defaulting to a two-minute lifetime. */
export async function issueTicket(
  secret: string,
  claims: Omit<TicketClaims, "expiresAt">,
  ttlMs: number = DEFAULT_TTL_MS,
): Promise<{ ticket: string; expiresAt: number }> {
  const expiresAt = Date.now() + ttlMs;
  const payload = base64urlEncode(
    new TextEncoder().encode(JSON.stringify({ ...claims, expiresAt })),
  );
  const signature = await sign(secret, payload);
  return { ticket: `${payload}.${base64urlEncode(signature)}`, expiresAt };
}

/**
 * Return the claims of a valid ticket, or `null` for a bad signature, a
 * malformed payload, or an expired ticket. Nothing here throws on bad input.
 */
export async function verifyTicket(secret: string, ticket: string): Promise<TicketClaims | null> {
  const dot = ticket.indexOf(".");
  if (dot <= 0 || dot === ticket.length - 1) return null;
  if (ticket.indexOf(".", dot + 1) !== -1) return null;

  const payloadB64 = ticket.slice(0, dot);
  const signatureB64 = ticket.slice(dot + 1);
  const providedSignature = base64urlDecode(signatureB64);
  if (providedSignature === null) return null;

  let expectedSignature: Uint8Array;
  try {
    expectedSignature = await sign(secret, payloadB64);
  } catch {
    return null;
  }
  if (!bytesEqual(providedSignature, expectedSignature)) return null;

  const payloadBytes = base64urlDecode(payloadB64);
  if (payloadBytes === null) return null;

  let parsed: unknown;
  try {
    parsed = JSON.parse(new TextDecoder().decode(payloadBytes));
  } catch {
    return null;
  }

  const claims = parseClaims(parsed);
  if (claims === null) return null;
  if (claims.expiresAt <= Date.now()) return null;
  return claims;
}

async function sign(secret: string, payload: string): Promise<Uint8Array> {
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const signature = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(payload));
  return new Uint8Array(signature);
}

function parseClaims(value: unknown): TicketClaims | null {
  if (value === null || typeof value !== "object") return null;
  const raw = value as Record<string, unknown>;

  if (raw.role !== "runner" && raw.role !== "ui") return null;
  if (typeof raw.expiresAt !== "number" || !Number.isFinite(raw.expiresAt)) return null;

  const slot = nullableString(raw.slot);
  const runId = nullableString(raw.runId);
  const bucket = nullableString(raw.bucket);
  const country = nullableString(raw.country);
  if (slot === undefined || runId === undefined || bucket === undefined || country === undefined) {
    return null;
  }

  return {
    role: raw.role,
    slot,
    runId,
    bucket,
    country,
    expiresAt: raw.expiresAt,
  };
}

/** `null` and strings are valid; anything else marks the payload malformed. */
function nullableString(value: unknown): string | null | undefined {
  if (value === null) return null;
  return typeof value === "string" ? value : undefined;
}

function bytesEqual(a: Uint8Array, b: Uint8Array): boolean {
  let difference = a.length ^ b.length;
  const length = Math.max(a.length, b.length);
  for (let i = 0; i < length; i += 1) {
    difference |= (a[i] ?? 0) ^ (b[i] ?? 0);
  }
  return difference === 0;
}

function base64urlEncode(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function base64urlDecode(value: string): Uint8Array | null {
  if (!/^[A-Za-z0-9_-]+={0,2}$/.test(value)) return null;
  const normalized = value.replace(/-/g, "+").replace(/_/g, "/");
  const padded = normalized + "=".repeat((4 - (normalized.length % 4)) % 4);
  try {
    const binary = atob(padded);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
    return bytes;
  } catch {
    return null;
  }
}
