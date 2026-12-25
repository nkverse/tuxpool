/**
 * The server's door to the shared wire contract.
 *
 * The contract lives in `packages/protocol` so the cockpit and the server compile
 * against one module. This file stays as the server-side import path so existing
 * runner and script imports keep working.
 */
export * from "../../packages/protocol/src/index.ts";
