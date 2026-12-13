/**
 * The Slot's published route.
 *
 * A real fixture child plays OpenSSH; a fake fetch plays the relay's admin
 * listener. The publisher must register the allocated loopback port before it
 * reports the stable endpoint, keep the endpoint across a reconnect, refresh the
 * route on each heartbeat and stop reporting once the route deadline has passed.
 * Local mode is the old tunnel, with no registration at all.
 */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import type { ChildProcess, SpawnOptions } from "node:child_process";
import { fileURLToPath } from "node:url";
import test from "node:test";

import type { GatewayAddress } from "./pool/protocol.ts";
import { startPublisher, type PublishOptions } from "./tunnel-publish.ts";
import type { TunnelSpawn } from "./tunnel.ts";

const FIXTURE = fileURLToPath(new URL("./fixtures/fake-ssh.mjs", import.meta.url));

const STABLE: GatewayAddress = { host: "relay.internal", port: 1080 };

const base = {
  gatewayPort: 40100,
  slot: "slot-3",
  stable: STABLE,
  token: "route-token",
  tunnel: { host: "relay.example.test", user: "operator" },
};

interface SshSeam {
  spawn: TunnelSpawn;
  calls: string[][];
  children: ChildProcess[];
}

/** A spawn seam with a per-call fixture environment, so a reconnect is scripted. */
function fakeSsh(plan: (call: number) => Record<string, string>): SshSeam {
  const calls: string[][] = [];
  const children: ChildProcess[] = [];
  return {
    calls,
    children,
    spawn: (_command, args, options: SpawnOptions) => {
      const env = plan(calls.length);
      calls.push([...args]);
      const child = spawn(process.execPath, [FIXTURE, ...args], {
        ...options,
        env: { ...process.env, ...env },
      });
      children.push(child);
      return child;
    },
  };
}

interface RouteCall {
  url: string;
  init: RequestInit | undefined;
}

interface NetSeam {
  fetch: typeof fetch;
  calls: RouteCall[];
}

/** A fake admin listener: the plan decides each answer, in call order. */
function fakeNet(plan: (call: number) => "ok" | "fail"): NetSeam {
  const calls: RouteCall[] = [];
  const impl = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const index = calls.length;
    calls.push({ url: String(input), init });
    return new Response("{}", { status: plan(index) === "ok" ? 200 : 503 });
  };
  return { calls, fetch: impl as typeof fetch };
}

function body(call: RouteCall): { slot: string; port: number } {
  return JSON.parse(String(call.init?.body)) as { slot: string; port: number };
}

function reversePort(args: string[]): number {
  const value = args[args.indexOf("-R") + 1] ?? "";
  const parts = value.split(":");
  return Number(parts[parts.length - 3]);
}

