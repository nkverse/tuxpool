/**
 * Keeps the mirrored wire types honest.
 *
 * `./types.ts` copies five shapes from `@tuxpool/protocol` because this package
 * must compile without tuxpool's path alias. That copy is only safe if the two
 * sides are identical, so each assertion below fails to compile the moment the
 * protocol changes a field. The runtime test keeps the file from being empty.
 */
import assert from "node:assert/strict";
import test from "node:test";

import type {
  ClientMessage as RealClientMessage,
  Lease as RealLease,
  LeaseLostReason as RealLeaseLostReason,
  ServerMessage as RealServerMessage,
  TicketResponse as RealTicketResponse,
} from "@tuxpool/protocol";

import type {
  ClientMessage,
  Lease,
  LeaseLostReason,
  ServerMessage,
  TicketResponse,
} from "./types.ts";

/** True only when `A` and `B` are the same type, not merely assignable. */
type Equal<A, B> = (<T>() => T extends A ? 1 : 2) extends (<T>() => T extends B ? 1 : 2)
  ? true
  : false;

const clientMessage: Equal<ClientMessage, RealClientMessage> = true;
const serverMessage: Equal<ServerMessage, RealServerMessage> = true;
const ticketResponse: Equal<TicketResponse, RealTicketResponse> = true;
const lease: Equal<Lease, RealLease> = true;
const leaseLostReason: Equal<LeaseLostReason, RealLeaseLostReason> = true;

test("the mirrored wire types still match @tuxpool/protocol", () => {
  const checks = [clientMessage, serverMessage, ticketResponse, lease, leaseLostReason];
  assert.equal(
    checks.every((check) => check),
    true,
  );
});
