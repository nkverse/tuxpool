/**
 * The tunnel's SSH contract and its two failure signals.
 *
 * A fixture child plays OpenSSH: it prints the allocated-port line and then
 * either waits or dies. The tunnel must publish that port, never open an inbound
 * listener, and refuse a child that exits before it allocates one.
 */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import type { SpawnOptions } from "node:child_process";
import { fileURLToPath } from "node:url";
import test from "node:test";

import { openTunnel, type TunnelSpawn } from "./tunnel.ts";

const FIXTURE = fileURLToPath(new URL("./fixtures/fake-ssh.mjs", import.meta.url));

interface Fixture {
  spawn: TunnelSpawn;
  calls: string[][];
}

/** A spawn seam that runs the fixture with the same arguments ssh would get. */
function fixture(env: Record<string, string> = {}): Fixture {
  const calls: string[][] = [];
  return {
    calls,
    spawn: (_command, args, options: SpawnOptions) => {
      calls.push([...args]);
      return spawn(process.execPath, [FIXTURE, ...args], {
        ...options,
        env: { ...process.env, ...env },
      });
    },
  };
}

const base = {
  host: "relay.example.test",
  user: "operator",
  gatewayPort: 40100,
};

test("a tunnel publishes the port ssh allocated on stderr", async () => {
  const seam = fixture({ FAKE_SSH_PORT: "40221" });
  const tunnel = await openTunnel({ ...base, spawn: seam.spawn });
  try {
    assert.deepEqual(tunnel.address, { host: "127.0.0.1", port: 40221 });
    const args = seam.calls[0] ?? [];
    assert.equal(args[args.indexOf("-R") + 1], "0:127.0.0.1:40100");
    for (const option of [
      "ExitOnForwardFailure=yes",
      "BatchMode=yes",
      "StrictHostKeyChecking=accept-new",
      "ServerAliveInterval=15",
      "ServerAliveCountMax=3",
      "GatewayPorts=no",
    ]) {
      assert.ok(args.includes(option), `ssh is given ${option}`);
    }
    assert.equal(args.at(-1), "operator@relay.example.test");
  } finally {
    await tunnel.close();
  }
});

test("a key path is pinned with IdentitiesOnly so no agent key is tried", async () => {
  const seam = fixture({ FAKE_SSH_PORT: "40222" });
  const tunnel = await openTunnel({
    ...base,
    keyPath: "/home/runner/.ssh/relay",
    spawn: seam.spawn,
  });
  try {
    const args = seam.calls[0] ?? [];
    assert.equal(args[args.indexOf("-i") + 1], "/home/runner/.ssh/relay");
    assert.ok(args.includes("IdentitiesOnly=yes"));
  } finally {
    await tunnel.close();
  }
});

test("a relay port is passed to ssh, and no port leaves ssh's default", async () => {
  const seam = fixture({ FAKE_SSH_PORT: "40224" });
  const tunnel = await openTunnel({ ...base, port: 2222, spawn: seam.spawn });
  try {
    const args = seam.calls[0] ?? [];
    assert.equal(args[args.indexOf("-p") + 1], "2222");
  } finally {
    await tunnel.close();
  }
  const plain = fixture({ FAKE_SSH_PORT: "40225" });
  const defaultPort = await openTunnel({ ...base, spawn: plain.spawn });
  try {
    assert.ok(!(plain.calls[0] ?? []).includes("-p"), "no -p means ssh's own default");
  } finally {
    await defaultPort.close();
  }
});

test("the tunnel forwards outbound and opens no inbound port on the runner", async () => {
  const seam = fixture({ FAKE_SSH_PORT: "40223" });
  const tunnel = await openTunnel({ ...base, spawn: seam.spawn });
  try {
    const args = seam.calls[0] ?? [];
    assert.ok(args.includes("-R"), "the relay port is a reverse forward");
    assert.ok(!args.includes("-L"), "no local forward listens on the runner");
    assert.ok(!args.includes("-D"), "no dynamic forward listens on the runner");
    assert.ok(!args.includes("-g"), "the relay does not expose the port publicly");
  } finally {
    await tunnel.close();
  }
});

test("a tunnel reports its exit when the process dies", async () => {
  const seam = fixture({ FAKE_SSH_PORT: "40224", FAKE_SSH_EXIT_AFTER_MS: "50" });
  const tunnel = await openTunnel({ ...base, spawn: seam.spawn });
  await tunnel.exited;
  assert.deepEqual(tunnel.address, { host: "127.0.0.1", port: 40224 });
  await tunnel.close();
});