async function until(check: () => boolean, label: string, timeoutMs = 3_000): Promise<void> {
  const start = Date.now();
  while (!check()) {
    if (Date.now() - start > timeoutMs) throw new Error(`timed out waiting for ${label}`);
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

/** The publisher knobs that make a script deterministic. */
function quiet(knobs: Partial<PublishOptions> = {}): Partial<PublishOptions> {
  return {
    sleep: async () => {},
    random: () => 0,
    pickLocalPort: async () => 18787,
    acceptTimeoutMs: 20,
    log: () => {},
    ...knobs,
  };
}

test("a route is registered before the stable endpoint is reported", async () => {
  const ssh = fakeSsh(() => ({ FAKE_SSH_EXIT_AFTER_MS: "5000" }));
  const net = fakeNet(() => "ok");
  const seen: (GatewayAddress | null)[] = [];
  const publisher = await startPublisher({
    ...base,
    ...quiet({ onChange: (gateway) => seen.push(gateway) }),
    tunnel: { ...base.tunnel, requestedPort: 39100, spawn: ssh.spawn },
    fetch: net.fetch,
  });
  try {
    await until(() => publisher.gateway() !== null, "the route to register");
    assert.deepEqual(publisher.gateway(), STABLE, "the report carries the stable endpoint");
    assert.deepEqual(seen.at(-1), STABLE);
    assert.equal(net.calls.length, 1);
    const call = net.calls[0]!;
    assert.equal(call.url, "http://127.0.0.1:18787/v1/route", "the admin is reached over -L");
    assert.equal(
      (call.init?.headers as Record<string, string>)?.authorization,
      "Bearer route-token",
      "the route token is the bearer",
    );
    assert.deepEqual(body(call), { slot: "slot-3", port: 39100 });
    const args = ssh.calls[0]!;
    assert.equal(args[args.indexOf("-R") + 1], "127.0.0.1:39100:127.0.0.1:40100");
    assert.equal(args[args.indexOf("-L") + 1], "127.0.0.1:18787:127.0.0.1:8787");
  } finally {
    await publisher.stop();
  }
});

test("a refused registration reports no endpoint and retries another route port", async () => {
  const ssh = fakeSsh(() => ({ FAKE_SSH_EXIT_AFTER_MS: "5000" }));
  const net = fakeNet((call) => (call === 0 ? "fail" : "ok"));
  const seen: (GatewayAddress | null)[] = [];
  const publisher = await startPublisher({
    ...base,
    ...quiet({ onChange: (gateway) => seen.push(gateway) }),
    tunnel: { ...base.tunnel, requestedPort: 39100, spawn: ssh.spawn },
    fetch: net.fetch,
  });
  try {
    await until(() => publisher.gateway() !== null, "the second registration");
    assert.equal(net.calls.length, 2);
    assert.deepEqual(
      net.calls.map((call) => body(call).port),
      [39100, 39101],
      "a refused route is retried on the next port in the range",
    );
    assert.deepEqual(
      seen.filter((gateway) => gateway !== null),
      [STABLE],
      "the endpoint is reported once, after the registration succeeds",
    );
    assert.equal(ssh.calls.length, 2, "the refused forward is closed and reopened");
  } finally {
    await publisher.stop();
  }
});

test("a first fetch failure does not close a healthy tunnel; the registration is retried", async () => {
  const ssh = fakeSsh(() => ({ FAKE_SSH_EXIT_AFTER_MS: "5000" }));
  const logs: string[] = [];
  const calls: RouteCall[] = [];
  const failTwice = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const index = calls.length;
    calls.push({ url: String(input), init });
    if (index < 2) {
      throw new TypeError("fetch failed", {
        cause: new Error("connect ECONNREFUSED 127.0.0.1:18787"),
      });
    }
    return new Response("{}", { status: 200 });
  };
  const publisher = await startPublisher({
    ...base,
    ...quiet({ log: (line) => logs.push(line) }),
    tunnel: { ...base.tunnel, requestedPort: 39100, spawn: ssh.spawn },
    fetch: failTwice as typeof fetch,
  });
  try {
    await until(() => publisher.gateway() !== null, "the retried registration");
    assert.equal(calls.length, 3, "the failed fetch is retried in place");
    assert.equal(
      ssh.calls.length,
      1,
      "a first fetch failure never closes and reopens the healthy ssh child",
    );
    assert.deepEqual(publisher.gateway(), STABLE);
    assert.ok(
      logs.some((line) => line.includes("registration failed") && line.includes("cause:")),
      "the fetch failure cause is logged",
    );
  } finally {
    await publisher.stop();
  }
});

test("a child that exits during the registration retry is reported as a tunnel failure", async () => {
  const logs: string[] = [];
  const seen: (GatewayAddress | null)[] = [];
  const ssh = fakeSsh(() => ({ FAKE_SSH_EXIT_AFTER_MS: "80" }));
  const net = fakeNet(() => "fail");
  const publisher = await startPublisher({
    ...base,
    ...quiet({
      acceptTimeoutMs: 10,
      sleep: (ms) => new Promise((resolve) => setTimeout(resolve, Math.min(ms, 5))),
      log: (line) => logs.push(line),
      onChange: (gateway) => seen.push(gateway),
    }),
    tunnel: { ...base.tunnel, requestedPort: 39100, spawn: ssh.spawn },
    fetch: net.fetch,
  });
  try {
    await until(
      () => logs.some((line) => line.includes("the route was not registered")),
      "the tunnel failure",
    );
    assert.equal(publisher.gateway(), null, "a dead child reports no endpoint");
    assert.ok(
      seen.every((gateway) => gateway === null),
      "the endpoint is never reported on a child that has gone",
    );
  } finally {
    await publisher.stop();
  }
});

test("a reconnect replaces the route and keeps the reported endpoint", async () => {
  const ssh = fakeSsh((call) =>
    call === 0
      ? { FAKE_SSH_EXIT_AFTER_MS: "40" }
      : { FAKE_SSH_EXIT_AFTER_MS: "5000" },
  );
  const net = fakeNet(() => "ok");
  const reported: GatewayAddress[] = [];
  const publisher = await startPublisher({
    ...base,
    ...quiet({
      onChange: (gateway) => {
        if (gateway !== null) reported.push(gateway);
      },
    }),
    tunnel: { ...base.tunnel, requestedPort: 39100, spawn: ssh.spawn },
    fetch: net.fetch,
  });
  try {
    await until(() => publisher.gateway() !== null, "the first route");
    await until(() => net.calls.length >= 2, "the replacement route");
    const ports = net.calls.map((call) => body(call).port);
    assert.notEqual(ports[0], ports[1], "the replacement allocates a different port");
    assert.deepEqual(publisher.gateway(), STABLE, "the reported endpoint did not move");
    assert.ok(
      reported.every((gateway) => gateway.host === STABLE.host && gateway.port === STABLE.port),
      "every report named the stable endpoint, never a route port",
    );
  } finally {
    await publisher.stop();
  }
});

test("the reconnect delay is capped at 30 seconds with jitter", async () => {
  const ssh = fakeSsh(() => ({ FAKE_SSH_SILENT: "1", FAKE_SSH_EXIT_AFTER_MS: "5" }));
  const net = fakeNet(() => "ok");
  const delays: number[] = [];
  const publisher = await startPublisher({
    ...base,
    ...quiet({
      sleep: async (ms) => {
        delays.push(ms);
      },
    }),
    tunnel: { ...base.tunnel, requestedPort: 39100, spawn: ssh.spawn },
    fetch: net.fetch,
  });
  try {
    await until(() => delays.length >= 7, "seven failed opens");
    assert.deepEqual(delays.slice(0, 7), [1_000, 2_000, 4_000, 8_000, 16_000, 30_000, 30_000]);
    assert.ok(delays.every((ms) => ms <= 30_000), "no delay exceeds the cap");
  } finally {
    await publisher.stop();
  }
});

test("the backoff resets after the tunnel stays up for the stable period", async () => {
  let clock = 1_000;
  const ssh = fakeSsh((call) => {
    if (call === 2) return { FAKE_SSH_SILENT: "0", FAKE_SSH_EXIT_AFTER_MS: "1500" };
    return { FAKE_SSH_SILENT: "1", FAKE_SSH_EXIT_AFTER_MS: "5" };
  });
  const net = fakeNet(() => "ok");
  const delays: number[] = [];
  const publisher = await startPublisher({
    ...base,
    ...quiet({
      acceptTimeoutMs: 500,
      stablePeriodMs: 10,
      now: () => clock,
      // The registered tunnel is already past its stable period: the reset does
      // not depend on how long the fixture child takes to be reaped.
      onChange: (gateway) => {
        if (gateway !== null) clock += 100;
      },
      sleep: async (ms) => {
        delays.push(ms);
      },
    }),
    tunnel: { ...base.tunnel, requestedPort: 39100, spawn: ssh.spawn },
    fetch: net.fetch,
  });
  try {
    await until(() => delays.length >= 3, "the reset delay");
    assert.deepEqual(delays.slice(0, 3), [1_000, 2_000, 1_000], "a stable open resets the backoff");
  } finally {
    await publisher.stop();
  }
});

test("a failed refresh is retried, and past the deadline no endpoint is reported", async () => {
  let clock = 1_000;
  const ssh = fakeSsh(() => ({ FAKE_SSH_EXIT_AFTER_MS: "5000" }));
  let mode: "ok" | "fail" = "ok";
  const net = fakeNet(() => mode);
  const seen: (GatewayAddress | null)[] = [];
  const publisher = await startPublisher({
    ...base,
    ...quiet({
      now: () => clock,
      routeDeadlineMs: 90_000,
      onChange: (gateway) => seen.push(gateway),
    }),
    tunnel: { ...base.tunnel, requestedPort: 39100, spawn: ssh.spawn },
    fetch: net.fetch,
  });
  try {
    await until(() => publisher.gateway() !== null, "the first route");
    assert.equal(net.calls.length, 1);

    mode = "fail";
    clock += 10_000;
    await publisher.refresh();
    assert.equal(net.calls.length, 3, "a failed refresh is retried once in the same pass");
    assert.deepEqual(publisher.gateway(), STABLE, "before the deadline the endpoint still routes");

    clock += 100_000;
    await publisher.refresh();
    assert.equal(publisher.gateway(), null, "past the deadline the slot reports no endpoint");
    assert.equal(seen.at(-1), null);

    mode = "ok";
    await publisher.refresh();
    assert.deepEqual(publisher.gateway(), STABLE, "a recovered refresh restores the endpoint");
  } finally {
    await publisher.stop();
  }
});

test("refreshIfStale restores a route starved past the deadline by a long refill", async () => {
  // The runner's hold loop is sequential: a refill that takes longer than the
  // route deadline delays the heartbeat refresh, and the post-purchase publish
  // then read gateway() past the deadline and reported no endpoint, killing the
  // slot's leases. The publish path now awaits refreshIfStale() before reading
  // gateway(); this is that seam, with the registration still refreshable.
  let clock = 1_000;
  const ssh = fakeSsh(() => ({ FAKE_SSH_EXIT_AFTER_MS: "5000" }));
  const net = fakeNet(() => "ok");
  const seen: (GatewayAddress | null)[] = [];
  const publisher = await startPublisher({
    ...base,
    ...quiet({
      now: () => clock,
      routeDeadlineMs: 90_000,
      onChange: (gateway) => seen.push(gateway),
    }),
    tunnel: { ...base.tunnel, requestedPort: 39100, spawn: ssh.spawn },
    fetch: net.fetch,
  });
  try {
    await until(() => publisher.gateway() !== null, "the first route");
    assert.equal(net.calls.length, 1);

    clock += 100_000;
    assert.equal(
      publisher.gateway(),
      null,
      "past the deadline a bare gateway() read reports nothing (the old publish pattern)",
    );

    await publisher.refreshIfStale();
    assert.deepEqual(
      publisher.gateway(),
      STABLE,
      "a refreshable route is restored before the publish reads it",
    );
    assert.equal(net.calls.length, 2, "the stale publish re-registered exactly once");
    assert.ok(
      seen.every((gateway) => gateway !== null),
      "the Pool was never told the endpoint was gone, so no lease is lost",
    );
  } finally {
    await publisher.stop();
  }
});

test("the publisher refreshes its own route while the consumer makes no calls", async () => {
  // Regression for the route-starvation bursts: the runner's hold loop is
  // blocked inside a refill build for minutes, so no publish/heartbeat code
  // runs at all. The publisher's own timer must keep re-registering the route
  // past the deadline in that gap, or the Router expiry kills every Lease
  // while the Pool still believes the slot is routable.
  const ssh = fakeSsh(() => ({ FAKE_SSH_EXIT_AFTER_MS: "5000" }));
  const net = fakeNet(() => "ok");
  const publisher = await startPublisher({
    ...base,
    ...quiet({ routeDeadlineMs: 300, refreshIntervalMs: 10 }),
    tunnel: { ...base.tunnel, requestedPort: 39100, spawn: ssh.spawn },
    fetch: net.fetch,
  });
  try {
    await until(() => publisher.gateway() !== null, "the first route");
    const baseline = net.calls.length;
    assert.ok(baseline >= 1, "the first route was registered");

    // Deliberately no refresh()/refreshIfStale() calls from here on: this is
    // the blocked consumer. At the 300 ms deadline the registration would be
    // long expired had the publisher waited for a caller.
    await until(
      () => net.calls.length >= baseline + 3,
      "self-refresh registrations with no consumer calls",
      2_000,
    );
    assert.deepEqual(
      publisher.gateway(),
      STABLE,
      "the route stayed registered past a deadline with no consumer calls",
    );

    await publisher.stop();
    const afterStop = net.calls.length;
    await new Promise((resolve) => setTimeout(resolve, 40));
    assert.equal(net.calls.length, afterStop, "stop clears the self-refresh timer");
  } finally {
    await publisher.stop();
  }
});

test("refreshIfStale leaves a fresh route alone", async () => {
  let clock = 1_000;
  const ssh = fakeSsh(() => ({ FAKE_SSH_EXIT_AFTER_MS: "5000" }));
  const net = fakeNet(() => "ok");
  const publisher = await startPublisher({
    ...base,
    ...quiet({ now: () => clock, routeDeadlineMs: 90_000 }),
    tunnel: { ...base.tunnel, requestedPort: 39100, spawn: ssh.spawn },
    fetch: net.fetch,
  });
  try {
    await until(() => publisher.gateway() !== null, "the first route");
    clock += 10_000;
    await publisher.refreshIfStale();
    assert.equal(net.calls.length, 1, "a route younger than the stale threshold is not re-registered");
    assert.deepEqual(publisher.gateway(), STABLE);
  } finally {
    await publisher.stop();
  }
});

test("refreshIfStale still reports no endpoint when registration genuinely fails", async () => {
  let clock = 1_000;
  const ssh = fakeSsh(() => ({ FAKE_SSH_EXIT_AFTER_MS: "5000" }));
  let mode: "ok" | "fail" = "ok";
  const net = fakeNet(() => mode);
  const seen: (GatewayAddress | null)[] = [];
  const publisher = await startPublisher({
    ...base,
    ...quiet({
      now: () => clock,
      routeDeadlineMs: 90_000,
      onChange: (gateway) => seen.push(gateway),
    }),
    tunnel: { ...base.tunnel, requestedPort: 39100, spawn: ssh.spawn },
    fetch: net.fetch,
  });
  try {
    await until(() => publisher.gateway() !== null, "the first route");
    mode = "fail";
    clock += 100_000;
    await publisher.refreshIfStale();
    assert.equal(net.calls.length, 3, "a failed refresh is retried once in the same pass");
    assert.equal(publisher.gateway(), null, "past the deadline a refused route still reports nothing");
    assert.equal(seen.at(-1), null);
  } finally {
    await publisher.stop();
  }
});

test("concurrent refresh calls share one in-flight registration", async () => {
  let clock = 1_000;
  const ssh = fakeSsh(() => ({ FAKE_SSH_EXIT_AFTER_MS: "5000" }));
  let release: () => void = () => {};
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const calls: RouteCall[] = [];
  const gated = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const index = calls.length;
    calls.push({ url: String(input), init });
    if (index > 0) await gate;
    return new Response("{}", { status: 200 });
  };
  const publisher = await startPublisher({
    ...base,
    ...quiet({ now: () => clock, routeDeadlineMs: 90_000 }),
    tunnel: { ...base.tunnel, requestedPort: 39100, spawn: ssh.spawn },
    fetch: gated as typeof fetch,
  });
  try {
    await until(() => publisher.gateway() !== null, "the first route");
    assert.equal(calls.length, 1);
    clock += 100_000;
    const first = publisher.refreshIfStale();
    const second = publisher.refreshIfStale();
    const explicit = publisher.refresh();
    await new Promise((resolve) => setTimeout(resolve, 20));
    assert.equal(calls.length, 2, "overlapping refreshes coalesce into one registration");
    release();
    await Promise.all([first, second, explicit]);
    assert.equal(calls.length, 2);
    assert.deepEqual(publisher.gateway(), STABLE);
  } finally {
    release();
    await publisher.stop();
  }
});

