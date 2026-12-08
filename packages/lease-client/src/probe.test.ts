/**
 * The session probe, driven against a fake SOCKS5 Gateway and a loopback echo
 * endpoint. No network and no real Pool.
 *
 * What matters here: the probe passes only when the echo reports the Lease's
 * Exit, and each failure has its own kind so a consumer can act on it.
 */
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import net from "node:net";
import test from "node:test";
import { once } from "node:events";
import { Duplex } from "node:stream";

import { startSocksServer, type SocksServer } from "../../../src/tuxler/socks.ts";
import {
  probeLease,
  type LeaseProbeTarget,
  type ProbeEndpoint,
} from "./index.ts";

const EXIT_IP = "198.51.100.7";
const TOKEN = "lease-token-9f3c2a";

interface Echo {
  url: string;
  endpoint: ProbeEndpoint;
  close: () => Promise<void>;
}

async function startEcho(ip = EXIT_IP): Promise<Echo> {
  const server: Server = createServer((_request, response) => {
    response.setHeader("content-type", "application/json");
    response.end(JSON.stringify({ ip, success: true }));
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  assert.ok(address !== null && typeof address === "object");
  return {
    url: `http://127.0.0.1:${address.port}/`,
    endpoint: { host: "127.0.0.1", port: address.port, path: "/" },
    close: () =>
      new Promise((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
}

type GatewayMode = "ok" | "refuse" | "hang";

async function startGateway(
  target: LeaseProbeTarget,
  echo: Echo,
  mode: GatewayMode = "ok",
): Promise<SocksServer> {
  return startSocksServer({
    refusalWindowMs: 60,
    dial: async () => {
      throw new Error("an unauthenticated client must not be served");
    },
    auth: (username, password) => {
      if (username !== target.id || password !== target.password) return null;
      return async () => {
        if (mode === "refuse") throw new Error("the destination refused");
        if (mode === "hang") {
          return new Duplex({
            read() {},
            write(_chunk, _encoding, callback) {
              callback();
            },
          });
        }
        return net.connect({ host: echo.endpoint.host, port: echo.endpoint.port });
      };
    },
  });
}

function target(over: Partial<LeaseProbeTarget> = {}): LeaseProbeTarget {
  return {
    id: "lease-1",
    exitIp: EXIT_IP,
    gateway: { host: "127.0.0.1", port: 1 },
    username: "lease-1",
    password: TOKEN,
    ...over,
  };
}

async function withGateway(
  run: (context: {
    echo: Echo;
    gateway: SocksServer;
    target: LeaseProbeTarget;
    options: { endpoint: string; timeoutMs: number };
  }) => Promise<void>,
  config: { mode?: GatewayMode; echoIp?: string } = {},
): Promise<void> {
  const echo = await startEcho(config.echoIp ?? EXIT_IP);
  const root = target();
  let gateway: SocksServer | null = null;
  try {
    gateway = await startGateway(root, echo, config.mode ?? "ok");
    await run({
      echo,
      gateway,
      target: { ...root, gateway: { host: "127.0.0.1", port: gateway.port } },
      options: { endpoint: echo.url, timeoutMs: 2_000 },
    });
  } finally {
    await gateway?.close();
    await echo.close();
  }
}

test("a matching echo passes", async () => {
  await withGateway(async ({ target, options }) => {
    assert.deepEqual(await probeLease(target, options), {
      ok: true,
      observedIp: EXIT_IP,
    });
  });
});

test("a wrong username is named as such", async () => {
  await withGateway(async ({ target, options }) => {
    assert.deepEqual(await probeLease({ ...target, username: "root" }, options), {
      ok: false,
      kind: "wrong-username",
      username: "root",
    });
  });
});

test("a wrong password is a wrong password, not a wrong username", async () => {
  await withGateway(async ({ target, options }) => {
    assert.deepEqual(await probeLease({ ...target, password: "not-the-token" }, options), {
      ok: false,
      kind: "wrong-password",
    });
  });
});

test("a refused CONNECT names the destination and the SOCKS reply", async () => {
  await withGateway(
    async ({ echo, target, options }) => {
      const result = await probeLease(target, options);
      assert.equal(result.ok, false);
      if (result.ok) return;
      assert.equal(result.kind, "connect-refused");
      if (result.kind !== "connect-refused") return;
      assert.equal(result.host, echo.endpoint.host);
      assert.equal(result.port, echo.endpoint.port);
      assert.equal(result.code, 0x05);
    },
    { mode: "refuse" },
  );
});

test("a Gateway that never answers is a timeout", async () => {
  await withGateway(
    async ({ target, options }) => {
      const result = await probeLease(target, { ...options, timeoutMs: 150 });
      assert.equal(result.ok, false);
      if (result.ok) return;
      assert.equal(result.kind, "timeout");
    },
    { mode: "hang" },
  );
});

test("a different echoed address is a mismatch and keeps the address", async () => {
  await withGateway(
    async ({ target, options }) => {
      assert.deepEqual(await probeLease(target, options), {
        ok: false,
        kind: "mismatch",
        observedIp: "203.0.113.9",
        expectedIp: EXIT_IP,
      });
    },
    { echoIp: "203.0.113.9" },
  );
});

test("an https echo endpoint is refused before any connection", async () => {
  let dialled = false;
  const result = await probeLease(
    target(),
    { endpoint: "https://ipwho.is/", timeoutMs: 100 },
    () => {
      dialled = true;
      throw new Error("must not dial");
    },
  );
  assert.equal(result.ok, false);
  if (result.ok) return;
  assert.equal(result.kind, "failed");
  assert.equal(dialled, false);
});

test("an aborted probe reports an interruption", async () => {
  await withGateway(
    async ({ target, options }) => {
      const controller = new AbortController();
      const probe = probeLease(target, { ...options, signal: controller.signal });
      setTimeout(() => controller.abort(), 50);
      const result = await probe;
      assert.equal(result.ok, false);
      if (result.ok) return;
      assert.equal(result.kind, "interrupted");
    },
    { mode: "hang" },
  );
});
