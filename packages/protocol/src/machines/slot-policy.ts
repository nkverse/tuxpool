/**
 * The one definition of which slot actions the model accepts.
 *
 * The machine guards and the published action list both call these predicates,
 * so a refusal can never mean two different things. Every predicate is
 * state-only: external facts such as a live socket and a bucket allowance are
 * layered on by `slotActions`, never folded into the model itself.
 *
 * `canRotate` deliberately lives in `slotActions` instead: rotate has no slot
 * transition (the command is delivered to the runner and the runtime changes
 * only through the runner's next report), so there is no machine guard for it
 * to share.
 */
import type { SlotState } from "./slot.ts";

/** `START_ACCEPTED` is legal while no runner can be occupying the slot. */
export function canStart(state: SlotState): boolean {
  return (
    state.runtime === "stopped" ||
    state.runtime === "lost" ||
    state.runtime === "awaiting-supervisor"
  );
}

/** `STOP_ACCEPTED` requires running intent and a runtime that can still stop. */
export function canStop(state: SlotState): boolean {
  return (
    state.intent === "running" &&
    (state.runtime === "awaiting-supervisor" ||
      state.runtime === "building" ||
      state.runtime === "holding" ||
      state.runtime === "lost")
  );
}

/** `DRAIN_ACKED` requires running intent and an attached, busy runtime. */
export function canDrain(state: SlotState): boolean {
  return (
    state.intent === "running" &&
    (state.runtime === "building" || state.runtime === "holding")
  );
}

/** `STOP_ACKED` may settle a runner that is still attached to a live runtime. */
export function canAckStop(state: SlotState): boolean {
  return (
    state.runtime === "awaiting-supervisor" ||
    state.runtime === "building" ||
    state.runtime === "holding"
  );
}