test("stop closes the forwards and does not reopen the tunnel", async () => {
  const ssh = fakeSsh(() => ({ FAKE_SSH_EXIT_AFTER_MS: "5000" }));
  const net = fakeNet(() => "ok");
  const publisher = await startPublisher({
    ...base,
    ...quiet(),
    tunnel: { ...base.tunnel, requestedPort: 39100, spawn: ssh.spawn },
    fetch: net.fetch,
  });
  await until(() => publisher.gateway() !== null, "the route");
  await publisher.stop();
  assert.equal(publisher.gateway(), null, "a stopped publisher reports nothing");
  const before = ssh.calls.length;
  await new Promise((resolve) => setTimeout(resolve, 30));
  assert.equal(ssh.calls.length, before, "no ssh child is started after stop");
  assert.equal(net.calls.length, 1, "the route is not refreshed after stop");
  for (const child of ssh.children) {
    assert.ok(
      child.exitCode !== null || child.signalCode !== null,
      "the one child that carried both forwards was stopped",
    );
  }
});

test("a requested port outside the range is logged and a port inside is used", async () => {
  const logs: string[] = [];
  const ssh = fakeSsh(() => ({ FAKE_SSH_EXIT_AFTER_MS: "5000" }));
  const net = fakeNet(() => "ok");
  const publisher = await startPublisher({
    ...base,
    ...quiet({
      portMin: 39_000,
      portMax: 39_999,
      log: (line) => logs.push(line),
    }),
    tunnel: { ...base.tunnel, requestedPort: 40_000, spawn: ssh.spawn },
    fetch: net.fetch,
  });
  try {
    await until(() => publisher.gateway() !== null, "a route inside the range");
    assert.ok(
      logs.some((line) => line.includes("40000")),
      "the out-of-range request is logged",
    );
    assert.equal(reversePort(ssh.calls[0]!), 39_000);
    assert.equal(body(net.calls[0]!).port, 39_000);
  } finally {
    await publisher.stop();
  }
});

test("local mode publishes the loopback port and registers nothing", async () => {
  const ssh = fakeSsh(() => ({ FAKE_SSH_PORT: "40221", FAKE_SSH_EXIT_AFTER_MS: "5000" }));
  const net = fakeNet(() => "ok");
  const publisher = await startPublisher({
    gatewayPort: 40100,
    slot: "local",
    ...quiet(),
    tunnel: { host: "relay.example.test", user: "operator", spawn: ssh.spawn },
    fetch: net.fetch,
  });
  try {
    assert.deepEqual(publisher.gateway(), { host: "127.0.0.1", port: 40221 });
    await publisher.refresh();
    assert.equal(net.calls.length, 0, "local mode never registers a route");
    assert.equal(ssh.calls.length, 1);
  } finally {
    await publisher.stop();
  }
  assert.equal(publisher.gateway(), null, "the exit clears the local address");
});
