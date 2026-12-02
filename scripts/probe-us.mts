/**
 * US yield inside a child bucket.
 *
 *   npm run probe:us -- --attempts 10 --pacing 5000
 *
 * Costs ONE home change (the parent exit). The child's changes are metered on its
 * own egress IP. Reports success rate, distinct IPs, duplicates and latency.
 */
import { startSession } from "../src/tuxler/control.ts";
import { tunneledTransport } from "../src/tuxler/transport.ts";
import { dialThrough } from "../src/tree.ts";

function arg(name: string, fallback: string): string {
  const index = process.argv.indexOf(name);
  return index === -1 ? fallback : (process.argv[index + 1] ?? fallback);
}

const email = process.env.TUXLER_USERNAME ?? process.env.TUXLER_EMAIL;
const password = process.env.TUXLER_PASSWD ?? process.env.TUXLER_PASSWORD;
if (!email || !password) {
  console.error("missing TUXLER_USERNAME / TUXLER_PASSWD");
  process.exit(1);
}

const relayHost = "server1.ipsharkk.com";
const attempts = Number(arg("--attempts", "10"));
const pacingMs = Number(arg("--pacing", "5000"));
const country = arg("--country", "US");
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

const root = await startSession({ host: relayHost, port: 29_990, email, password });
const rootChange = await root.requestChange({ country, city: "any", nearby: false }, 30_000);
if (rootChange.kind !== "changed") {
  console.error(`root change refused: ${rootChange.kind}`);
  root.stop();
  process.exit(1);
}
console.log(`root exit ${rootChange.ip}:${rootChange.port} (1 home change)`);

const child = await startSession({
  host: relayHost,
  port: 29_990,
  email,
  password,
  transport: tunneledTransport((target) =>
    dialThrough([{ host: relayHost, port: rootChange.port }], target),
  ),
});
await sleep(3_000);

const ips: string[] = [];
let ok = 0;
let duplicates = 0;
const latencies: number[] = [];

for (let index = 0; index < attempts; index += 1) {
  if (index > 0) await sleep(pacingMs);
  const started = Date.now();
  try {
    const change = await child.requestChange({ country, city: "any", nearby: false }, 30_000);
    if (change.kind !== "changed") {
      console.log(`  ${index + 1}. ${change.kind}:${change.tag}`);
      break;
    }
    ok += 1;
    if (ips.includes(change.ip)) duplicates += 1;
    ips.push(change.ip);
    latencies.push(Date.now() - started);
    console.log(`  ${index + 1}. ${change.ip} ${change.location.country}/${change.location.city ?? "?"} ${Date.now() - started} ms`);
  } catch (error) {
    console.log(`  ${index + 1}. FAILED ${(error as Error).message}`);
    break;
  }
}

const sorted = [...latencies].sort((a, b) => a - b);
console.log(
  `\n${ok}/${attempts} ok, ${new Set(ips).size} distinct, ${duplicates} duplicate(s), ` +
    `median ${sorted[Math.floor(sorted.length / 2)] ?? "?"} ms`,
);

root.stop();
child.stop();
process.exit(0);