test("a tunnel that exits before allocating a port is refused", async () => {
  const seam = fixture({ FAKE_SSH_SILENT: "1", FAKE_SSH_EXIT_AFTER_MS: "10" });
  await assert.rejects(openTunnel({ ...base, spawn: seam.spawn }), /before allocating/);
});

test("relay mode binds loopback, asks for the route port and carries the admin forward", async () => {
  const seam = fixture({ FAKE_SSH_SILENT: "1" });
  const tunnel = await openTunnel({
    ...base,
    bindHost: "127.0.0.1",
    requestedPort: 39100,
    adminPort: 8787,
    localAdminPort: 18787,
    acceptTimeoutMs: 20,
    spawn: seam.spawn,
  });
  try {
    const args = seam.calls[0] ?? [];
    assert.equal(
      args[args.indexOf("-R") + 1],
      "127.0.0.1:39100:127.0.0.1:40100",
      "the relay port is requested on the relay's loopback",
    );
    assert.equal(
      args[args.indexOf("-L") + 1],
      "127.0.0.1:18787:127.0.0.1:8787",
      "the admin listener is reached over a loopback local forward",
    );
    assert.ok(args.includes("GatewayPorts=no"), "the relay does not open the port publicly");
    assert.ok(args.includes("ExitOnForwardFailure=yes"), "a refused forward ends the child");
    assert.deepEqual(tunnel.address, { host: "127.0.0.1", port: 39100 });
  } finally {
    await tunnel.close();
  }
});

test("relay mode with no requested port still names the loopback bind", async () => {
  const seam = fixture({ FAKE_SSH_PORT: "39200" });
  const tunnel = await openTunnel({
    ...base,
    bindHost: "127.0.0.1",
    requestedPort: 0,
    spawn: seam.spawn,
  });
  try {
    const args = seam.calls[0] ?? [];
    assert.equal(args[args.indexOf("-R") + 1], "127.0.0.1:0:127.0.0.1:40100");
    assert.ok(!args.includes("-L"), "no admin forward without an admin port");
    assert.deepEqual(tunnel.address, { host: "127.0.0.1", port: 39200 });
  } finally {
    await tunnel.close();
  }
});

test("a requested port that ssh does not report is accepted once the child stays up", async () => {
  const seam = fixture({ FAKE_SSH_SILENT: "1" });
  const tunnel = await openTunnel({
    ...base,
    bindHost: "127.0.0.1",
    requestedPort: 39300,
    acceptTimeoutMs: 10,
    spawn: seam.spawn,
  });
  try {
    assert.deepEqual(tunnel.address, { host: "127.0.0.1", port: 39300 });
  } finally {
    await tunnel.close();
  }
});

test("a silent fixture child stays alive like ssh until it is killed", async () => {
  const child = spawn(
    process.execPath,
    [FIXTURE, "-N", "-R", "127.0.0.1:39500:127.0.0.1:40100"],
    {
      env: { ...process.env, FAKE_SSH_SILENT: "1", FAKE_SSH_EXIT_AFTER_MS: "0" },
      stdio: ["ignore", "ignore", "pipe"],
    },
  );
  let exited = false;
  const closed = new Promise<number | null>((resolve) => {
    child.once("close", (code) => {
      exited = true;
      resolve(code);
    });
  });
  try {
    await new Promise((resolve) => setTimeout(resolve, 60));
    assert.equal(exited, false, "the silent child outlives the accept window");
  } finally {
    child.kill("SIGTERM");
  }
  assert.equal(await closed, 0);
});

test("a child that exits before accepting the requested port is refused", async () => {
  const seam = fixture({ FAKE_SSH_SILENT: "1", FAKE_SSH_EXIT_AFTER_MS: "5" });
  await assert.rejects(
    openTunnel({
      ...base,
      bindHost: "127.0.0.1",
      requestedPort: 39400,
      // The fake child exits after 5 ms in another process. A short accept
      // window lost that race under full-suite load and the tunnel resolved,
      // so give the exit event a wide margin; the rejection still comes from
      // the exit, not the timeout.
      acceptTimeoutMs: 1000,
      spawn: seam.spawn,
    }),
    /before accepting/,
  );
});

test("blank relay config opens no tunnel", async () => {
  const seam = fixture();
  await assert.rejects(
    openTunnel({ ...base, host: " ", user: "", spawn: seam.spawn }),
    /relay host and user/,
  );
  assert.equal(seam.calls.length, 0, "no ssh process is started");
});
