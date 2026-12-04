/**
 * The slot machine: intent and runtime as two independent regions.
 *
 * Intent changes only on the operator's start, stop, add and remove. Runtime
 * changes only on runner events, command acknowledgements, config changes and
 * deadlines. Because the regions are parallel, a runner event cannot rewrite
 * intent: the intent region has no transition for it.
 *
 * The transitions in this file are the one definition. `applySlotEvent` drives
 * the same XState machine rather than a second hand-written table, and reports
 * whether the event was accepted so a refusal is never silent.
 */
import { assign, createActor, setup, type AnyStateMachine } from "xstate";

import {
  SLOT_DEADLINES,
  runtimeDeadlineMs,
  type RuntimeState,
  type SlotIntent,
} from "../deadlines.ts";
import type { CommandAction } from "../index.ts";

export interface SlotState {
  intent: SlotIntent;
  runtime: RuntimeState;
  runtimeSince: number;
  deadlineAt: number | null;
}

export type SlotEvent =
  | { type: "START_ACCEPTED" }
  | { type: "STOP_ACCEPTED" }
  | { type: "RUNNER_CONNECTED"; at: number }
  | { type: "RUNNER_REPORTED"; phase: "building" | "holding" | "draining"; at: number }
  | { type: "RUNNER_DISCONNECTED"; at: number }
  | { type: "DRAIN_ACKED"; at: number }
  | { type: "STOP_ACKED"; at: number }
  | { type: "COMMAND_ACKED"; at: number }
  | { type: "DEADLINE_ELAPSED"; at: number }
  | { type: "CONFIG_ADDED"; at: number }
  | { type: "CONFIG_REMOVED"; at: number };

/** An event with a deterministic time, so the pure surface needs no clock. */
type InternalEvent = SlotEvent & { at?: number };

interface SlotContext extends SlotState {
  /** Monotonic acceptance marker; not part of the published `SlotState`. */
  acceptedCount: number;
  /** Test-only window multiplier; not part of the published `SlotState`. */
  deadlineScale: number;
}

/** One action the operator may take, with the machine's decision and its reason. */
export interface SlotActionView {
  action: CommandAction;
  enabled: boolean;
  label: string;
  /** Non-null exactly when `enabled` is false. */
  reason: string | null;
}

/** What the pool knows about a slot that is not part of its state. */
export interface SlotActionFacts {
  connected: boolean;
  allowance: number | null;
}

export interface SlotTransitionResult {
  state: SlotState;
  accepted: boolean;
}

type DeadlineMode = "none" | "dispatch" | "runtime";

function eventTime(event: InternalEvent): number {
  return event.at ?? Date.now();
}

/**
 * The runtime half of one accepted transition. `runtimeSince` moves only when
 * the runtime value changes, so a repeated report does not reset the age.
 */
function nextRuntime(
  context: SlotContext,
  to: RuntimeState,
  deadline: DeadlineMode,
  at: number,
): Partial<SlotContext> {
  const changed = context.runtime !== to;
  const runtimeSince = changed ? at : context.runtimeSince;
  let deadlineAt: number | null = null;
  if (deadline === "dispatch") {
    deadlineAt = at + SLOT_DEADLINES.awaitingSupervisor * context.deadlineScale;
  } else if (deadline === "runtime") {
    const window = runtimeDeadlineMs(to);
    deadlineAt =
      window === null ? null : (changed ? at : runtimeSince) + window * context.deadlineScale;
  }
  return {
    runtime: to,
    runtimeSince,
    deadlineAt,
    acceptedCount: context.acceptedCount + 1,
  };
}

function runtimeAction(to: RuntimeState, deadline: DeadlineMode) {
  return ({ context, event }: { context: SlotContext; event: InternalEvent }) =>
    nextRuntime(context, to, deadline, eventTime(event));
}

function intentAction(intent: SlotIntent) {
  return ({ context }: { context: SlotContext }) => ({
    intent,
    acceptedCount: context.acceptedCount + 1,
  });
}

const RUNTIME_STATES = new Set<RuntimeState>([
  "awaiting-supervisor",
  "building",
  "holding",
  "draining",
  "stopping",
  "stopped",
  "lost",
]);

