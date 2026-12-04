/**
 * The request machine: the browser's momentary actor for one operator action.
 *
 * A request is idle, editing, submitting, then accepted, rejected or timed-out.
 * It never writes slot state: the pool's slot machine is the only writer of slot
 * state, and a request carries no slot fields at all. "Starting…" is this actor,
 * not a slot runtime state.
 *
 * `SUBMIT` carries the command id it issued and starts the request window;
 * `ACCEPT` only resolves the submission it names, so a late acknowledgement for
 * an earlier command cannot mark a new action accepted.
 */
import { assign, createActor, setup, type AnyStateMachine } from "xstate";

/**
 * How long the browser waits for a submitted action to be answered. This is the
 * browser request window, not a slot deadline: the slot deadline table is about
 * how long a runtime state may last, while this window only turns a request the
 * server never answered into a retryable `timed-out`.
 */
export const REQUEST_TIMEOUT_MS = 30_000;

type RequestStatus =
  | "idle"
  | "editing"
  | "submitting"
  | "accepted"
  | "rejected"
  | "timed-out";

export interface RequestState {
  status: RequestStatus;
  /** The command id a submission issued, or `null` before and after a submission. */
  commandId: string | null;
  /** When a submitted request times out, or `null` outside `submitting`. */
  deadlineAt: number | null;
  /** The server's rejection reason, or `null` in every other outcome. */
  reason: string | null;
}

export type RequestEvent =
  | { type: "EDIT"; at?: number }
  | { type: "SUBMIT"; commandId: string; at?: number }
  | { type: "ACCEPT"; commandId: string; at?: number }
  | { type: "REJECT"; reason: string; at?: number }
  | { type: "TIMEOUT"; at?: number }
  | { type: "RESET"; at?: number };

/** An event with a deterministic time, so the pure surface needs no clock. */
type InternalEvent = RequestEvent & { at?: number };

interface RequestContext extends RequestState {
  /** Monotonic acceptance marker; not part of the published `RequestState`. */
  acceptedCount: number;
}

export interface RequestTransitionResult {
  state: RequestState;
  accepted: boolean;
}

function eventTime(event: InternalEvent): number {
  return event.at ?? Date.now();
}

function accepted(context: RequestContext, changes: Partial<RequestContext>): Partial<RequestContext> {
  return { ...changes, acceptedCount: context.acceptedCount + 1 };
}

function edited({ context }: { context: RequestContext }) {
  return accepted(context, { status: "editing", commandId: null, deadlineAt: null, reason: null });
}

function submitted({ context, event }: { context: RequestContext; event: InternalEvent }) {
  const commandId = event.type === "SUBMIT" ? event.commandId : null;
  return accepted(context, {
    status: "submitting",
    commandId,
    deadlineAt: eventTime(event) + REQUEST_TIMEOUT_MS,
    reason: null,
  });
}

function acceptRequest({ context }: { context: RequestContext }) {
  return accepted(context, { status: "accepted", deadlineAt: null, reason: null });
}

function rejectRequest({ context, event }: { context: RequestContext; event: InternalEvent }) {
  return accepted(context, {
    status: "rejected",
    deadlineAt: null,
    reason: event.type === "REJECT" ? event.reason : null,
  });
}

function timedOut({ context }: { context: RequestContext }) {
  return accepted(context, { status: "timed-out", deadlineAt: null, reason: null });
}

function reset({ context }: { context: RequestContext }) {
  return accepted(context, { status: "idle", commandId: null, deadlineAt: null, reason: null });
}

const requestSetup = setup({
  types: {
    context: {} as RequestContext,
    events: {} as InternalEvent,
  },
  guards: {
    commandMatches: ({ context, event }) =>
      event.type === "ACCEPT" &&
      context.commandId !== null &&
      context.commandId === event.commandId,
    deadlineReached: ({ context, event }) =>
      event.type === "TIMEOUT" &&
      context.deadlineAt !== null &&
      eventTime(event) >= context.deadlineAt,
  },
});

