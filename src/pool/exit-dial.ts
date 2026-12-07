/**
 * The decisions behind the exit-dial spike.
 *
 * `npm run probe:exit-dial` proves, from the operator's machine, that an exit a
 * runner is holding can be dialled and that traffic through it egresses from the
 * exit's own address. The I/O is the script's; what lives here is the part worth
 * testing without the internet: which exit in a snapshot is dialable, the
 * root-first lineage it is dialled through, and whether an echoed address is
 * evidence of that exit rather than of the operator's own connection.
 */

/** One hop of the lineage, in the shape `dialThrough` consumes. */
interface ExitHop {
  host: string;
  port: number;
}

export interface DialableExit {
  /** The exit's residential egress identity, which the endpoint must echo. */
  ip: string;
  relayHost: string;
  port: number;
  /** Root first, ending at the exit's own port: what `dialThrough` dials. */
  hops: ExitHop[];
}

export type ExitSelection =
  | { kind: "selected"; exit: DialableExit }
  | { kind: "none"; reason: string };

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

interface RelayHop {
  relayHost: string;
  port: number;
}

function isHop(value: unknown): value is RelayHop {
  if (!isRecord(value)) return false;
  return (
    typeof value.relayHost === "string" &&
    value.relayHost !== "" &&
    typeof value.port === "number" &&
    Number.isInteger(value.port) &&
    value.port > 0
  );
}

function readExit(value: unknown): DialableExit | null {
  if (!isRecord(value)) return null;
  if (value.live !== true) return null;
  const { ip, relayHost, port } = value;
  if (typeof ip !== "string" || ip === "") return null;
  if (typeof relayHost !== "string" || relayHost === "") return null;
  if (typeof port !== "number" || !Number.isInteger(port) || port <= 0) return null;
  // A root has no via chain, and a record written before schema 4 has none at
  // all. Both are refused here: this probe exists to prove a chain dial.
  if (!Array.isArray(value.via) || value.via.length === 0) return null;
  if (!value.via.every(isHop)) return null;
  return {
    ip,
    relayHost,
    port,
    hops: [
      ...value.via.map((hop) => ({ host: hop.relayHost, port: hop.port })),
      { host: relayHost, port },
    ],
  };
}

/**
 * Choose one live exit that can be dialled from here.
 *
 * The shortest `via` chain wins, so the probe depends on as few held tunnels as
 * possible; ties keep snapshot order, which is the pool's own order. Every
 * refusal is a named `no-live-exit` reason so the script can say why it stopped
 * instead of opening a tunnel to nothing.
 */
export function selectDialableExit(value: unknown): ExitSelection {
  if (!isRecord(value)) {
    return { kind: "none", reason: "snapshot-invalid: the pool did not return a snapshot object" };
  }
  const exits = value.exits;
  if (!Array.isArray(exits)) {
    return { kind: "none", reason: "snapshot-invalid: snapshot.exits is not an array" };
  }
  if (exits.length === 0) {
    return { kind: "none", reason: "no-live-exit: the snapshot holds no exits" };
  }
  const live = exits.filter((exit) => isRecord(exit) && exit.live === true);
  if (live.length === 0) {
    return { kind: "none", reason: `no-live-exit: ${exits.length} exit(s), none live` };
  }
  const dialable = live
    .map(readExit)
    .filter((exit): exit is DialableExit => exit !== null)
    .sort((a, b) => a.hops.length - b.hops.length);
  const exit = dialable[0];
  if (exit === undefined) {
    return {
      kind: "none",
      reason: `no-live-exit: ${live.length} live exit(s), none carries a relay host, port and via chain`,
    };
  }
  return { kind: "selected", exit };
}

export interface EchoJudgeInput {
  /** The address the endpoint answered with, or `null` when it answered with none. */
  echoedIp: string | null;
  /** The exit's registered egress identity. */
  exitIp: string;
  /** This machine's own public address, so the probe cannot pass on a leak. */
  laptopIp: string;
}

export interface EchoVerdict {
  passed: boolean;
  reason: string | null;
}

/**
 * An echoed address is a pass only when it is the exit's and not this machine's.
 * The two refusals are kept apart: an own-address echo means the tunnel was not
 * in the path at all, which is the failure the spike exists to rule out.
 */
export function judgeEcho(input: EchoJudgeInput): EchoVerdict {
  const { echoedIp, exitIp, laptopIp } = input;
  if (echoedIp === null || echoedIp === "") {
    return { passed: false, reason: "no-address: the endpoint did not echo an address" };
  }
  if (echoedIp === laptopIp) {
    return {
      passed: false,
      reason: `own-address: the endpoint saw this machine's address ${laptopIp}`,
    };
  }
  if (echoedIp !== exitIp) {
    return {
      passed: false,
      reason: `wrong-exit: the endpoint saw ${echoedIp}, expected the exit ${exitIp}`,
    };
  }
  return { passed: true, reason: null };
}
