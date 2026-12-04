/**
 * The development-only bridge between `main.tsx` and the request actors.
 *
 * `@statelyai/inspect` is imported dynamically under `import.meta.env.DEV`, so
 * this module holds no import of it and the production bundle never reaches it.
 */

import type { InspectionEvent, Observer } from "xstate";

export type RequestInspector = Observer<InspectionEvent> | undefined;

let inspector: RequestInspector;

/** Set once, from the development boot path, before React renders. */
export function setRequestInspector(next: RequestInspector): void {
  inspector = next;
}

/** The observer to hand every request actor; `undefined` in production. */
export function requestInspector(): RequestInspector {
  return inspector;
}
