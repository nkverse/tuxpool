/**
 * Login only. Prints the account's real limits and the hosting-ban verdict.
 * Costs zero changes.
 */
import { startSession } from "../src/tuxler/control.ts";

const email = process.env.TUXLER_USERNAME ?? process.env.TUXLER_EMAIL;
const password = process.env.TUXLER_PASSWD ?? process.env.TUXLER_PASSWORD;
if (!email || !password) {
  console.error("missing TUXLER_USERNAME / TUXLER_PASSWD");
  process.exit(1);
}

const interesting = new Set([
  "LIMITS_INFO",
  "ACCOUNT_INFO",
  "PREMIUM_INFO",
  "RESET_INFO",
  "IP_SHARING_STATE",
  "BANNED_IP_HOSTING",
  "UNBANNED_IP_HOSTING",
]);

const session = await startSession({
  host: "server1.ipsharkk.com",
  port: 29_990,
  email,
  password,
  onFrame: (frame) => {
    if (interesting.has(frame.tag)) console.log(`<= ${frame.tag} ${frame.details.slice(0, 200)}`);
  },
});

await new Promise((resolve) => setTimeout(resolve, 12_000));
const snapshot = session.snapshot();
console.log(`\nstate=${snapshot.state} handshake=${snapshot.handshakeMs} ms clientIp=${snapshot.clientIp}`);
console.log(`frames: ${[...new Set(session.snapshot().frames)].sort().join(" ")}`);
session.stop();
process.exit(0);
