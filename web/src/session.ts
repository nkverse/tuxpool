/**
 * Browser session lifecycle for the cockpit.
 *
 * The pool token is only ever sent once, in the login request body. After that
 * the browser holds an HttpOnly cookie this module never reads or stores; a
 * reload asks the worker whether that cookie is still valid.
 *
 * Tickets that add authenticated requests should report a 401 through
 * `SESSION_EXPIRED_EVENT` (or use `apiFetch`) so the shell can return to login
 * with an explanation rather than leaving stale data on screen.
 */

export const SESSION_EXPIRED_EVENT = "tuxpool:session-expired";

export type LoginResult = { ok: true } | { ok: false; message: string };

/** Announce a 401 from an authenticated request; login failures do not call this. */
function reportIfUnauthorized(response: Response): void {
  if (response.status === 401) {
    window.dispatchEvent(new Event(SESSION_EXPIRED_EVENT));
  }
}

/** Whether the browser currently holds a valid session cookie. */
export async function checkSession(): Promise<boolean> {
  const response = await fetch("/v1/session", {
    method: "GET",
    credentials: "same-origin",
    cache: "no-store",
    headers: { accept: "application/json" },
  });

  if (!response.ok) {
    reportIfUnauthorized(response);
    throw new Error(`session check failed: ${response.status}`);
  }

  const body: unknown = await response.json();
  return (body as { valid?: unknown } | null)?.valid === true;
}

/**
 * Exchange the pool token for a session cookie. The message never includes the
 * submitted token, and the caller clears its copy as soon as this settles.
 */
export async function logIn(token: string): Promise<LoginResult> {
  const response = await fetch("/v1/session", {
    method: "POST",
    credentials: "same-origin",
    headers: { accept: "application/json", "content-type": "application/json" },
    body: JSON.stringify({ token }),
  });

  if (response.ok) return { ok: true };
  if (response.status === 401) return { ok: false, message: "Incorrect pool token." };
  return { ok: false, message: `Login failed (${response.status}). Try again.` };
}

export type TicketMintResult =
  | { ok: true; ticket: string }
  | { ok: false; expired: boolean };

/**
 * Trade the session cookie for a short-lived UI socket ticket.
 *
 * A 401 means the session itself ended, so it is reported through
 * `SESSION_EXPIRED_EVENT` and the caller must stop rather than retry.
 */
export async function mintUiTicket(): Promise<TicketMintResult> {
  const response = await fetch("/v1/ticket", {
    method: "POST",
    credentials: "same-origin",
    headers: { accept: "application/json", "content-type": "application/json" },
    body: JSON.stringify({ role: "ui" }),
  });

  if (!response.ok) {
    reportIfUnauthorized(response);
    return { ok: false, expired: response.status === 401 };
  }

  const body: unknown = await response.json();
  const ticket = (body as { ticket?: unknown } | null)?.ticket;
  if (typeof ticket !== "string" || ticket === "") {
    throw new Error("ticket response carried no ticket");
  }
  return { ok: true, ticket };
}

/** Clear the session server-side. */
export async function logOut(): Promise<void> {
  const response = await fetch("/v1/session", {
    method: "DELETE",
    credentials: "same-origin",
    headers: { accept: "application/json" },
  });
  reportIfUnauthorized(response);
}
