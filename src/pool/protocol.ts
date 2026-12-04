/**
 * The worker's door to the shared wire contract.
 *
 * The contract lives in `packages/protocol` so the cockpit and the worker compile
 * against one module. This file stays as the worker-side import path so existing
 * runner, Durable Object and script imports keep working.
 */
export * from "../../packages/protocol/src/index.ts";
