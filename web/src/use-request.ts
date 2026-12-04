/**
 * One request actor per operator action.
 *
 * The machine is the shared `createRequestMachine`; this hook only binds it to
 * the HTTP round trip and the snapshot. The browser is optimistic about its own
 * request (the button is busy the moment it is clicked) and never about slot
 * state: the machine accepts only when the snapshot carries the command the
 * server returned, refuses when that record failed, and times out when neither
 * arrives.
 */

import { useMachine } from "@xstate/react";
import { useEffect, useRef, useState } from "react";

import type { CommandRecord } from "@tuxpool/protocol";
import {
  createRequestMachine,
  requestState,
  type RequestState,
} from "@tuxpool/protocol/machines";

import { requestInspector } from "./request-inspector.ts";
import { snapshotRequestEvent } from "./request-model.ts";

const IDLE_STATE: RequestState = {
  status: "idle",
  commandId: null,
  deadlineAt: null,
  reason: null,
};

type RequestResponse =
  | { ok: true; commandId: string }
  | { ok: false; reason: string };

type DirectRequestResponse =
  | { ok: true }
  | { ok: false; reason: string };

type RequestSubmission =
  | {
      /** The HTTP response carries the server's command id; snapshot resolves it. */
      awaitsSnapshot: true;
      run: () => Promise<RequestResponse>;
    }
  | {
      /** The HTTP result is final; config saves have no snapshot command. */
      awaitsSnapshot: false;
      run: () => Promise<DirectRequestResponse>;
    };

type RequestOutcome =
  | { status: "accepted" }
  | { status: "rejected"; reason: string }
  | { status: "timed-out" };

export interface RequestController {
  state: RequestState;
  /** The server's command id, recorded when the HTTP response arrives. */
  serverId: string | null;
  isPending: boolean;
  submit: (submission: RequestSubmission) => Promise<RequestOutcome>;
  reset: () => void;
}

/** Bind one request actor to a snapshot's command log. */
export function useRequest(commands: readonly CommandRecord[] = []): RequestController {
  const [machine] = useState(() => createRequestMachine(IDLE_STATE));
  const [snapshot, send] = useMachine(machine, {
    inspect: requestInspector(),
  });
  const state = requestState(snapshot);
  const [serverId, setServerId] = useState<string | null>(null);
  const localId = useRef<string | null>(null);
  const settle = useRef<((outcome: RequestOutcome) => void) | null>(null);
  const active = useRef<Promise<RequestOutcome> | null>(null);

  // Resolve the caller's promise only when the machine reaches a terminal state.
  useEffect(() => {
    if (state.status !== "accepted" && state.status !== "rejected" && state.status !== "timed-out") {
      return;
    }
    const finish = settle.current;
    if (finish === null) return;
    settle.current = null;
    active.current = null;
    if (state.status === "accepted") {
      finish({ status: "accepted" });
    } else if (state.status === "rejected") {
      finish({
        status: "rejected",
        reason: state.reason ?? "The pool refused this action.",
      });
    } else {
      finish({ status: "timed-out" });
    }
  }, [state.status, state.reason]);

  // The snapshot is the only source of acceptance. A failed record is the
  // server's refusal, rendered with its exact reason.
  useEffect(() => {
    if (state.status !== "submitting") return;
    if (serverId === null) return;
    const commandId = localId.current;
    if (commandId === null) return;
    const record = commands.find(command => command.id === serverId);
    if (record === undefined) return;
    send(snapshotRequestEvent(record, commandId));
  }, [state.status, serverId, commands, send]);

  // A request the pool never answered must settle instead of staying pending.
  useEffect(() => {
    if (state.status !== "submitting" || state.deadlineAt === null) return;
    const remaining = Math.max(0, state.deadlineAt - Date.now()) + 25;
    const timer = setTimeout(() => send({ type: "TIMEOUT" }), remaining);
    return () => clearTimeout(timer);
  }, [state.status, state.deadlineAt, send]);

  function submit(submission: RequestSubmission): Promise<RequestOutcome> {
    if (active.current !== null) return active.current;
    localId.current = crypto.randomUUID();
    setServerId(null);
    // RESET is ignored while idle; from a terminal state it opens the next
    // request. EDIT then SUBMIT is the machine's only path into submitting.
    send({ type: "RESET" });
    send({ type: "EDIT" });
    send({ type: "SUBMIT", commandId: localId.current });

    const promise = new Promise<RequestOutcome>(resolve => {
      settle.current = resolve;
      void (async () => {
        let response: RequestResponse | DirectRequestResponse;
        try {
          response = await submission.run();
        } catch {
          response = {
            ok: false,
            reason: "Could not reach the pool; the request may not have been sent.",
          };
        }

        if (!response.ok) {
          send({ type: "REJECT", reason: response.reason });
          return;
        }
        if (!submission.awaitsSnapshot) {
          send({ type: "ACCEPT", commandId: localId.current ?? "" });
          return;
        }
        if (!("commandId" in response) || typeof response.commandId !== "string") {
          send({
            type: "REJECT",
            reason: "The pool did not return a command id for this request.",
          });
          return;
        }
        setServerId(response.commandId);
      })();
    });
    active.current = promise;
    return promise;
  }

  function reset(): void {
    settle.current = null;
    active.current = null;
    localId.current = null;
    // `serverId` stays: it is the recorded id the status line and the
    // announcement still read from the snapshot after the dialog closes.
    send({ type: "RESET" });
  }

  return {
    state,
    serverId,
    isPending: state.status === "submitting",
    submit,
    reset,
  };
}
