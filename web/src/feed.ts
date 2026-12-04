/**
 * One live pool snapshot over one same-origin WebSocket.
 *
 * The worker trades the session cookie for a 120-second UI ticket, then the
 * Durable Object sends a full snapshot in `hello` and after every mutation.
 * Every `hello` and `snapshot` replaces the previous snapshot wholesale — this
 * module never merges, invents or polls for pool data.
 *
 * A dropped socket keeps the last snapshot in the caller's state and reconnects
 * with capped exponential backoff, minting a fresh ticket on each attempt, so a
 * worker restart or deploy heals without a page refresh.
 */

import { SESSION_EXPIRED_EVENT, mintUiTicket } from "./session.ts";
import type { PoolSnapshot, ServerMessage } from "@tuxpool/protocol";

export type FeedStatus = "connecting" | "live" | "reconnecting" | "offline";

export interface LiveFeedHandlers {
  /** A `hello` or `snapshot` message: replace the whole snapshot. */
  onSnapshot(snapshot: PoolSnapshot, receivedAt: number): void;
  onStatus(status: FeedStatus): void;
}

const INITIAL_BACKOFF_MS = 500;
const MAX_BACKOFF_MS = 8_000;
/** After this many failed attempts the feed is reported offline, not retrying. */
const OFFLINE_AFTER_FAILURES = 5;
/** A socket that opens but never sends `hello` is not a usable feed. */
const HANDSHAKE_TIMEOUT_MS = 10_000;

/** Start the feed and return a function that tears it down for good. */
export function startLiveFeed(handlers: LiveFeedHandlers): () => void {
  let stopped = false;
  let socket: WebSocket | null = null;
  let retryTimer: ReturnType<typeof setTimeout> | null = null;
  let handshakeTimer: ReturnType<typeof setTimeout> | null = null;
  let failures = 0;
  let status: FeedStatus = "connecting";

  const setStatus = (next: FeedStatus): void => {
    if (stopped || status === next) return;
    status = next;
    handlers.onStatus(next);
  };

  const clearRetry = (): void => {
    if (retryTimer !== null) {
      clearTimeout(retryTimer);
      retryTimer = null;
    }
  };

  const clearHandshake = (): void => {
    if (handshakeTimer !== null) {
      clearTimeout(handshakeTimer);
      handshakeTimer = null;
    }
  };

  const scheduleRetry = (): void => {
    if (stopped) return;
    failures += 1;
    const offline = !navigator.onLine || failures >= OFFLINE_AFTER_FAILURES;
    setStatus(offline ? "offline" : "reconnecting");

    // Retry forever with a capped backoff; the last snapshot stays on screen.
    const base = Math.min(INITIAL_BACKOFF_MS * 2 ** (failures - 1), MAX_BACKOFF_MS);
    const delay = offline ? MAX_BACKOFF_MS : Math.round(base * (0.8 + Math.random() * 0.4));
    clearRetry();
    retryTimer = setTimeout(() => {
      retryTimer = null;
      void attempt();
    }, delay);
  };

  const connect = (ticket: string): void => {
    if (stopped) return;

    let ws: WebSocket;
    try {
      ws = new WebSocket(socketUrl(ticket));
    } catch {
      scheduleRetry();
      return;
    }
    socket = ws;

    let down = false;
    const onDown = (): void => {
      if (down) return;
      down = true;
      clearHandshake();
      if (socket === ws) socket = null;
      try {
        ws.close();
      } catch {
        // Already closed.
      }
      if (!stopped) scheduleRetry();
    };

    ws.onmessage = event => {
      if (stopped || down || typeof event.data !== "string") return;
      const message = parseServerMessage(event.data);
      if (message === null) return;
      if (message.type !== "hello" && message.type !== "snapshot") return;

      // The first snapshot of this connection proves the feed is live.
      clearHandshake();
      failures = 0;
      setStatus("live");
      handlers.onSnapshot(message.snapshot, Date.now());
    };
    ws.onclose = onDown;
    ws.onerror = onDown;

    handshakeTimer = setTimeout(onDown, HANDSHAKE_TIMEOUT_MS);
  };

  const attempt = async (): Promise<void> => {
    if (stopped) return;
    if (!navigator.onLine) {
      scheduleRetry();
      return;
    }
    setStatus(
      failures === 0
        ? "connecting"
        : failures >= OFFLINE_AFTER_FAILURES
          ? "offline"
          : "reconnecting",
    );

    let result;
    try {
      result = await mintUiTicket();
    } catch {
      if (!stopped) scheduleRetry();
      return;
    }
    if (stopped) return;

    if (!result.ok) {
      if (result.expired) {
        // The session ended; ticket 07's login gate owns the next screen.
        stopped = true;
        return;
      }
      scheduleRetry();
      return;
    }

    connect(result.ticket);
  };

  const onOnline = (): void => {
    if (stopped) return;
    failures = 0;
    clearRetry();
    void attempt();
  };

  const onOffline = (): void => {
    if (stopped) return;
    setStatus("offline");
  };

  window.addEventListener("online", onOnline);
  window.addEventListener("offline", onOffline);

  // A 401 from a later mint is reported as an event; the caller stops the feed.
  const onSessionExpired = (): void => {
    stopped = true;
  };
  window.addEventListener(SESSION_EXPIRED_EVENT, onSessionExpired);

  void attempt();

  return () => {
    stopped = true;
    clearRetry();
    clearHandshake();
    window.removeEventListener("online", onOnline);
    window.removeEventListener("offline", onOffline);
    window.removeEventListener(SESSION_EXPIRED_EVENT, onSessionExpired);

    const ws = socket;
    socket = null;
    if (ws !== null) {
      ws.onopen = null;
      ws.onmessage = null;
      ws.onerror = null;
      ws.onclose = null;
      try {
        ws.close();
      } catch {
        // Already closed.
      }
    }
  };
}

function socketUrl(ticket: string): string {
  const scheme = window.location.protocol === "https:" ? "wss:" : "ws:";
  return `${scheme}//${window.location.host}/v1/socket?ticket=${encodeURIComponent(ticket)}`;
}

function parseServerMessage(raw: string): ServerMessage | null {
  try {
    const value: unknown = JSON.parse(raw);
    if (value === null || typeof value !== "object") return null;
    const type = (value as { type?: unknown }).type;
    if (typeof type !== "string") return null;
    return value as ServerMessage;
  } catch {
    return null;
  }
}
