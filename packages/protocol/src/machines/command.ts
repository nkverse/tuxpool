/**
 * The command machine: queued, delivered, then acked or failed.
 *
 * A command is not a slot state and must not be modelled as one. The machine is
 * per command record: the pool creates it from the persisted `CommandState`,
 * sends the runner's delivery and acknowledgement events, and reads the new
 * state back. A delivered command's acknowledgement window is read from the
 * runtime state it landed in, because a holding slot applies commands between
 * work units while a building slot applies them only at a root boundary.
 *
 * `acked` and `failed` are terminal. Every other event is refused and leaves the
 * state untouched; `accepted` makes that refusal visible instead of silent.
 */
import { assign, createActor, setup, type AnyStateMachine } from "xstate";

import { deliveryDeadlineMs, type RuntimeState } from "../deadlines.ts";
import type { CommandStatus } from "../index.ts";

export interface CommandState {
  status: CommandStatus;
  /** When a delivered command goes stale, or `null` before delivery and in a terminal state. */
  deadlineAt: number | null;
  /** The acknowledgement or failure result, or `null` while the command is in flight. */
  result: string | null;
}

export type CommandEvent =
  | { type: "DELIVERED"; runtime: RuntimeState; at?: number }
  | { type: "ACKED"; at?: number; result?: string }
  | { type: "FAILED"; at?: number; result?: string }
  | { type: "DEADLINE_ELAPSED"; at?: number };

/** An event with a deterministic time, so the pure surface needs no clock. */
type InternalEvent = CommandEvent & { at?: number };

interface CommandContext extends CommandState {
  /** Monotonic acceptance marker; not part of the published `CommandState`. */
  acceptedCount: number;
}

export interface CommandTransitionResult {
  state: CommandState;
  accepted: boolean;
}

/** The result a command carries when its acknowledgement window closed. */
const STALE_RESULT = "stale: no acknowledgement before the deadline";

function eventTime(event: InternalEvent): number {
  return event.at ?? Date.now();
}

function accepted(context: CommandContext, changes: Partial<CommandContext>): Partial<CommandContext> {
  return { ...changes, acceptedCount: context.acceptedCount + 1 };
}

function delivered({ context, event }: { context: CommandContext; event: InternalEvent }) {
  const runtime = event.type === "DELIVERED" ? event.runtime : "holding";
  return accepted(context, {
    status: "delivered",
    deadlineAt: eventTime(event) + deliveryDeadlineMs(runtime),
    result: null,
  });
}

function acked({ context, event }: { context: CommandContext; event: InternalEvent }) {
  return accepted(context, {
    status: "acked",
    deadlineAt: null,
    result: event.type === "ACKED" ? (event.result ?? null) : null,
  });
}

function failed({ context, event }: { context: CommandContext; event: InternalEvent }) {
  return accepted(context, {
    status: "failed",
    deadlineAt: null,
    result: event.type === "FAILED" ? (event.result ?? null) : null,
  });
}

function stale({ context }: { context: CommandContext }) {
  return accepted(context, {
    status: "failed",
    deadlineAt: null,
    result: STALE_RESULT,
  });
}

const commandSetup = setup({
  types: {
    context: {} as CommandContext,
    events: {} as InternalEvent,
  },
  guards: {
    deadlineReached: ({ context, event }) =>
      event.type === "DEADLINE_ELAPSED" &&
      context.deadlineAt !== null &&
      eventTime(event) >= context.deadlineAt,
  },
});

/**
 * Create the machine for one command from its persisted state.
 *
 * A command that can never be delivered fails from `queued`; the wire comment
 * for `failed` ("had nowhere to go") is the same case. Delivery, acknowledgement
 * and a stale deadline all act on a delivered command.
 */
export function createCommandMachine(input: CommandState): AnyStateMachine {
  return commandSetup.createMachine({
    id: "command",
    initial: input.status,
    context: { ...input, acceptedCount: 0 },
    states: {
      queued: {
        on: {
          DELIVERED: {
            target: "delivered",
            actions: assign(delivered),
          },
          FAILED: {
            target: "failed",
            actions: assign(failed),
          },
        },
      },
      delivered: {
        on: {
          ACKED: {
            target: "acked",
            actions: assign(acked),
          },
          FAILED: {
            target: "failed",
            actions: assign(failed),
          },
          DEADLINE_ELAPSED: {
            guard: "deadlineReached",
            target: "failed",
            actions: assign(stale),
          },
        },
      },
      acked: {},
      failed: {},
    },
  });
}

const COMMAND_STATUSES = new Set<CommandStatus>(["queued", "delivered", "acked", "failed"]);

function readContext(snapshot: unknown): CommandContext {
  if (typeof snapshot !== "object" || snapshot === null) {
    throw new TypeError("a command snapshot must be an object");
  }
  const candidate = snapshot as { context?: unknown };
  const context = candidate.context ?? snapshot;
  if (typeof context !== "object" || context === null) {
    throw new TypeError("a command snapshot must carry a context");
  }
  const commandContext = context as Partial<CommandContext>;
  if (
    typeof commandContext.status !== "string" ||
    !COMMAND_STATUSES.has(commandContext.status as CommandStatus) ||
    (commandContext.deadlineAt !== null && typeof commandContext.deadlineAt !== "number") ||
    (commandContext.result !== null && typeof commandContext.result !== "string")
  ) {
    throw new TypeError("a command snapshot does not carry a valid CommandState");
  }
  return context as CommandContext;
}

/** Read the public `CommandState` from an actor snapshot or a persisted state. */
export function commandState(snapshot: unknown): CommandState {
  const context = readContext(snapshot);
  return {
    status: context.status,
    deadlineAt: context.deadlineAt,
    result: context.result,
  };
}

function withEventTime(event: CommandEvent, now: number): InternalEvent {
  const at = (event as { at?: unknown }).at;
  return (typeof at === "number" ? event : { ...event, at: now }) as InternalEvent;
}

/**
 * A pure one-step transition. This creates and drives the same XState machine,
 * so there is no second transition table: the machine is the definition.
 */
export function applyCommandEvent(
  state: CommandState,
  event: CommandEvent,
  now: number,
): CommandTransitionResult {
  const actor = createActor(createCommandMachine(state)).start();
  const before = readContext(actor.getSnapshot()).acceptedCount;
  actor.send(withEventTime(event, now));
  const snapshot = actor.getSnapshot();
  const wasAccepted = readContext(snapshot).acceptedCount > before;
  actor.stop();
  return { state: commandState(snapshot), accepted: wasAccepted };
}

/** The minimal actor surface `sendCommandEvent` needs. */
export interface CommandActor {
  send(event: InternalEvent): void;
  getSnapshot(): unknown;
}

/**
 * Send to a live command actor and report whether the event was accepted. The
 * pool must learn about a refusal, not discover it by comparing snapshots.
 */
export function sendCommandEvent(actor: CommandActor, event: CommandEvent, now: number): boolean {
  const before = readContext(actor.getSnapshot()).acceptedCount;
  actor.send(withEventTime(event, now));
  return readContext(actor.getSnapshot()).acceptedCount > before;
}