const slotSetup = setup({
  types: {
    context: {} as SlotContext,
    events: {} as InternalEvent,
  },
  guards: {
    running: ({ context }) => context.intent === "running",
    stoppedIntent: ({ context }) => context.intent === "stopped",
    canStart: ({ context }) =>
      context.runtime === "stopped" ||
      context.runtime === "lost" ||
      context.runtime === "awaiting-supervisor",
    canAcceptStop: ({ context }) =>
      context.runtime === "awaiting-supervisor" ||
      context.runtime === "building" ||
      context.runtime === "holding" ||
      context.runtime === "lost",
    canAckStop: ({ context }) =>
      context.runtime === "awaiting-supervisor" ||
      context.runtime === "building" ||
      context.runtime === "holding",
    reportHolding: ({ context, event }) =>
      context.intent === "running" &&
      event.type === "RUNNER_REPORTED" &&
      event.phase === "holding",
    deadlineReached: ({ context, event }) =>
      event.type === "DEADLINE_ELAPSED" &&
      context.deadlineAt !== null &&
      eventTime(event) >= context.deadlineAt,
  },
});

/**
 * Create the machine for one slot from its persisted state.
 *
 * The caller creates the actor, sends events, and reads `slotState(snapshot)`.
 * `sendSlotEvent` is the small wrapper that makes a refusal observable on an
 * actor; `applySlotEvent` is the same surface without keeping an actor.
 */
