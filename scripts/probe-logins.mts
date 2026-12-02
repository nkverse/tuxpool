/**
 * How many concurrent sessions will one account hold?
 *
 * A login spends no change, so this is free. It opens N sessions at once and
 * reports which ones logged in, which is the `IP_NOT_CHANGED_MULTI_LOGIN` ceiling
 * that decides whether depth 3 is possible at all.
 *
 *   npm run probe:logins -- --n 10
 */
import { startSession } from "../src/tuxler/control.ts";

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

const total = Number(arg("--n", "10"));
const host = "server1.ipsharkk.com";

console.log(`opening ${total} concurrent sessions (0 changes)`);

const sessions = await Promise.allSettled(
  Array.from({ length: total }, async (_, index) => {
    const started = Date.now();
    const session = await startSession({ host, port: 29_990, email, password });
    return { index, session, ms: Date.now() - started };
  }),
);

let ok = 0;
const failures: string[] = [];
for (const [index, result] of sessions.entries()) {
  if (result.status === "fulfilled") {
    ok += 1;
    console.log(`  ${index + 1}. ok  ${result.value.ms} ms  host=${result.value.session.snapshot().host}`);
  } else {
    const message = result.reason instanceof Error ? result.reason.message : String(result.reason);
    failures.push(message);
    console.log(`  ${index + 1}. FAIL ${message}`);
  }
}

console.log(`\n${ok}/${total} concurrent sessions accepted`);
if (failures.length > 0) {
  const counts = new Map<string, number>();
  for (const message of failures) counts.set(message, (counts.get(message) ?? 0) + 1);
  console.log(`failure shapes: ${[...counts.entries()].map(([m, n]) => `${n}x ${m}`).join("; ")}`);
}

for (const result of sessions) {
  if (result.status === "fulfilled") result.value.session.stop();
}
process.exit(0);
