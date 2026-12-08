/**
 * Edge authentication: the shared bearer token, and the short-lived ticket a
 * WebSocket may carry in its URL.
 *
 * A WebSocket handshake from a browser cannot set an `Authorization` header, so
 * the worker trades a bearer token for a signed ticket that travels as a query
 * parameter. The ticket names the role and slot the Durable Object should trust,
 * is signed with `TICKET_SECRET` using HMAC-SHA-256, and expires quickly so a
 * leaked URL is not a standing credential. The operator bearer and the lease
 * signing key are different secrets and cannot stand in for it.
 */

export interface TicketClaims {
  role: "runner" | "ui" | "consumer";
  slot: string | null;
  runId: string | null;
  bucket: string | null;
  country: string | null;
  expiresAt: number;
}

const DEFAULT_TTL_MS = 120_000;
const BEARER_PREFIX = "bearer ";

/** The browser's standing credential. */
export const SESSION_COOKIE = "tuxpool_session";
/** Seven days, as the spec requires. */
export const SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1_000;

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

/**
 * Compare a raw secret (a posted pool token) against the expected one without
 * leaking where the first difference is.
 */
export function tokenMatches(provided: string, expected: string): boolean {
  if (expected === "") return false;
  return bytesEqual(new TextEncoder().encode(provided), new TextEncoder().encode(expected));
}

/**
 * Issue the browser's session value: the existing ticket format with the `ui`
 * role, signed with `TICKET_SECRET` so rotating it revokes every session.
 */
export async function issueSession(
  secret: string,
  ttlMs: number = SESSION_TTL_MS,
): Promise<string> {
  const { ticket } = await issueTicket(
    secret,
    { role: "ui", slot: null, runId: null, bucket: null, country: null },
    ttlMs,
  );
  return ticket;
}

/** Return the claims of a valid `ui` session, or `null` for anything else. */
export async function verifySession(
  secret: string,
  value: string,
): Promise<TicketClaims | null> {
  if (secret === "") return null;
  const claims = await verifyTicket(secret, value);
  return claims !== null && claims.role === "ui" ? claims : null;
}

/** Serialise the session cookie with the exact flags the spec requires. */
export function sessionCookie(value: string, maxAgeSeconds: number = SESSION_TTL_MS / 1_000): string {
  return `${SESSION_COOKIE}=${value}; HttpOnly; Secure; SameSite=Strict; Path=/; Max-Age=${maxAgeSeconds}`;
}

/** Serialise a cookie that asks the browser to drop the session. */
export function clearSessionCookie(): string {
  return sessionCookie("", 0);
}

/** Read one named cookie from a `Cookie` header, or `null` when absent. */
export function readCookie(header: string | null, name: string): string | null {
  if (header === null) return null;
  for (const part of header.split(";")) {
    const equals = part.indexOf("=");
    if (equals === -1) continue;
    if (part.slice(0, equals).trim() !== name) continue;
    return part.slice(equals + 1).trim();
  }
  return null;
}

/**
 * A cookie-authenticated unsafe request may carry an `Origin` header, but it
 * must name this worker's own origin: same scheme, host and port. A missing
 * header is allowed (the request is not a browser cross-origin request).
 */
export function originAllowed(origin: string | null, requestUrl: URL): boolean {
  if (origin === null) return true;
  try {
    return new URL(origin).origin === requestUrl.origin;
  } catch {
    return false;
  }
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

  if (raw.role !== "runner" && raw.role !== "ui" && raw.role !== "consumer") return null;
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
