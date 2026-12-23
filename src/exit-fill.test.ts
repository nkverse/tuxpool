import assert from "node:assert/strict";
import http from "node:http";
import { once } from "node:events";
import test from "node:test";

import { defaultPoolConfig } from "./pool/config.ts";
import { startFakeProxy } from "./fixtures/fake-proxy.ts";
import { parseProbeEndpoint } from "./tree.ts";
import {
  EXIT_FILL_CONCURRENCY_ENV,
  EXIT_FILL_DEFAULT_CONCURRENCY,
  EXIT_FILL_DEFAULT_TIME_BOX_MS,
  EXIT_FILL_TIME_BOX_MS_ENV,
  defaultExitFillEcho,
  runExitFillPass,
  type ExitFillCandidateClient,
  type ExitFillEchoFn,
  type ExitFillPassOptions,
} from "./tuxler/exit-fill.ts";
import {
  httpPoolProxyClient,
  type PoolProxyResponse,
  type ProxyVerdictReport,
  type SweepCandidate,
} from "./tuxler/sweep.ts";
import type { AsnLookup } from "./tuxler/validate.ts";
import type { ProxyCandidateRecord } from "./pool/protocol.ts";

function candidateRecord(
  protocol: "socks5" | "http",
  index: number,
): ProxyCandidateRecord {
  return {
    key: `${protocol}:192.0.2.${index}:10${index}`,
    source: "stormsia",
    exitSource: null,
    protocol,
    host: `192.0.2.${index}`,
    port: 10_000 + index,
    username: "secret-user",
    password: "secret-pass",
    country: "US",
    asnOrg: "Comcast",
    asnClass: "consumer",
    uptimePct: null,
    rttMs: null,
    lastSuccessAt: null,
    lastFailureReason: null,
    lastVerdict: null,
    lastSeen: Date.now(),
    cooldownUntil: null,
    status: "known-good",
  };
}

function candidateClient(records: ProxyCandidateRecord[]): {
  client: ExitFillCandidateClient;
  verdicts: ProxyVerdictReport[];
  egressRequests: Array<string | null>;
} {
  const verdicts: ProxyVerdictReport[] = [];
  const egressRequests: Array<string | null> = [];
  return {
    verdicts,
    egressRequests,
    client: {
      async fetchExitFillCandidates(egressKey): Promise<PoolProxyResponse> {
        egressRequests.push(egressKey);
        return { records, cooling: [] };
      },
      async reportVerdicts(reports) {
        verdicts.push(...reports);
      },
    },
  };
}

const lookupUsConsumer: AsnLookup = async () => ({
  asn: 7922,
  prefix: "192.0.2.0/24",
  country: "US",
  name: "COMCAST-7922 - Comcast Cable Communications, LLC",
});

test("exit-fill defaults are a five-minute box, concurrency 8 and not PoolConfig fields", () => {
  assert.equal(EXIT_FILL_DEFAULT_TIME_BOX_MS, 5 * 60_000);
  assert.equal(EXIT_FILL_DEFAULT_CONCURRENCY, 8);
  assert.equal(EXIT_FILL_TIME_BOX_MS_ENV, "TUXPOOL_EXIT_FILL_TIME_BOX_MS");
  assert.equal(EXIT_FILL_CONCURRENCY_ENV, "TUXPOOL_EXIT_FILL_CONCURRENCY");
  const defaults = defaultPoolConfig(0).defaults as unknown as Record<string, unknown>;
  assert.equal("exitFillTimeBoxMs" in defaults, false);
  assert.equal("exitFillConcurrency" in defaults, false);
});

