/**
 * The plumbing every machine shares: read a context, stamp an event time, and
 * drive one actor step while reporting whether the event was accepted.
 *
 * The state validators stay in each machine module: this harness knows how to
 * unwrap a snapshot, but only the slot, command and request modules know what a
 * valid state for their machine looks like.
 */
import { createActor, type AnyStateMachine } from "xstate";

/** The minimal actor surface the `send*Event` wrappers need. */
export interface MachineActor<Event> {
  send(event: Event): void;
  getSnapshot(): unknown;
  stop(): void;
}

/** An event carrying a deterministic time, so the pure surface needs no clock. */
export interface TimedEvent {
  type: string;
  at?: number;
}

/**
 * Unwrap an actor snapshot (or a persisted state) and validate its context.
 * `isValid` is machine-specific and is not hidden by this helper.
 */
export function readMachineContext<Context extends { acceptedCount: number }>(
  snapshot: unknown,
  noun: string,
  stateName: string,
  isValid: (context: Record<string, unknown>) => boolean,
): Context {
  if (typeof snapshot !== "object" || snapshot === null) {
    throw new TypeError(`a ${noun} snapshot must be an object`);
  }
  const candidate = snapshot as { context?: unknown };
  const context = candidate.context ?? snapshot;
  if (typeof context !== "object" || context === null) {
    throw new TypeError(`a ${noun} snapshot must carry a context`);
  }
  if (!isValid(context as Record<string, unknown>)) {
    throw new TypeError(`a ${noun} snapshot does not carry a valid ${stateName}`);
  }
  return context as Context;
}

/** Add the caller's clock to an event that did not carry an explicit time. */
function withEventTime<Event extends TimedEvent>(event: Event, now: number): Event {
  const at = (event as TimedEvent).at;
  return (typeof at === "number" ? event : { ...event, at: now }) as Event;
}

/**
 * A pure one-step transition. The caller supplies the machine factory, the
 * context reader and the public-state reader, so there is no second transition
 * table anywhere: the machine is the definition.
 */
export function applyMachineEvent<State, Event extends TimedEvent, Context extends {
  acceptedCount: number;
}>(
  machine: () => AnyStateMachine,
  readContext: (snapshot: unknown) => Context,
  readState: (snapshot: unknown) => State,
  event: Event,
  now: number,
): { state: State; accepted: boolean } {
  const actor = createActor(machine()).start();
  const before = readContext(actor.getSnapshot()).acceptedCount;
  actor.send(withEventTime(event, now) as never);
  const snapshot = actor.getSnapshot();
  const didAccept = readContext(snapshot).acceptedCount > before;
  actor.stop();
  return { state: readState(snapshot), accepted: didAccept };
}

/**
 * Send to a live actor and report whether the event was accepted. The pool must
 * learn about a refusal, not discover it by comparing snapshots.
 */
export function sendMachineEvent<
  Event extends TimedEvent,
  Context extends { acceptedCount: number },
>(
  actor: MachineActor<Event>,
  event: Event,
  now: number,
  readContext: (snapshot: unknown) => Context,
): boolean {
  const before = readContext(actor.getSnapshot()).acceptedCount;
  actor.send(withEventTime(event, now));
  return readContext(actor.getSnapshot()).acceptedCount > before;
}
