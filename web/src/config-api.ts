/**
 * Saving the pool config over HTTP, independent of the live feed.
 *
 * A complete replacement goes out with the session cookie. The response is
 * only inspected for a refusal: the saved view is never built from it, it
 * arrives in the next snapshot broadcast like every other authoritative read.
 */

import type { ConfigWrite } from "./config-editor-model.ts";
import { SESSION_EXPIRED_EVENT } from "./session.ts";

export type ConfigSaveResult = { ok: true } | { ok: false; error: string };

const UNREACHABLE = "Could not reach the pool; the config was not saved.";

/** `PUT /v1/config` with the whole document. */
export async function saveConfig(write: ConfigWrite): Promise<ConfigSaveResult> {
  let response: Response;
  try {
    response = await fetch("/v1/config", {
      method: "PUT",
      credentials: "same-origin",
      cache: "no-store",
      headers: { accept: "application/json", "content-type": "application/json" },
      body: JSON.stringify(write),
    });
  } catch {
    return { ok: false, error: UNREACHABLE };
  }

  if (response.status === 401) {
    window.dispatchEvent(new Event(SESSION_EXPIRED_EVENT));
    return { ok: false, error: "Your session ended. Log in again." };
  }

  if (response.ok) return { ok: true };

  const body = await readJson(response);
  const message =
    body !== null && typeof body === "object"
      ? (body as { error?: unknown }).error
      : null;
  return {
    ok: false,
    error:
      typeof message === "string"
        ? message
        : `Config save failed (${response.status}).`,
  };
}

async function readJson(response: Response): Promise<unknown> {
  try {
    return (await response.json()) as unknown;
  } catch {
    return null;
  }
}