export function createSlotMachine(
  input: SlotState,
  options: { deadlineScale?: number } = {},
): AnyStateMachine {
  return slotSetup.createMachine({
    id: "slot",
    type: "parallel",
    context: {
      ...input,
      acceptedCount: 0,
      deadlineScale: normaliseDeadlineScale(options.deadlineScale),
    },
    states: {
      intent: {
        initial: input.intent,
        states: {
          running: {
            on: {
              STOP_ACCEPTED: {
                guard: "canAcceptStop",
                target: "stopped",
                actions: assign(intentAction("stopped")),
              },
              STOP_ACKED: {
                guard: "canAckStop",
                target: "stopped",
                actions: assign(intentAction("stopped")),
              },
              CONFIG_REMOVED: {
                target: "stopped",
                actions: assign(intentAction("stopped")),
              },
            },
          },
          stopped: {
            on: {
              START_ACCEPTED: {
                guard: "canStart",
                target: "running",
                actions: assign(intentAction("running")),
              },
              CONFIG_ADDED: {
                guard: "stoppedIntent",
                target: "running",
                actions: assign(intentAction("running")),
              },
            },
          },
        },
      },
      runtime: {
        initial: input.runtime,
        states: {
          "awaiting-supervisor": {
            on: {
              RUNNER_CONNECTED: {
                guard: "running",
                target: "building",
                actions: assign(runtimeAction("building", "runtime")),
              },
              START_ACCEPTED: {
                target: "awaiting-supervisor",
                actions: assign(runtimeAction("awaiting-supervisor", "dispatch")),
              },
              STOP_ACCEPTED: {
                target: "stopped",
                actions: assign(runtimeAction("stopped", "none")),
              },
              STOP_ACKED: {
                target: "stopped",
                actions: assign(runtimeAction("stopped", "none")),
              },
              DEADLINE_ELAPSED: {
                guard: "deadlineReached",
                target: "lost",
                actions: assign(runtimeAction("lost", "none")),
              },
              CONFIG_REMOVED: {
                target: "stopped",
                actions: assign(runtimeAction("stopped", "none")),
              },
            },
          },
          building: {
            on: {
              RUNNER_REPORTED: {
                guard: "reportHolding",
                target: "holding",
                actions: assign(runtimeAction("holding", "none")),
              },
              DRAIN_ACKED: {
                guard: "running",
                target: "draining",
                actions: assign(runtimeAction("draining", "runtime")),
              },
              STOP_ACKED: {
                target: "stopping",
                actions: assign(runtimeAction("stopping", "runtime")),
              },
              STOP_ACCEPTED: {
                target: "stopping",
                actions: assign(runtimeAction("stopping", "runtime")),
              },
              RUNNER_DISCONNECTED: {
                guard: "running",
                target: "lost",
                actions: assign(runtimeAction("lost", "none")),
              },
              DEADLINE_ELAPSED: {
                guard: "deadlineReached",
                target: "lost",
                actions: assign(runtimeAction("lost", "none")),
              },
              CONFIG_REMOVED: {
                target: "stopping",
                actions: assign(runtimeAction("stopping", "runtime")),
              },
            },
          },
          holding: {
            on: {
              RUNNER_REPORTED: {
                guard: "reportHolding",
                target: "holding",
                actions: assign(runtimeAction("holding", "none")),
              },
              DRAIN_ACKED: {
                guard: "running",
                target: "draining",
                actions: assign(runtimeAction("draining", "runtime")),
              },
              STOP_ACKED: {
                target: "stopping",
                actions: assign(runtimeAction("stopping", "runtime")),
              },
              STOP_ACCEPTED: {
                target: "stopping",
                actions: assign(runtimeAction("stopping", "runtime")),
              },
              RUNNER_DISCONNECTED: {
                guard: "running",
                target: "lost",
                actions: assign(runtimeAction("lost", "none")),
              },
              CONFIG_REMOVED: {
                target: "stopping",
                actions: assign(runtimeAction("stopping", "runtime")),
              },
            },
          },
          draining: {
            on: {
              RUNNER_DISCONNECTED: {
                guard: "running",
                target: "awaiting-supervisor",
                actions: assign(runtimeAction("awaiting-supervisor", "dispatch")),
              },
              DEADLINE_ELAPSED: {
                guard: "deadlineReached",
                target: "lost",
                actions: assign(runtimeAction("lost", "none")),
              },
              CONFIG_REMOVED: {
                target: "stopping",
                actions: assign(runtimeAction("stopping", "runtime")),
              },
            },
          },
          stopping: {
            on: {
              COMMAND_ACKED: {
                target: "stopped",
                actions: assign(runtimeAction("stopped", "none")),
              },
              RUNNER_DISCONNECTED: {
                target: "stopped",
                actions: assign(runtimeAction("stopped", "none")),
              },
              DEADLINE_ELAPSED: {
                guard: "deadlineReached",
                target: "stopped",
                actions: assign(runtimeAction("stopped", "none")),
              },
            },
          },
          stopped: {
            on: {
              START_ACCEPTED: {
                target: "awaiting-supervisor",
                actions: assign(runtimeAction("awaiting-supervisor", "dispatch")),
              },
              CONFIG_ADDED: {
                guard: "stoppedIntent",
                target: "awaiting-supervisor",
                actions: assign(runtimeAction("awaiting-supervisor", "none")),
              },
            },
          },
          lost: {
            on: {
              RUNNER_CONNECTED: {
                guard: "running",
                target: "building",
                actions: assign(runtimeAction("building", "runtime")),
              },
              START_ACCEPTED: {
                target: "awaiting-supervisor",
                actions: assign(runtimeAction("awaiting-supervisor", "dispatch")),
              },
              STOP_ACCEPTED: {
                target: "stopped",
                actions: assign(runtimeAction("stopped", "none")),
              },
              CONFIG_REMOVED: {
                target: "stopped",
                actions: assign(runtimeAction("stopped", "none")),
              },
            },
          },
        },
      },
    },
  });
}

function readContext(snapshot: unknown): SlotContext {
  if (typeof snapshot !== "object" || snapshot === null) {
    throw new TypeError("a slot snapshot must be an object");
  }
  const candidate = snapshot as { context?: unknown };
  const context = candidate.context ?? snapshot;
  if (typeof context !== "object" || context === null) {
    throw new TypeError("a slot snapshot must carry a context");
  }
  const slotContext = context as Partial<SlotContext>;
  if (
    (slotContext.intent !== "running" && slotContext.intent !== "stopped") ||
    typeof slotContext.runtime !== "string" ||
    !RUNTIME_STATES.has(slotContext.runtime as RuntimeState) ||
    typeof slotContext.runtimeSince !== "number" ||
    (slotContext.deadlineAt !== null && typeof slotContext.deadlineAt !== "number")
  ) {
    throw new TypeError("a slot snapshot does not carry a valid SlotState");
  }
  return context as SlotContext;
}

