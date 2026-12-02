/**
 * The extension's data plane: `ext_api.php` + a direct SOCKS5 endpoint.
 *
 * This is the path the shipped extension uses when the native app is absent, and
 * the only route that can create a fresh bucket without nesting a relay control
 * session (which the relay refuses two hops deep).
 *
 * Prints response keys and endpoints only; never a credential.
 */
import { createHash } from "node:crypto";
import net from "node:net";
import { once } from "node:events";

const email = process.env.TUXLER_USERNAME ?? process.env.TUXLER_EMAIL;
const password = process.env.TUXLER_PASSWD ?? process.env.TUXLER_PASSWORD;
if (!email || !password) {
  console.error("missing TUXLER_USERNAME / TUXLER_PASSWD");
  process.exit(1);
}

const sha1 = createHash("sha1").update(password).digest("hex");
const base = "https://api.tuxler.com/ext_api.php";

function keys(value: unknown, depth = 0): string {
  if (value === null || typeof value !== "object") return "";
  const pad = "  ".repeat(depth);
  return Object.entries(value as Record<string, unknown>)
    .map(([key, child]) => {
      const shape = Array.isArray(child)
        ? `array(${child.length})`
        : child === null
          ? "null"
          : typeof child === "object"
            ? `object{${keys(child, depth + 1)}}`
            : typeof child;
      return `${pad}${key}: ${shape}`;
    })
    .join("\n");
}

async function call(action: string, extra = ""): Promise<unknown> {
  const url = `${base}?action=${action}&username=${encodeURIComponent(email!)}&password=${sha1}${extra}`;
  const response = await fetch(url, { headers: { "user-agent": "tuxpool-probe" } });
  const text = await response.text();
  console.log(`\n${action}: HTTP ${response.status} ${text.length}B`);
  try {
    const json = JSON.parse(text) as Record<string, unknown>;
    console.log(keys(json));
    if (typeof json.status === "string") console.log(`status: ${json.status}`);
    if (typeof json.error === "string") console.log(`error: ${json.error}`);
    return json;
  } catch {
    console.log(`non-JSON: ${text.slice(0, 200)}`);
    return null;
  }
}

const login = (await call("LOGIN")) as Record<string, unknown> | null;
if (login === null) process.exit(1);
const startup = (await call("STARTUP_DATA")) as Record<string, unknown> | null;
if (startup !== null) {
  const data = startup.data as Record<string, unknown> | undefined;
  const servers = data?.servers;
  if (Array.isArray(servers)) {
    const codes = new Set(
      servers
        .map((entry) => (entry as { country_code?: string }).country_code)
        .filter((code): code is string => typeof code === "string"),
    );
    console.log(`server entries: ${servers.length}, distinct country codes: ${codes.size}`);
  }
  const user = (data?.user ?? startup.user) as Record<string, unknown> | undefined;
  if (user) console.log(`user: ${keys(user)}`);
}

const fresh = (await call("GET_NEW_SERVER", "&country_code=US")) as Record<string, unknown> | null;
const data = (fresh?.data ?? fresh) as Record<string, unknown> | undefined;
const hostname = typeof data?.hostname === "string" ? data.hostname : undefined;
const port = typeof data?.port === "number" ? data.port : Number(data?.port);
if (hostname && Number.isFinite(port)) {
  console.log(`\nexit endpoint: ${hostname}:${port}`);
  await testSocks(hostname, port);
} else {
  console.log("\nno hostname/port in the reply");
}

async function testSocks(host: string, socksPort: number) {
  const socket = net.connect({ host, port: socksPort });
  socket.setNoDelay(true);
  await Promise.race([
    once(socket, "connect"),
    new Promise((_r, reject) => setTimeout(() => reject(new Error("socks connect timeout")), 8_000)),
  ]);

  const read = async (n: number): Promise<Buffer> => {
    const chunks: Buffer[] = [];
    let have = 0;
    while (have < n) {
      const [chunk] = (await once(socket, "data")) as [Buffer];
      chunks.push(chunk);
      have += chunk.length;
    }
    return Buffer.concat(chunks);
  };

  socket.write(Buffer.from([0x05, 0x01, 0x00]));
  const greeting = await read(2);
  console.log(`socks greeting: ${greeting.toString("hex")} (method ${greeting[1] === 0 ? "no-auth" : greeting[1]})`);
  if (greeting[1] !== 0x00) {
    console.log("socks requires auth; not handled by this probe");
    socket.destroy();
    return;
  }

  const domain = Buffer.from("api.ipify.org", "latin1");
  const request = Buffer.concat([
    Buffer.from([0x05, 0x01, 0x00, 0x03, domain.length]),
    domain,
    Buffer.from([0x00, 0x50]),
  ]);
  socket.write(request);
  const reply = await read(10);
  console.log(`socks reply: ${reply.subarray(0, 4).toString("hex")} (rep ${reply[1]})`);
  if (reply[1] !== 0x00) {
    socket.destroy();
    return;
  }

  socket.write(
    "GET / HTTP/1.1\r\nHost: api.ipify.org\r\nUser-Agent: tuxpool-probe\r\nConnection: close\r\n\r\n",
  );
  const chunks: Buffer[] = [];
  for await (const chunk of socket as AsyncIterable<Buffer>) chunks.push(chunk);
  const body = Buffer.concat(chunks).toString("utf8");
  console.log(`through exit -> ${body.slice(body.indexOf("\r\n\r\n") + 4).trim()}`);
}

process.exit(0);