/** Create the machine for one operator action from its current state. */
export function createRequestMachine(input: RequestState): AnyStateMachine {
  return requestSetup.createMachine({
    id: "request",
    initial: input.status,
    context: { ...input, acceptedCount: 0 },
    states: {
      idle: {
        on: {
          EDIT: {
            target: "editing",
            actions: assign(edited),
          },
        },
      },
      editing: {
        on: {
          SUBMIT: {
            target: "submitting",
            actions: assign(submitted),
          },
        },
      },
      submitting: {
        on: {
          ACCEPT: {
            guard: "commandMatches",
            target: "accepted",
            actions: assign(acceptRequest),
          },
          REJECT: {
            target: "rejected",
            actions: assign(rejectRequest),
          },
          TIMEOUT: {
            guard: "deadlineReached",
            target: "timed-out",
            actions: assign(timedOut),
          },
        },
      },
      accepted: {
        on: {
          RESET: {
            target: "idle",
            actions: assign(reset),
          },
        },
      },
      rejected: {
        on: {
          RESET: {
            target: "idle",
            actions: assign(reset),
          },
        },
      },
      "timed-out": {
        on: {
          RESET: {
            target: "idle",
            actions: assign(reset),
          },
        },
      },
    },
  });
}

const REQUEST_STATUSES = new Set<RequestStatus>([
  "idle",
  "editing",
  "submitting",
  "accepted",
  "rejected",
  "timed-out",
]);

function readContext(snapshot: unknown): RequestContext {
  if (typeof snapshot !== "object" || snapshot === null) {
    throw new TypeError("a request snapshot must be an object");
  }
  const candidate = snapshot as { context?: unknown };
  const context = candidate.context ?? snapshot;
  if (typeof context !== "object" || context === null) {
    throw new TypeError("a request snapshot must carry a context");
  }
  const requestContext = context as Partial<RequestContext>;
  if (
    typeof requestContext.status !== "string" ||
    !REQUEST_STATUSES.has(requestContext.status as RequestStatus) ||
    (requestContext.commandId !== null && typeof requestContext.commandId !== "string") ||
    (requestContext.deadlineAt !== null && typeof requestContext.deadlineAt !== "number") ||
    (requestContext.reason !== null && typeof requestContext.reason !== "string")
  ) {
    throw new TypeError("a request snapshot does not carry a valid RequestState");
  }
  return context as RequestContext;
}

/** Read the public `RequestState` from an actor snapshot or a persisted state. */
export function requestState(snapshot: unknown): RequestState {
  const context = readContext(snapshot);
  return {
    status: context.status,
    commandId: context.commandId,
    deadlineAt: context.deadlineAt,
    reason: context.reason,
  };
}

function withEventTime(event: RequestEvent, now: number): InternalEvent {
  const at = (event as { at?: unknown }).at;
  return (typeof at === "number" ? event : { ...event, at: now }) as InternalEvent;
}

/**
 * A pure one-step transition. This creates and drives the same XState machine,
 * so there is no second transition table: the machine is the definition.
 */
export function applyRequestEvent(
  state: RequestState,
  event: RequestEvent,
  now: number,
): RequestTransitionResult {
  const actor = createActor(createRequestMachine(state)).start();
  const before = readContext(actor.getSnapshot()).acceptedCount;
  actor.send(withEventTime(event, now));
  const snapshot = actor.getSnapshot();
  const wasAccepted = readContext(snapshot).acceptedCount > before;
  actor.stop();
  return { state: requestState(snapshot), accepted: wasAccepted };
}

/** The minimal actor surface `sendRequestEvent` needs. */
export interface RequestActor {
  send(event: InternalEvent): void;
  getSnapshot(): unknown;
}

/**
 * Send to a live request actor and report whether the event was accepted. The
 * cockpit must learn about a refusal, not discover it by comparing snapshots.
 */
export function sendRequestEvent(actor: RequestActor, event: RequestEvent, now: number): boolean {
  const before = readContext(actor.getSnapshot()).acceptedCount;
  actor.send(withEventTime(event, now));
  return readContext(actor.getSnapshot()).acceptedCount > before;
}
