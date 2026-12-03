/**
 * The small HTTP helpers every authenticated client call shares.
 *
 * A 401 means the session ended, not that this one action failed, so it is
 * announced once through the shell's event and the caller returns a message
 * instead of leaving stale data on screen.
 */

export const SESSION_EXPIRED_EVENT = "tuxpool:session-expired";

/** Parse a JSON body, or `null` for a non-JSON response; never throws. */
export async function readJson(response: Response): Promise<unknown> {
  try {
    return (await response.json()) as unknown;
  } catch {
    return null;
  }
}

/** Announce a 401 from an authenticated request; login failures do not call this. */
export function reportIfUnauthorized(response: Response): boolean {
  if (response.status !== 401) return false;
  window.dispatchEvent(new Event(SESSION_EXPIRED_EVENT));
  return true;
}
