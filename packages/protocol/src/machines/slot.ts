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
 *
 * The spec's runtime table is read as incomplete in two places: `STOP_ACCEPTED`
 * enters `stopping` (the table lists only `StopAcked`) so an accepted stop is
 * visible before the runner acknowledges it, and `CONFIG_ADDED` /
 * `CONFIG_REMOVED` model intent and inventory for slots the table omits.
 */
import { assign, createActor, setup, type AnyStateMachine } from "xstate";

import {
  SLOT_DEADLINES,
  isRuntimeState,
  normaliseAwaitingMs,
  normaliseDeadlineScale,
  runtimeDeadlineMs,
  type RuntimeState,
  type SlotIntent,
} from "../deadlines.ts";
import type { SlotActionView } from "../index.ts";
import {
  applyMachineEvent,
  readMachineContext,
  sendMachineEvent,
  type MachineActor,
} from "./harness.ts";
import { canAckStop, canDrain, canStart, canStop } from "./slot-policy.ts";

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
  | { type: "RUN_OBSERVED"; at: number }
  | { type: "DISPATCH_FAILED"; at: number }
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
  /** The awaiting window this actor was built with; not published. */
  awaitingMs: number;
}

/** How a slot machine windows its deadlines. */
export interface SlotMachineOptions {
  /** Test-only window multiplier; production leaves it unset. */
  deadlineScale?: number;
  /** Pool-configured awaiting window; the deadline table value otherwise. */
  awaitingMs?: number;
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
    deadlineAt = at + context.awaitingMs * context.deadlineScale;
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

const slotSetup = setup({
  types: {
    context: {} as SlotContext,
    events: {} as InternalEvent,
  },
  guards: {
    running: ({ context }) => context.intent === "running",
    stoppedIntent: ({ context }) => context.intent === "stopped",
    // These call the shared policy so a published action and a machine guard
    // cannot drift. External facts are layered on by `slotActions`.
    canStart: ({ context }) => canStart(context),
    canAcceptStop: ({ context }) => canStop(context),
    canAckStop: ({ context }) => canAckStop(context),
    canDrain: ({ context }) => canDrain(context),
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
  options: SlotMachineOptions = {},
): AnyStateMachine {
  return slotSetup.createMachine({
    id: "slot",
    type: "parallel",
    context: {
      ...input,
      acceptedCount: 0,
      deadlineScale: normaliseDeadlineScale(options.deadlineScale),
      awaitingMs: normaliseAwaitingMs(options.awaitingMs) ?? SLOT_DEADLINES.awaitingSupervisor,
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
                guard: "canStart",
                target: "awaiting-supervisor",
                actions: assign(runtimeAction("awaiting-supervisor", "dispatch")),
              },
              // Positive evidence the dispatched run is queued or starting
              // rolls the dispatch window forward instead of losing the slot.
              RUN_OBSERVED: {
                guard: "running",
                target: "awaiting-supervisor",
                actions: assign(runtimeAction("awaiting-supervisor", "dispatch")),
              },
              // The dispatch never reached GitHub, so no run is coming: drop
              // the window now instead of holding it until the deadline. Only
              // defined here, so a runner that connected in the meantime (the
              // runtime has moved on to building) leaves this a no-op.
              DISPATCH_FAILED: {
                guard: "running",
                target: "lost",
                actions: assign(runtimeAction("lost", "none")),
              },
              STOP_ACCEPTED: {
                guard: "canAcceptStop",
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
                guard: "canDrain",
                target: "draining",
                actions: assign(runtimeAction("draining", "runtime")),
              },
              STOP_ACKED: {
                target: "stopping",
                actions: assign(runtimeAction("stopping", "runtime")),
              },
              STOP_ACCEPTED: {
                guard: "canAcceptStop",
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
                guard: "canDrain",
                target: "draining",
                actions: assign(runtimeAction("draining", "runtime")),
              },
              STOP_ACKED: {
                target: "stopping",
                actions: assign(runtimeAction("stopping", "runtime")),
              },
              STOP_ACCEPTED: {
                guard: "canAcceptStop",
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
              // No dispatch window: the pool has not dispatched the
              // replacement yet, so its next pass owes this slot a start.
              RUNNER_DISCONNECTED: {
                guard: "running",
                target: "awaiting-supervisor",
                actions: assign(runtimeAction("awaiting-supervisor", "none")),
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
                guard: "canStart",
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
                guard: "canStart",
                target: "awaiting-supervisor",
                actions: assign(runtimeAction("awaiting-supervisor", "dispatch")),
              },
              STOP_ACCEPTED: {
                guard: "canAcceptStop",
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
  return readMachineContext<SlotContext>(snapshot, "slot", "SlotState", (context) => {
    return (
      (context.intent === "running" || context.intent === "stopped") &&
      isRuntimeState(context.runtime) &&
      typeof context.runtimeSince === "number" &&
      (context.deadlineAt === null || typeof context.deadlineAt === "number")
    );
  });
}

/**
 * The one permission table for operator actions.
 *
 * The state-only decision is the shared policy the machine guards also use.
 * This function only layers the two external facts — a live socket and the
 * bucket's remaining allowance — on top. Rotate is the exception: it has no
 * slot transition, so its rule lives here and only here.
 */
export function slotActions(state: SlotState, facts: SlotActionFacts): SlotActionView[] {
  const { connected, allowance } = facts;

  const startEnabled = !connected && canStart(state);
  const startReason = startEnabled
    ? null
    : connected
      ? "slot is already connected"
      : state.runtime === "draining"
        ? "slot is draining"
        : state.runtime === "stopping"
          ? "slot is stopping"
          : "slot is already running";
  // "Start now" is the manual re-dispatch of a slot the supervisor already
  // wants running. Once that dispatch is waiting on the supervisor, the same
  // control is a fresh dispatch, not the start the operator just made, so it
  // says so instead of looking unchanged.
  const startLabel =
    startEnabled && state.intent === "running"
      ? state.runtime === "awaiting-supervisor"
        ? "Dispatch again"
        : "Start now"
      : "Start";

  const stopEnabled = canStop(state);
  const stopReason = stopEnabled
    ? null
    : state.runtime === "draining"
      ? "slot is draining"
      : state.runtime === "stopping"
        ? "slot is stopping"
        : "slot is already stopped";

  const drainEnabled = connected && canDrain(state);
  const drainReason = drainEnabled
    ? null
    : !connected
      ? "slot is not connected"
      : state.runtime === "draining"
        ? "slot is already draining"
        : state.runtime === "stopping"
          ? "slot is stopping"
          : "slot is not ready";

  const rotateEnabled = connected && allowance !== 0 && state.runtime !== "stopping";
  const rotateReason = rotateEnabled
    ? null
    : !connected
      ? "slot is not connected"
      : allowance === 0
        ? "no change allowance left on this bucket"
        : "slot is stopping";

  return [
    { action: "start", enabled: startEnabled, label: startLabel, reason: startReason },
    { action: "stop", enabled: stopEnabled, label: "Stop", reason: stopReason },
    { action: "drain", enabled: drainEnabled, label: "Drain", reason: drainReason },
    { action: "rotate", enabled: rotateEnabled, label: "Rotate", reason: rotateReason },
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

/** The minimal actor surface the pool needs for one slot. */
export type SlotActor = MachineActor<InternalEvent>;

/**
 * Create the live actor for one slot from its persisted state. The pool keeps
 * one per slot so every transition is sent to the same actor rather than
 * rebuilding a throwaway machine for each event.
 */
export function createSlotActor(state: SlotState, options: SlotMachineOptions = {}): SlotActor {
  return createActor(createSlotMachine(state, options)).start();
}

/**
 * A pure one-step transition. This creates and drives the same XState machine,
 * so there is no second transition table: the machine is the definition.
 */
export function applySlotEvent(
  state: SlotState,
  event: SlotEvent,
  now: number,
  options: SlotMachineOptions = {},
): SlotTransitionResult {
  return applyMachineEvent(
    () => createSlotMachine(state, options),
    readContext,
    slotState,
    event,
    now,
  );
}

/**
 * Send to a live slot actor and report whether the event was accepted. The
 * pool must learn about a refusal, not discover it by comparing snapshots.
 */
export function sendSlotEvent(actor: SlotActor, event: SlotEvent, now: number): boolean {
  return sendMachineEvent(actor, event, now, readContext);
}
