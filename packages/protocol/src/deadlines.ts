/**
 * The one deadline table. Nothing else in the repository carries these numbers.
 *
 * A runtime deadline is the window a slot may spend in a state before the pool's
 * alarm narrates it as `lost` (or `stopped` for a stopping slot). The dispatch
 * window is used only when a runner is actually expected: an added slot waits
 * with no deadline. The delivery windows are read by a command from the runtime
 * state it landed in, not fixed per command.
 */

/** What a slot is actually doing now. */
export type RuntimeState =
  | "awaiting-supervisor"
  | "building"
  | "holding"
  | "draining"
  | "stopping"
  | "stopped"
  | "lost";

const RUNTIME_STATES: ReadonlySet<string> = new Set<RuntimeState>([
  "awaiting-supervisor",
  "building",
  "holding",
  "draining",
  "stopping",
  "stopped",
  "lost",
]);

/** The one runtime-state guard; storage and actors both read it. */
export function isRuntimeState(value: unknown): value is RuntimeState {
  return typeof value === "string" && RUNTIME_STATES.has(value);
}

/** What the operator wants for a slot. Runner events never change it. */
export type SlotIntent = "running" | "stopped";

/**
 * `awaitingSupervisor` covers dispatch-to-runner-connect: the dispatch call
 * itself, GitHub's queue and provisioning wait, then checkout, setup and
 * `npm ci` before the runner process opens its socket (about 12 s to a
 * visible run was measured; the queue and install are the long tail that
 * flapped slots to `lost` at the old 180 s). It is the no-evidence window
 * only: while GitHub reports the run queued or starting, the pool rolls
 * this window forward instead of declaring the slot lost.
 */
export const SLOT_DEADLINES = {
  awaitingSupervisor: 600_000,
  building: 1_200_000,
  stopping: 120_000,
  draining: 600_000,
  deliveryInHolding: 120_000,
  deliveryInBuilding: 1_200_000,
} as const;

type SlotDeadlineKind = keyof typeof SLOT_DEADLINES;

const RUNTIME_DEADLINE_KIND: Partial<Record<RuntimeState, SlotDeadlineKind>> = {
  "awaiting-supervisor": "awaitingSupervisor",
  building: "building",
  stopping: "stopping",
  draining: "draining",
};

/**
 * The test-only window multiplier, identical for the machine and the published
 * window. A real window is always the default: production never sets a scale.
 */
export function normaliseDeadlineScale(value: number | undefined): number {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : 1;
}

/** A pool-configured awaiting window, or `undefined` for the table value. */
export function normaliseAwaitingMs(value: number | undefined): number | undefined {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : undefined;
}

/**
 * The window for a runtime state, or `null` when the state has no inherent one.
 * `awaiting-supervisor` answers with its dispatch window; the caller must only
 * use it when a runner is expected, because an added slot has no deadline.
 * `scale` is the test-only multiplier the machine also applies.
 */
export function runtimeDeadlineMs(
  runtime: RuntimeState,
  scale = 1,
  awaitingMs?: number,
): number | null {
  const kind = RUNTIME_DEADLINE_KIND[runtime];
  if (kind === undefined) return null;
  const window =
    kind === "awaitingSupervisor"
      ? (normaliseAwaitingMs(awaitingMs) ?? SLOT_DEADLINES.awaitingSupervisor)
      : SLOT_DEADLINES[kind];
  return window * normaliseDeadlineScale(scale);
}

/**
 * The acknowledgement window for a delivered command: the runtime state the
 * command landed in decides it. States without a specific window use the
 * holding window, which is what a command applied between work units needs.
 */
export function deliveryDeadlineMs(runtime: RuntimeState): number {
  return runtime === "building"
    ? SLOT_DEADLINES.deliveryInBuilding
    : SLOT_DEADLINES.deliveryInHolding;
}
