/**
 * The machines subpath.
 *
 * The server and cockpit import the slot and command machines from `@tuxpool/protocol/machines`.
 * The main `@tuxpool/protocol` entry stays free of XState so the cockpit bundle
 * does not pull the runtime in before it actually renders a machine.
 */
export * from "./slot.ts";
export * from "./command.ts";
export * from "./request.ts";