function normaliseDeadlineScale(value: number | undefined): number {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : 1;
}

/**
 * The one permission table for operator actions.
 *
 * The pool asks this before accepting a command, and the cockpit will render
 * the same array once ticket 06 publishes it. Do not add a second table in the
 * worker or the cockpit.
 */
export function slotActions(state: SlotState, facts: SlotActionFacts): SlotActionView[] {
  const { connected, allowance } = facts;

  const canStart =
    !connected &&
    (state.runtime === "stopped" ||
      state.runtime === "lost" ||
      state.runtime === "awaiting-supervisor");
  const startReason = canStart
    ? null
    : connected
      ? "slot is already connected"
      : state.runtime === "draining"
        ? "slot is draining"
        : state.runtime === "stopping"
          ? "slot is stopping"
          : "slot is already running";
  const startLabel = state.intent === "running" && canStart ? "Start now" : "Start";

  const canStop =
    state.intent === "running" &&
    state.runtime !== "draining" &&
    state.runtime !== "stopping" &&
    state.runtime !== "stopped";
  const stopReason = canStop
    ? null
    : state.runtime === "draining"
      ? "slot is draining"
      : state.runtime === "stopping"
        ? "slot is stopping"
        : "slot is already stopped";

  const canDrain = connected && (state.runtime === "building" || state.runtime === "holding");
  const drainReason = canDrain
    ? null
    : !connected
      ? "slot is not connected"
      : state.runtime === "draining"
        ? "slot is already draining"
        : state.runtime === "stopping"
          ? "slot is stopping"
          : "slot is not ready";

  const canRotate = connected && allowance !== 0 && state.runtime !== "stopping";
  const rotateReason = canRotate
    ? null
    : !connected
      ? "slot is not connected"
      : allowance === 0
        ? "no change allowance left on this bucket"
        : "slot is stopping";

  return [
    { action: "start", enabled: canStart, label: startLabel, reason: startReason },
    { action: "stop", enabled: canStop, label: "Stop", reason: stopReason },
    { action: "drain", enabled: canDrain, label: "Drain", reason: drainReason },
    { action: "rotate", enabled: canRotate, label: "Rotate", reason: rotateReason },
  ];
}

/** Read the public `SlotState` from an actor snapshot or a persisted state. */
export function slotState(snapshot: unknown): SlotState {
  const context = readContext(snapshot);
  return {
    intent: context.intent,
    runtime: context.runtime,
    runtimeSince: context.runtimeSince,
    deadlineAt: context.deadlineAt,
  };
}

function withEventTime(event: SlotEvent, now: number): InternalEvent {
  const at = (event as { at?: unknown }).at;
  return (typeof at === "number" ? event : { ...event, at: now }) as InternalEvent;
}

/**
 * A pure one-step transition. This creates and drives the same XState machine,
 * so there is no second transition table: the machine is the definition.
 */
export function applySlotEvent(
  state: SlotState,
  event: SlotEvent,
  now: number,
  options: { deadlineScale?: number } = {},
): SlotTransitionResult {
  const actor = createActor(createSlotMachine(state, options)).start();
  const before = readContext(actor.getSnapshot()).acceptedCount;
  actor.send(withEventTime(event, now));
  const snapshot = actor.getSnapshot();
  const accepted = readContext(snapshot).acceptedCount > before;
  actor.stop();
  return { state: slotState(snapshot), accepted };
}

/** The minimal actor surface `sendSlotEvent` needs. */
export interface SlotActor {
  send(event: InternalEvent): void;
  getSnapshot(): unknown;
}

/**
 * Send to a live slot actor and report whether the event was accepted. The
 * pool must learn about a refusal, not discover it by comparing snapshots.
 */
export function sendSlotEvent(actor: SlotActor, event: SlotEvent, now: number): boolean {
  const before = readContext(actor.getSnapshot()).acceptedCount;
  actor.send(withEventTime(event, now));
  return readContext(actor.getSnapshot()).acceptedCount > before;
}
