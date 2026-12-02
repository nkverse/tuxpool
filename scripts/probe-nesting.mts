/**
 * Why does a two-hop control session die?
 *
 *   npm run probe:nesting
 *
 * Separates two explanations:
 *   A. the relay closes a control connection that arrives from an exit host, or
 *   B. the second-hop header is layered wrong (the relay decodes XOR and forwards
 *      plaintext, so stacking a second XOR corrupts the inner header).
 *
 * Tests both layering modes against the live relay and prints the exact stage that
 * fails. Costs at most 2 root-bucket changes.
 */
import net from "node:net";
import { once } from "node:events";
import type { Duplex } from "node:stream";

import { startSession } from "../src/tuxler/control.ts";
import { XorSocket, tunneledTransport } from "../src/tuxler/transport.ts";

const email = process.env.TUXLER_USERNAME ?? process.env.TUXLER_EMAIL;
const password = process.env.TUXLER_PASSWD ?? process.env.TUXLER_PASSWORD;
if (!email || !password) {
  console.error("missing TUXLER_USERNAME / TUXLER_PASSWD");
  process.exit(1);
}

const host = "server1.ipsharkk.com";
interface ExitRef {
  host: string;
  port: number;
}

/**
 * `stack` — one XOR layer per hop (what the tree does today).
 * `flat`  — one XOR layer total, every hop's header written through it.
 */
async function dialMode(exits: ExitRef[], target: ExitRef, mode: "stack" | "flat"): Promise<Duplex> {
  const first = exits[0]!;
  const raw = net.connect({ host: first.host, port: first.port });
  raw.setNoDelay(true);
  await once(raw, "connect");

  const base = new XorSocket(raw);
  const hops = [...exits.slice(1), target];

  if (mode === "flat") {
    for (const hop of hops) {
      base.write(Buffer.from(`<h>${hop.host}<p>${hop.port}</p></h>`, "latin1"));
    }
    return base;
  }

  let stream: Duplex = base;
  for (let index = 0; index < hops.length; index += 1) {
    const hop = hops[index]!;
    stream.write(Buffer.from(`<h>${hop.host}<p>${hop.port}</p></h>`, "latin1"));
    if (index < hops.length - 1) stream = new XorSocket(stream);
  }
  return stream;
}

function describe(error: unknown): string {
  if (error instanceof Error) return `${error.name}: ${error.message}`;
  return String(error);
}

console.log("1. root exit");
const root = await startSession({ host, port: 29_990, email, password });
const rootChange = await root.requestChange({ country: "US", city: "any", nearby: false }, 30_000);
if (rootChange.kind !== "changed") {
  console.log(`   root refused: ${rootChange.kind}:${rootChange.tag} — out of budget, stop here`);
  root.stop();
  process.exit(2);
}
const rootExit: ExitRef = { host: root.snapshot().host, port: rootChange.port };
console.log(`   ok ${rootChange.ip} -> ${rootExit.host}:${rootExit.port}`);

console.log("2. one-hop child (control through the root exit)");
let child;
try {
  child = await startSession({
    host,
    port: 29_990,
    email,
    password,
    transport: tunneledTransport((target) => dialMode([rootExit], target, "stack")),
  });
  console.log(`   ok host=${child.snapshot().host}`);
} catch (error) {
  console.log(`   1-hop FAILED ${describe(error)} — nesting is blocked even one hop; not a layering bug`);
  root.stop();
  process.exit(3);
}

const childChange = await child.requestChange({ country: "US", city: "any", nearby: false }, 30_000);
if (childChange.kind !== "changed") {
  console.log(`   child change refused: ${childChange.kind}:${childChange.tag}`);
  root.stop();
  child.stop();
  process.exit(4);
}
const childExit: ExitRef = { host: child.snapshot().host, port: childChange.port };
console.log(`   ok ${childChange.ip} -> ${childExit.host}:${childExit.port}`);

for (const mode of ["stack", "flat"] as const) {
  console.log(`\n3. two-hop grandchild, ${mode} layering`);
  const frames: string[] = [];
  try {
    const grandchild = await startSession({
      host,
      port: 29_990,
      email,
      password,
      transport: tunneledTransport((target) => dialMode([rootExit, childExit], target, mode)),
      onFrame: (frame) => frames.push(frame.tag),
    });
    console.log(`   ok host=${grandchild.snapshot().host} frames=${[...new Set(frames)].join(",")}`);
    grandchild.stop();
    console.log(`   VERDICT(${mode}): two-hop control works with ${mode} layering`);
  } catch (error) {
    console.log(`   FAILED ${describe(error)}`);
    console.log(`   frames seen: ${[...new Set(frames)].join(",") || "(none)"}`);
  }
}

root.stop();
child.stop();
process.exit(0);