test("httpPoolProxyClient asks the authenticated exit-fill endpoint with the runner egress key", async () => {
  const calls: Array<{ method: string; url: string; auth: string | null; body: string }> = [];
  const server = http.createServer((request, response) => {
    let body = "";
    request.on("data", (chunk) => (body += String(chunk)));
    request.on("end", () => {
      calls.push({
        method: request.method ?? "",
        url: request.url ?? "",
        auth: request.headers.authorization ?? null,
        body,
      });
      if (request.url?.startsWith("/v1/exit-fill-candidates")) {
        response.writeHead(200, { "content-type": "application/json" });
        response.end(
          JSON.stringify({
            records: [candidateRecord("socks5", 16)],
            cooling: [],
          }),
        );
        return;
      }
      response.writeHead(200, { "content-type": "application/json" });
      response.end(JSON.stringify({ ok: true, updated: 1, pruned: 0 }));
    });
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  if (address === null || typeof address === "string") throw new Error("no server port");
  try {
    const client = httpPoolProxyClient({
      url: `http://127.0.0.1:${address.port}`,
      token: "pool-secret-token",
    });
    const body = await client.fetchExitFillCandidates("socks5:198.51.100.1:1080");
    assert.equal(body.records.length, 1);
    assert.equal(body.records[0]?.username, "secret-user");
    assert.equal(body.records[0]?.password, "secret-pass");
    await client.reportVerdicts([
      {
        key: "socks5:192.0.2.16:10016",
        verdict: "unbanned",
        protocol: "socks5",
        host: "192.0.2.16",
        port: 10_016,
        source: "stormsia",
        country: "US",
        asnOrg: "Comcast",
        asnClass: "consumer",
        uptimePct: null,
        rttMs: null,
      },
    ]);
    assert.equal(calls[0]?.method, "GET");
    assert.equal(
      calls[0]?.url,
      "/v1/exit-fill-candidates?egress=socks5%3A198.51.100.1%3A1080",
    );
    assert.equal(calls[0]?.auth, "Bearer pool-secret-token");
    assert.equal(calls[1]?.method, "POST");
    assert.equal(calls[1]?.url, "/v1/proxy-verdicts");
    assert.equal(calls[1]?.body.includes("secret-pass"), false);
    assert.equal(calls[1]?.body.includes("secret-user"), false);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test("default exit-fill echo reaches the HTTP echo endpoint through authenticated SOCKS5 and HTTP proxies", async () => {
  const echoServer = http.createServer((_request, response) => {
    const body = JSON.stringify({
      success: true,
      ip: "198.51.100.77",
      country_code: "US",
    });
    response.writeHead(200, {
      "content-type": "application/json",
      "content-length": Buffer.byteLength(body),
    });
    response.end(body);
  });
  echoServer.listen(0, "127.0.0.1");
  await once(echoServer, "listening");
  const echoAddress = echoServer.address();
  if (echoAddress === null || typeof echoAddress === "string") throw new Error("no echo port");
  const endpoint = parseProbeEndpoint(`http://127.0.0.1:${echoAddress.port}/`);
  assert.ok(endpoint !== null);
  try {
    for (const protocol of ["socks5", "http"] as const) {
      const proxy = await startFakeProxy({
        protocol,
        requireAuth: { username: "proxy-user", password: "proxy-pass" },
        forwardTo: { host: "127.0.0.1", port: echoAddress.port },
      });
      try {
        const candidate: SweepCandidate = {
          proxy: {
            protocol,
            host: "127.0.0.1",
            port: proxy.port,
            username: "proxy-user",
            password: "proxy-pass",
          },
          url: `${protocol}://127.0.0.1:${proxy.port}`,
          proxyUrl: "",
          protocol,
          country: "US",
          asnOrg: "Comcast",
          outIp: null,
          rttMs: null,
          uptimePct: null,
          asnClass: "consumer",
          source: "stormsia",
        };
        const result = await defaultExitFillEcho({
          candidate,
          proxy: candidate.proxy,
          endpoint,
          timeoutMs: 3_000,
        });
        assert.equal(result.kind, "ok", `${protocol}: echo succeeded`);
        assert.equal(result.ip, "198.51.100.77");
        assert.equal(result.country, "US");
        assert.equal(proxy.requests.length, 1, `${protocol}: one CONNECT was made`);
        assert.deepEqual(proxy.auth[0], { username: "proxy-user", password: "proxy-pass" });
      } finally {
        await proxy.close();
      }
    }
  } finally {
    await new Promise<void>((resolve) => echoServer.close(() => resolve()));
  }
});

function passInput(
  client: ExitFillCandidateClient,
  overrides: Partial<ExitFillPassOptions> = {},
): ExitFillPassOptions {
  const controller = new AbortController();
  const echo: ExitFillEchoFn = async (input) => ({
    kind: "ok",
    ip: `198.51.100.${Number(input.candidate.proxy.port) - 9_990}`,
    country: "US",
  });
  return {
    client,
    egressProxyKey: null,
    echo,
    lookup: lookupUsConsumer,
    ownIps: new Set(["203.0.113.9"]),
    heldTuxlerIps: () => new Set(),
    heldProxyKeys: () => new Set(),
    endpoint: parseProbeEndpoint("http://127.0.0.1/"),
    timeoutMs: 1_000,
    signal: controller.signal,
    onQualified: () => true,
    ...overrides,
  };
}

test("an exit-fill pass runs at concurrency 8 with no fixed exit cap and exhausts candidates", async () => {
  const records = Array.from({ length: 20 }, (_, index) =>
    candidateRecord(index % 2 === 0 ? "socks5" : "http", index + 1),
  );
  const fake = candidateClient(records);
  let active = 0;
  let maxActive = 0;
  const executed: string[] = [];
  const outcome = await runExitFillPass(
    passInput(fake.client, {
      echo: async (input) => {
        active += 1;
        maxActive = Math.max(maxActive, active);
        executed.push(input.candidate.url);
        await new Promise((resolve) => setTimeout(resolve, 20));
        active -= 1;
        return {
          kind: "ok",
          ip: `198.51.100.${Number(input.candidate.proxy.port) - 9_990}`,
          country: "US",
        };
      },
    }),
  );
  assert.equal(outcome.status, "completed");
  assert.equal(outcome.candidates, 20);
  assert.equal(outcome.qualified, 20, "no fixed per-slot cap");
  assert.equal(executed.length, 20, "candidate exhaustion probes every candidate");
  assert.equal(maxActive, 8, "default concurrency is 8");
  assert.ok(fake.verdicts.length >= 20);
  assert.equal(fake.verdicts.some((verdict) => verdict.key.includes("secret")), false);
});

test("an exit-fill pass stops starting probes at its time box and settles in-flight probes", async () => {
  const records = Array.from({ length: 10 }, (_, index) =>
    candidateRecord("socks5", index + 1),
  );
  const fake = candidateClient(records);
  let active = 0;
  let maxActive = 0;
  const started: string[] = [];
  const outcome = await runExitFillPass(
    passInput(fake.client, {
      timeBoxMs: 90,
      concurrency: 1,
      echo: async (input) => {
        active += 1;
        maxActive = Math.max(maxActive, active);
        started.push(input.candidate.url);
        await new Promise((resolve) => setTimeout(resolve, 50));
        active -= 1;
        return {
          kind: "ok",
          ip: `198.51.100.${Number(input.candidate.proxy.port) - 9_990}`,
          country: "US",
        };
      },
    }),
  );
  assert.equal(outcome.status, "time-box");
  assert.equal(active, 0, "in-flight probes settled before returning");
  assert.ok(started.length >= 1 && started.length < records.length);
  assert.ok(outcome.qualified < records.length);
  assert.equal(maxActive, 1);
});
