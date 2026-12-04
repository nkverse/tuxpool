/**
 * The published runtime presentation: one label and one tone per runtime state.
 *
 * The cockpit renders exactly these values. Keeping the map here, beside the
 * machine and the wire types, means the server and the browser cannot disagree
 * about what a state is called or how it reads.
 */
import type { RuntimeState } from "./deadlines.ts";
import type { SlotTone } from "./index.ts";

export interface RuntimePresentation {
  label: string;
  tone: SlotTone;
}

const PRESENTATION: Record<RuntimeState, RuntimePresentation> = {
  "awaiting-supervisor": { label: "waiting for supervisor", tone: "warning" },
  building: { label: "building", tone: "warning" },
  holding: { label: "holding", tone: "success" },
  draining: { label: "draining", tone: "warning" },
  stopping: { label: "stopping", tone: "neutral" },
  stopped: { label: "stopped", tone: "neutral" },
  lost: { label: "lost", tone: "error" },
};

/** The one map from a runtime state to the words and tone the cockpit shows. */
export function runtimePresentation(runtime: RuntimeState): RuntimePresentation {
  return PRESENTATION[runtime];
}
