import assert from "node:assert/strict";
import http from "node:http";
import { once } from "node:events";
import test from "node:test";

import { defaultPoolConfig } from "./pool/config.ts";
import { startFakeProxy } from "./fixtures/fake-proxy.ts";
import { parseProbeEndpoint, type ProbeResult } from "./tree.ts";
import {
  EXIT_FILL_CONCURRENCY_ENV,
  EXIT_FILL_DEFAULT_CONCURRENCY,
  EXIT_FILL_DEFAULT_FEED_CAP,
  EXIT_FILL_DEFAULT_TIME_BOX_MS,
  EXIT_FILL_DEFAULT_VERDICT_BATCH_SIZE,
  EXIT_FILL_FEED_CAP_ENV,
  EXIT_FILL_TIME_BOX_MS_ENV,
  EXIT_FILL_VERDICT_BATCH_SIZE_ENV,
  buildExitFillRecord,
  defaultExitFillEcho,
  initialExitFillFeedWindowOffset,
  probeP2pExit,
  runExitFillPass,
  type ExitFillCandidateClient,
  type ExitFillEchoFn,
  type ExitFillPassOptions,
  type ExitFillQualified,
} from "./tuxler/exit-fill.ts";
import {
  httpPoolProxyClient,
  type PoolProxyResponse,
  type ProxyVerdictReport,
  type SweepCandidate,
  type SweepFeed,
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

function candidateClient(
  records: ProxyCandidateRecord[],
  cooling: PoolProxyResponse["cooling"] = [],
): {
  client: ExitFillCandidateClient;
  verdicts: ProxyVerdictReport[];
  verdictBatches: number[];
  egressRequests: Array<string | null>;
} {
  const verdicts: ProxyVerdictReport[] = [];
  const verdictBatches: number[] = [];
  const egressRequests: Array<string | null> = [];
  return {
    verdicts,
    verdictBatches,
    egressRequests,
    client: {
      async fetchExitFillCandidates(egressKey): Promise<PoolProxyResponse> {
        egressRequests.push(egressKey);
        return { records, cooling };
      },
      async reportVerdicts(reports) {
        verdictBatches.push(reports.length);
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
  assert.equal(EXIT_FILL_DEFAULT_FEED_CAP, 500);
  assert.equal(EXIT_FILL_DEFAULT_VERDICT_BATCH_SIZE, 50);
  assert.equal(EXIT_FILL_TIME_BOX_MS_ENV, "TUXPOOL_EXIT_FILL_TIME_BOX_MS");
  assert.equal(EXIT_FILL_CONCURRENCY_ENV, "TUXPOOL_EXIT_FILL_CONCURRENCY");
  assert.equal(EXIT_FILL_FEED_CAP_ENV, "TUXPOOL_EXIT_FILL_FEED_CAP");
  assert.equal(
    EXIT_FILL_VERDICT_BATCH_SIZE_ENV,
    "TUXPOOL_EXIT_FILL_VERDICT_BATCH_SIZE",
  );
  const defaults = defaultPoolConfig(0).defaults as unknown as Record<string, unknown>;
  assert.equal("exitFillTimeBoxMs" in defaults, false);
  assert.equal("exitFillConcurrency" in defaults, false);
  assert.equal("exitFillFeedCap" in defaults, false);
  assert.equal("exitFillVerdictBatchSize" in defaults, false);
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
            excluded: ["socks5:198.51.100.9:1080"],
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
    assert.deepEqual(body.excluded, ["socks5:198.51.100.9:1080"]);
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
    ip: `198.51.100.${Number(input.candidate!.proxy.port) - 9_990}`,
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
    feeds: [],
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
        executed.push(input.candidate!.url);
        await new Promise((resolve) => setTimeout(resolve, 20));
        active -= 1;
        return {
          kind: "ok",
          ip: `198.51.100.${Number(input.candidate!.proxy.port) - 9_990}`,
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

test("exit-fill verdicts accumulate into bounded batches and flush the remainder at pass end", async () => {
  const records = Array.from({ length: 7 }, (_, index) =>
    candidateRecord("socks5", index + 31),
  );
  const fake = candidateClient(records);
  const outcome = await runExitFillPass(
    passInput(fake.client, {
      verdictBatchSize: 3,
      concurrency: 1,
      echo: async (input) => ({
        kind: "ok",
        ip: echoIpForCandidate(input.candidate!),
        country: "US",
      }),
    }),
  );
  assert.equal(outcome.status, "completed");
  assert.equal(outcome.qualified, 7);
  assert.deepEqual(fake.verdictBatches, [3, 3, 1], "batches are bounded and the tail flushes");
  assert.equal(fake.verdicts.length, 7);
});

test("an aborted exit-fill pass flushes queued verdicts instead of losing them", async () => {
  const records = Array.from({ length: 4 }, (_, index) =>
    candidateRecord("socks5", index + 41),
  );
  const fake = candidateClient(records);
  const controller = new AbortController();
  let probes = 0;
  const outcome = await runExitFillPass(
    passInput(fake.client, {
      signal: controller.signal,
      verdictBatchSize: 10,
      concurrency: 1,
      echo: async (input) => {
        probes += 1;
        if (probes === 2) controller.abort();
        return {
          kind: "ok",
          ip: echoIpForCandidate(input.candidate!),
          country: "US",
        };
      },
    }),
  );
  assert.equal(outcome.status, "aborted");
  assert.equal(outcome.probed, 1);
  assert.deepEqual(fake.verdictBatches, [1], "the queued verdict flushed on abort");
  assert.equal(fake.verdicts.length, 1);
  assert.equal(fake.verdicts[0]?.verdict, "unbanned");
});

test("a pass caps the free-feed window while still probing Pool memory candidates first", async () => {
  const records = Array.from({ length: 3 }, (_, index) =>
    candidateRecord("socks5", index + 101),
  );
  const fake = candidateClient(records);
  const feeds: SweepFeed[] = [{ name: "stormsia", url: "https://stormsia.example/list.txt" }];
  const lines = Array.from({ length: 8 }, (_, index) =>
    `socks5://192.0.2.${120 + index}:${10_120 + index}`,
  ).join("\n");
  const probed: string[] = [];
  let active = 0;
  let maxActive = 0;
  const outcome = await runExitFillPass(
    passInput(fake.client, {
      feeds,
      feedFetch: (async () => new Response(lines, { status: 200 })) as typeof fetch,
      feedCap: 3,
      concurrency: 4,
      echo: async (input) => {
        active += 1;
        maxActive = Math.max(maxActive, active);
        probed.push(`${input.candidate!.proxy.host}:${input.candidate!.proxy.port}`);
        await new Promise((resolve) => setTimeout(resolve, 10));
        active -= 1;
        return {
          kind: "ok",
          ip: echoIpForCandidate(input.candidate!),
          country: "US",
        };
      },
    }),
  );
  assert.equal(outcome.status, "completed");
  assert.equal(outcome.candidates, 6, "three memory records plus a three-candidate feed window");
  assert.equal(outcome.probed, 6, "the pass stops at the configured candidate cap");
  assert.deepEqual(probed.slice(0, 3).sort(), [
    "192.0.2.101:10101",
    "192.0.2.102:10102",
    "192.0.2.103:10103",
  ], "Pool memory candidates are probed first");
  assert.equal(probed.length, 6, "unprobed feed candidates stay outside the window");
  assert.equal(maxActive <= 4, true, "the configured concurrency remains the bound");
  assert.ok(fake.verdictBatches.every((size) => size <= 50));
});

test("feed window rotation moves between passes while qualification stays unchanged", async () => {
  const feeds: SweepFeed[] = [{ name: "stormsia", url: "https://stormsia.example/list.txt" }];
  const lines = Array.from({ length: 10 }, (_, index) =>
    `socks5://192.0.2.${100 + index}:${10_100 + index}`,
  ).join("\n");
  const feedWindow = { offset: 0 };
  const runPass = async (): Promise<{
    probed: string[];
    outcome: Awaited<ReturnType<typeof runExitFillPass>>;
    fake: ReturnType<typeof candidateClient>;
  }> => {
    const fake = candidateClient([]);
    const probed: string[] = [];
    const outcome = await runExitFillPass(
      passInput(fake.client, {
        feeds,
        feedFetch: (async () => new Response(lines, { status: 200 })) as typeof fetch,
        feedWindow,
        feedCap: 4,
        concurrency: 4,
        echo: async (input) => {
          const host = input.candidate!.proxy.host;
          probed.push(host);
          if (host === "192.0.2.102" || host === "192.0.2.105") {
            return { kind: "ok", ip: echoIpForCandidate(input.candidate!), country: "DE" };
          }
          return { kind: "ok", ip: echoIpForCandidate(input.candidate!), country: "US" };
        },
      }),
    );
    probed.sort();
    return { probed, outcome, fake };
  };
  const first = await runPass();
  const second = await runPass();
  const third = await runPass();
  assert.deepEqual(first.probed, [
    "192.0.2.100",
    "192.0.2.101",
    "192.0.2.102",
    "192.0.2.103",
  ]);
  assert.deepEqual(second.probed, [
    "192.0.2.104",
    "192.0.2.105",
    "192.0.2.106",
    "192.0.2.107",
  ], "the second pass moved to the next free-feed candidate window");
  assert.deepEqual(third.probed, [
    "192.0.2.100",
    "192.0.2.101",
    "192.0.2.108",
    "192.0.2.109",
  ], "the window wraps around the ranked feed list");
  assert.equal(feedWindow.offset, 2, "the rotation cursor advanced across the three passes");
  for (const pass of [first, second, third]) {
    assert.equal(pass.outcome.candidates, 4);
    assert.equal(pass.outcome.probed, 4);
  }
  assert.equal(first.outcome.qualified, 3);
  assert.equal(second.outcome.qualified, 3);
  assert.equal(third.outcome.qualified, 4);
  assert.equal(
    first.fake.verdicts.find((verdict) => verdict.host === "192.0.2.102")?.verdict,
    "mismatch",
  );
  assert.equal(
    second.fake.verdicts.find((verdict) => verdict.host === "192.0.2.105")?.verdict,
    "mismatch",
  );
  assert.equal(
    first.fake.verdicts.find((verdict) => verdict.host === "192.0.2.100")?.verdict,
    "unbanned",
    "the qualification decision for a repeated candidate stays the same",
  );
  assert.equal(
    third.fake.verdicts.find((verdict) => verdict.host === "192.0.2.100")?.verdict,
    "unbanned",
  );
});

test("the initial feed window is seeded from the run identity and still rotates", async () => {
  const feeds: SweepFeed[] = [{ name: "stormsia", url: "https://stormsia.example/list.txt" }];
  const hosts = Array.from({ length: 6 }, (_, index) => `192.0.2.${120 + index}`);
  const lines = hosts
    .map((host, index) => `socks5://${host}:${10_120 + index}`)
    .join("\n");
  const firstWindowFor = async (
    feedWindow: { offset: number },
  ): Promise<{ probed: string[]; outcome: Awaited<ReturnType<typeof runExitFillPass>> }> => {
    const fake = candidateClient([]);
    const probed: string[] = [];
    const outcome = await runExitFillPass(
      passInput(fake.client, {
        feeds,
        feedFetch: (async () => new Response(lines, { status: 200 })) as typeof fetch,
        feedWindow,
        feedCap: 2,
        concurrency: 2,
        echo: async (input) => {
          const host = input.candidate!.proxy.host;
          probed.push(host);
          return { kind: "ok", ip: echoIpForCandidate(input.candidate!), country: "US" };
        },
      }),
    );
    probed.sort();
    return { probed, outcome };
  };

  const offsetA = initialExitFillFeedWindowOffset("slot-0", "run-a");
  const offsetB = initialExitFillFeedWindowOffset("slot-0", "run-b");
  assert.equal(
    initialExitFillFeedWindowOffset("slot-0", "run-a"),
    offsetA,
    "the same persistent run identity seeds the same offset",
  );
  assert.notEqual(offsetA, offsetB, "different run identities seed different offsets");
  assert.equal(
    initialExitFillFeedWindowOffset("slot-0", null),
    0,
    "an absent run id keeps the head start",
  );

  const windowA = { offset: offsetA };
  const windowB = { offset: offsetB };
  const firstA = await firstWindowFor(windowA);
  const repeatA = await firstWindowFor({ offset: offsetA });
  const firstB = await firstWindowFor(windowB);
  assert.deepEqual(firstA.probed, repeatA.probed, "a repeated run starts at the same window");
  assert.notDeepEqual(firstA.probed, firstB.probed, "different run ids start at different windows");
  assert.equal(firstA.outcome.probed, 2);
  assert.equal(firstB.outcome.probed, 2);

  const rotatedA = await firstWindowFor(windowA);
  const startA = offsetA % hosts.length;
  const expectedSecond = [
    hosts[(startA + 2) % hosts.length],
    hosts[(startA + 3) % hosts.length],
  ].sort();
  assert.deepEqual(rotatedA.probed, expectedSecond, "rotation still advances by the cap");
  assert.equal(windowA.offset, (startA + 4) % hosts.length, "the cursor advanced from the seed");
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
        started.push(input.candidate!.url);
        await new Promise((resolve) => setTimeout(resolve, 50));
        active -= 1;
        return {
          kind: "ok",
          ip: `198.51.100.${Number(input.candidate!.proxy.port) - 9_990}`,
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

const echoIpForCandidate = (candidate: SweepCandidate): string =>
  `198.51.100.${Number(candidate.proxy.host.split(".").at(-1))}`;

test("empty Pool memory falls back to ranked 2:1 interleaved feeds and registers feed-attributed P2P Exits", async () => {
  const feeds: SweepFeed[] = [
    { name: "stormsia", url: "https://stormsia.example/list.json" },
    { name: "monosans", url: "https://monosans.example/list.txt", defaultProtocol: "socks5" },
  ];
  const seenFeedUrls: string[] = [];
  const logs: string[] = [];
  const probes: string[] = [];
  const qualifiedList: ExitFillQualified[] = [];
  const fake = candidateClient([]);
  const feedFetch = (async (input: string | URL | Request) => {
    const url = String(input);
    seenFeedUrls.push(url);
    if (url.includes("stormsia")) {
      return new Response(
        JSON.stringify([
          {
            protocol: "socks5",
            ip: "192.0.2.40",
            port: 1040,
            asn: 14061,
            asn_org: "DigitalOcean hosting",
          },
          {
            protocol: "socks5",
            ip: "192.0.2.41",
            port: 1041,
            username: "feed-one-user",
            password: "feed-one-pass",
            asn: 7922,
            asn_org: "Comcast",
          },
          { protocol: "http", ip: "192.0.2.42", port: 1042, asn: 7922, asn_org: "Comcast" },
          { protocol: "socks5", ip: "192.0.2.43", port: 1043, asn: 7922, asn_org: "Comcast" },
        ]),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    }
    return new Response(
      "# operator list\n" +
        "socks5://mono-user:mono-pass@192.0.2.41:1041\n" +
        "http://mono-user2:mono-pass2@192.0.2.44:1044\n",
      { status: 200, headers: { "content-type": "text/plain" } },
    );
  }) as typeof fetch;
  const lookup: AsnLookup = async (ip) =>
    ip.endsWith(".40")
      ? { asn: 14061, prefix: "192.0.2.0/24", country: "US", name: "DigitalOcean, LLC" }
      : lookupUsConsumer(ip);
  const outcome = await runExitFillPass(
    passInput(fake.client, {
      feeds,
      feedFetch,
      lookup,
      log: (line) => logs.push(line),
      echo: async (input) => {
        probes.push(`${input.candidate!.protocol}:${input.candidate!.proxy.host}:${input.candidate!.proxy.port}`);
        return { kind: "ok", ip: echoIpForCandidate(input.candidate!), country: "US" };
      },
      onQualified: async (qualified) => {
        qualifiedList.push(qualified);
        return true;
      },
    }),
  );
  assert.deepEqual(seenFeedUrls, feeds.map((feed) => feed.url));
  assert.equal(outcome.candidates, 5, "duplicates across feeds collapsed");
  assert.equal(outcome.probed, 5);
  assert.equal(outcome.qualified, 4);
  assert.equal(outcome.rejected, 1);
  assert.deepEqual(probes, [
    "socks5:192.0.2.41:1041",
    "socks5:192.0.2.43:1043",
    "http:192.0.2.42:1042",
    "socks5:192.0.2.40:1040",
    "http:192.0.2.44:1044",
  ], "consumer ASNs rank first, then the 2:1 SOCKS5/HTTP interleave, hosting last");
  const byPort = new Map(qualifiedList.map((entry) => [entry.candidate.proxy.port, entry]));
  assert.equal(byPort.get(1041)?.candidate.source, "stormsia", "duplicate keeps first feed");
  assert.equal(byPort.get(1044)?.candidate.source, "monosans");
  assert.equal(byPort.has(1040), false, "hosting ASN rejected");
  const record = buildExitFillRecord({
    qualified: byPort.get(1044)!,
    slot: "local",
    bucket: "203.0.113.9",
    probeExpiresAt: 2_000,
    now: 1_000,
  });
  assert.equal(record.source, "p2p-residential");
  assert.equal(record.feed, "monosans");
  const verdictsByPort = new Map(fake.verdicts.map((verdict) => [verdict.port, verdict]));
  assert.equal(verdictsByPort.get(1044)?.source, "monosans");
  assert.equal(verdictsByPort.get(1044)?.exitSource, "p2p-residential");
  assert.equal(verdictsByPort.get(1040)?.verdict, "banned");
  const serializedOutsideStorage = JSON.stringify({
    records: qualifiedList.map((qualified) =>
      buildExitFillRecord({
        qualified,
        slot: "local",
        bucket: "203.0.113.9",
        probeExpiresAt: 2_000,
        now: 1_000,
      }),
    ),
    logs,
  });
  for (const secret of [
    "feed-one-user",
    "feed-one-pass",
    "mono-user",
    "mono-pass",
    "mono-user2",
    "mono-pass2",
  ]) {
    assert.equal(serializedOutsideStorage.includes(secret), false, `${secret} never leaked`);
  }
  // The authenticated verdict POST is server-side storage for proxy credentials,
  // so a credentialed candidate's verdict carries them for reuse.
  assert.equal(verdictsByPort.get(1041)?.username, "feed-one-user");
  assert.equal(verdictsByPort.get(1041)?.password, "feed-one-pass");
  assert.equal(verdictsByPort.get(1044)?.username, "mono-user2");
  assert.equal(verdictsByPort.get(1044)?.password, "mono-pass2");
  assert.equal(probes.some((line) => line.includes("mono-")), false);
});

test("memory candidates are probed before any feed candidate and feeds load only after memory is exhausted", async () => {
  const records = [
    candidateRecord("socks5", 51),
    candidateRecord("socks5", 52),
  ];
  const fake = candidateClient(records, [
    { key: "http:192.0.2.56:10056", cooldownUntil: Date.now() + 60_000 },
  ]);
  const events: string[] = [];
  const feeds: SweepFeed[] = [{ name: "stormsia", url: "https://stormsia.example/list.txt" }];
  const feedFetch = (async () => {
    events.push("feed-fetch");
    return new Response(
      [
        "socks5://192.0.2.51:10051", // duplicate of an already probed memory key
        "http://192.0.2.54:10054", // already held by this Slot
        "socks5://192.0.2.55:10055", // the Runner's own egress proxy key
        "http://192.0.2.56:10056", // cooling in Pool memory
        "socks5://192.0.2.53:10053",
      ].join("\n") + "\n",
      { status: 200 },
    );
  }) as typeof fetch;
  const outcome = await runExitFillPass(
    passInput(fake.client, {
      feeds,
      feedFetch,
      egressProxyKey: "socks5:192.0.2.55:10055",
      heldProxyKeys: () => new Set(["http:192.0.2.54:10054"]),
      echo: async (input) => {
        events.push(`probe-start:${input.candidate!.url}`);
        await new Promise((resolve) => setTimeout(resolve, 10));
        events.push(`probe-end:${input.candidate!.url}`);
        return { kind: "ok", ip: echoIpForCandidate(input.candidate!), country: "US" };
      },
    }),
  );
  assert.equal(outcome.candidates, 3, "only the one new feed candidate survives exclusions");
  assert.equal(outcome.qualified, 3);
  assert.equal(outcome.probed, 3);
  const fetchAt = events.indexOf("feed-fetch");
  assert.ok(fetchAt > 0);
  for (const port of [10051, 10052]) {
    const endAt = events.indexOf(
      `probe-end:socks5://192.0.2.${port - 10_000}:${port}`,
    );
    assert.ok(endAt >= 0 && endAt < fetchAt, "all memory probes finished before feed fetch");
  }
  assert.ok(
    events.indexOf("probe-start:socks5://192.0.2.53:10053") > fetchAt,
    "feed probes start only after the fetch",
  );
  assert.equal(events.some((event) => event.includes("192.0.2.54")), false);
  assert.equal(events.some((event) => event.includes("192.0.2.55")), false);
  assert.equal(events.some((event) => event.includes("192.0.2.56")), false);
  assert.equal(
    events.filter(
      (event) => event.startsWith("probe-start:") && event.includes("192.0.2.51"),
    ).length,
    1,
    "a memory duplicate is not probed again from the feed",
  );
});

test("feeds are not fetched when memory candidates consume the pass time box", async () => {
  const records = Array.from({ length: 5 }, (_, index) =>
    candidateRecord("socks5", 51 + index),
  );
  const fake = candidateClient(records);
  let fetched = false;
  const feeds: SweepFeed[] = [{ name: "stormsia", url: "https://stormsia.example/list.txt" }];
  const outcome = await runExitFillPass(
    passInput(fake.client, {
      feeds,
      feedFetch: (async () => {
        fetched = true;
        return new Response("", { status: 200 });
      }) as typeof fetch,
      concurrency: 1,
      timeBoxMs: 70,
      echo: async (input) => {
        await new Promise((resolve) => setTimeout(resolve, 45));
        return { kind: "ok", ip: echoIpForCandidate(input.candidate!), country: "US" };
      },
    }),
  );
  assert.equal(outcome.status, "time-box");
  assert.equal(fetched, false, "no budget remains for feed fallback");
  assert.ok(outcome.probed < records.length);
});

test("exit-fill resolves operator sweep feed overrides from the environment", async () => {
  const previousSingle = process.env.TUXLER_SWEEP_FEED;
  const previousExtra = process.env.TUXLER_SWEEP_EXTRA_FEEDS;
  process.env.TUXLER_SWEEP_FEED = "https://override.example/list.txt";
  process.env.TUXLER_SWEEP_EXTRA_FEEDS = "https://extra.example/list.txt";
  const seen: string[] = [];
  const qualifiedList: ExitFillQualified[] = [];
  const logs: string[] = [];
  const fake = candidateClient([]);
  try {
    const outcome = await runExitFillPass(
      passInput(fake.client, {
        feeds: undefined,
        feedFetch: (async (input: string | URL | Request) => {
          const url = String(input);
          seen.push(url);
          if (url === "https://override.example/list.txt") {
            return new Response(
              "socks5://operator-user:operator-secret@192.0.2.61:1061\n",
              { status: 200 },
            );
          }
          return new Response("malformed", { status: 200 });
        }) as typeof fetch,
        log: (line) => logs.push(line),
        echo: async (input) => ({
          kind: "ok",
          ip: echoIpForCandidate(input.candidate!),
          country: "US",
        }),
        onQualified: async (qualified) => {
          qualifiedList.push(qualified);
          return true;
        },
      }),
    );
    assert.deepEqual(seen, [
      "https://override.example/list.txt",
      "https://extra.example/list.txt",
    ], "single and extra operator overrides replace the built-in registry");
    assert.equal(outcome.qualified, 1);
    assert.equal(qualifiedList[0]?.candidate.source, "override.example");
    assert.equal(logs.join("\n").includes("operator-secret"), false);
    assert.equal(logs.join("\n").includes("operator-user"), false);
  } finally {
    if (previousSingle === undefined) delete process.env.TUXLER_SWEEP_FEED;
    else process.env.TUXLER_SWEEP_FEED = previousSingle;
    if (previousExtra === undefined) delete process.env.TUXLER_SWEEP_EXTRA_FEEDS;
    else process.env.TUXLER_SWEEP_EXTRA_FEEDS = previousExtra;
  }
});

test("dead, slow or malformed feeds do not fail the pass when another feed qualifies", async () => {
  const feeds: SweepFeed[] = [
    { name: "dead", url: "https://dead.example/list" },
    { name: "http-error", url: "https://error.example/list" },
    { name: "malformed", url: "https://malformed.example/list" },
    { name: "slow", url: "https://slow.example/list" },
    { name: "good", url: "https://feed-owner:feed-secret@good.example/list" },
  ];
  const logs: string[] = [];
  const qualifiedList: ExitFillQualified[] = [];
  const fake = candidateClient([]);
  const outcome = await runExitFillPass(
    passInput(fake.client, {
      feeds,
      feedFetch: (async (input: string | URL | Request) => {
        const url = String(input);
        if (url.includes("dead")) throw new Error("ECONNREFUSED secret-token");
        if (url.includes("error")) return new Response("nope", { status: 503 });
        if (url.includes("malformed")) {
          return new Response("<html><table></table></html>", { status: 200 });
        }
        if (url.includes("slow")) {
          const error = new Error("timed out");
          error.name = "TimeoutError";
          throw error;
        }
        return new Response(
          "socks5://good-user:good-pass@192.0.2.62:1062\n",
          { status: 200 },
        );
      }) as typeof fetch,
      log: (line) => logs.push(line),
      echo: async (input) => ({
        kind: "ok",
        ip: echoIpForCandidate(input.candidate!),
        country: "US",
      }),
      onQualified: async (qualified) => {
        qualifiedList.push(qualified);
        return true;
      },
    }),
  );
  assert.equal(outcome.status, "completed");
  assert.equal(outcome.qualified, 1);
  assert.equal(qualifiedList[0]?.candidate.source, "good");
  assert.equal(fake.verdicts.some((verdict) => verdict.source === "good"), true);
  const logsText = JSON.stringify(logs);
  for (const secret of ["secret-token", "feed-owner", "feed-secret", "good-user", "good-pass"]) {
    assert.equal(logsText.includes(secret), false, `${secret} stayed out of logs`);
  }
  const verdictsWithoutStorageCredentials = JSON.stringify(
    fake.verdicts.map(({ username: _username, password: _password, ...rest }) => rest),
  );
  for (const secret of ["secret-token", "feed-owner", "feed-secret", "good-user", "good-pass"]) {
    assert.equal(
      verdictsWithoutStorageCredentials.includes(secret),
      false,
      `${secret} stayed out of non-credential verdict fields`,
    );
  }
  const goodVerdict = fake.verdicts.find((verdict) => verdict.source === "good");
  assert.equal(goodVerdict?.username, "good-user");
  assert.equal(goodVerdict?.password, "good-pass");
});

test("feed candidates share concurrency 8 and the no-fixed-cap pass budget", async () => {
  const feeds: SweepFeed[] = [{ name: "stormsia", url: "https://stormsia.example/list.txt" }];
  const lines = Array.from({ length: 20 }, (_, index) => {
    const scheme = index % 2 === 0 ? "socks5" : "http";
    return `${scheme}://192.0.2.${70 + index}:${10_070 + index}`;
  }).join("\n");
  const fake = candidateClient([]);
  let active = 0;
  let maxActive = 0;
  const outcome = await runExitFillPass(
    passInput(fake.client, {
      feeds,
      feedFetch: (async () => new Response(lines, { status: 200 })) as typeof fetch,
      echo: async (input) => {
        active += 1;
        maxActive = Math.max(maxActive, active);
        await new Promise((resolve) => setTimeout(resolve, 15));
        active -= 1;
        return { kind: "ok", ip: echoIpForCandidate(input.candidate!), country: "US" };
      },
    }),
  );
  assert.equal(outcome.status, "completed");
  assert.equal(outcome.candidates, 20);
  assert.equal(outcome.qualified, 20, "feed candidates have no fixed cap");
  assert.equal(maxActive, 8);
});

test("a P2P liveness probe verifies the echoed IP and US country and redacts credentials", async () => {
  const record = {
    ip: "198.51.100.77",
    source: "p2p-residential" as const,
    feed: "stormsia",
    protocol: "socks5" as const,
    host: "192.0.2.77",
    port: 1080,
    country: "United States",
  };
  const proxy = {
    protocol: "socks5" as const,
    host: "192.0.2.77",
    port: 1080,
    username: "probe-user",
    password: "probe-pass",
  };
  const echoResult = async (result: ProbeResult): Promise<ProbeResult> =>
    probeP2pExit({
      record,
      proxy,
      echo: async () => result,
      endpoint: parseProbeEndpoint("http://127.0.0.1/"),
    });
  const same = await echoResult({ kind: "ok", ip: "198.51.100.77", country: "US" });
  assert.deepEqual(same, { kind: "ok", ip: "198.51.100.77", country: "US" });
  const wrongIp = await echoResult({ kind: "ok", ip: "198.51.100.78", country: "US" });
  assert.equal(wrongIp.kind, "mismatch");
  const wrongCountry = await echoResult({ kind: "ok", ip: "198.51.100.77", country: "DE" });
  assert.equal(wrongCountry.kind, "mismatch");
  const tunnel = await echoResult({
    kind: "tunnel",
    detail: "dial failed for probe-user and probe-pass",
  });
  assert.equal(tunnel.kind, "tunnel");
  assert.equal(tunnel.detail?.includes("probe-user"), false);
  assert.equal(tunnel.detail?.includes("probe-pass"), false);
  const thrown = await probeP2pExit({
    record,
    proxy,
    echo: async () => {
      throw new Error("boom probe-pass");
    },
    endpoint: parseProbeEndpoint("http://127.0.0.1/"),
  });
  assert.equal(thrown.kind, "endpoint", "a throwing probe is inconclusive like Tuxler");
  assert.equal(thrown.detail?.includes("probe-pass"), false);
});

test("qualified exit-fill verdicts report US country so proxy memory stays available", async () => {
  const verdicts: ProxyVerdictReport[] = [];
  const fake = candidateClient([candidateRecord("socks5", 81)]);
  const outcome = await runExitFillPass(
    passInput(
      {
        ...fake.client,
        async reportVerdicts(reports) {
          verdicts.push(...reports);
        },
      },
      {
        echo: async (input) => ({
          kind: "ok",
          ip: echoIpForCandidate(input.candidate!),
          country: "US",
        }),
      },
    ),
  );
  assert.equal(outcome.qualified, 1);
  const qualifiedVerdict = verdicts.find((verdict) => verdict.verdict === "unbanned");
  assert.equal(qualifiedVerdict?.country, "US");
  assert.equal(qualifiedVerdict?.exitSource, "p2p-residential");
  assert.equal(qualifiedVerdict?.asnClass, "consumer");
});

test("a slow candidate fetch is cut off by the pass time box and reports time-box", async () => {
  let seenSignal: AbortSignal | undefined;
  const client: ExitFillCandidateClient = {
    fetchExitFillCandidates(_egressKey, signal) {
      seenSignal = signal;
      return new Promise<PoolProxyResponse>((_resolve, reject) => {
        if (signal?.aborted === true) {
          reject(new Error("aborted"));
          return;
        }
        signal?.addEventListener(
          "abort",
          () => reject(new Error("aborted")),
          { once: true },
        );
      });
    },
    async reportVerdicts() {},
  };
  const started = Date.now();
  const outcome = await runExitFillPass(
    passInput(client, {
      timeBoxMs: 60,
      feeds: [],
    }),
  );
  assert.equal(outcome.status, "time-box");
  assert.equal(seenSignal?.aborted, true, "the fetch signal was aborted at the time box");
  assert.ok(Date.now() - started < 1_000, "the pass returned rather than waiting for the fetch");
});

test("feed candidates excluded by the Pool role blocks are skipped before probing", async () => {
  const feeds: SweepFeed[] = [{ name: "stormsia", url: "https://stormsia.example/list.txt" }];
  const probed: string[] = [];
  const fake = candidateClient([]);
  const excludedKey = "socks5:192.0.2.55:1055";
  const outcome = await runExitFillPass(
    passInput(
      {
        ...fake.client,
        async fetchExitFillCandidates(): Promise<PoolProxyResponse> {
          return {
            records: [],
            cooling: [],
            excluded: [excludedKey],
          };
        },
      },
      {
        feeds,
        feedFetch: (async () =>
          new Response("socks5://192.0.2.55:1055\nsocks5://192.0.2.56:1056\n", {
            status: 200,
          })) as typeof fetch,
        echo: async (input) => {
          probed.push(`${input.proxy.host}:${input.proxy.port}`);
          return { kind: "ok", ip: echoIpForCandidate(input.candidate!), country: "US" };
        },
      },
    ),
  );
  assert.equal(outcome.qualified, 1);
  assert.deepEqual(probed, ["192.0.2.56:1056"]);
  assert.equal(fake.verdicts.some((verdict) => verdict.key === excludedKey), false);
});

test("a feed-qualified credentialed proxy is stored with credentials and reused by a later pass", async () => {
  const { applyProxyVerdict, proxyCandidatesForExitFill } = await import(
    "./edge/proxy-memory.ts"
  );
  const { parseProxyVerdictBatch } = await import("./edge/proxy-memory.ts");
  const { DEFAULT_PROXY_SETTINGS } = await import("@tuxpool/protocol");
  const feeds: SweepFeed[] = [{ name: "stormsia", url: "https://stormsia.example/list.txt" }];
  const firstFake = candidateClient([]);
  const first = await runExitFillPass(
    passInput(firstFake.client, {
      feeds,
      feedFetch: (async () =>
        new Response(
          "socks5://reuse-user:reuse-pass@192.0.2.65:1065\n",
          { status: 200 },
        )) as typeof fetch,
      echo: async (input) => ({
        kind: "ok",
        ip: echoIpForCandidate(input.candidate!),
        country: "US",
      }),
    }),
  );
  assert.equal(first.qualified, 1);
  assert.equal(firstFake.verdicts.length > 0, true);
  const lastVerdict = firstFake.verdicts.at(-1);
  assert.equal(lastVerdict?.username, "reuse-user");
  assert.equal(lastVerdict?.password, "reuse-pass");

  const stored: Record<string, import("./edge/proxy-memory.ts").StoredProxyRecord> = {};
  const parsed = parseProxyVerdictBatch({ verdicts: firstFake.verdicts });
  assert.ok(parsed !== null);
  for (const verdict of parsed) {
    applyProxyVerdict(stored, verdict, DEFAULT_PROXY_SETTINGS, Date.now());
  }
  const candidates = proxyCandidatesForExitFill(
    stored,
    DEFAULT_PROXY_SETTINGS,
    Date.now(),
  );
  const memoryRecord = candidates.records.find(
    (record) => record.key === "socks5:192.0.2.65:1065",
  );
  assert.equal(memoryRecord?.username, "reuse-user");
  assert.equal(memoryRecord?.password, "reuse-pass");

  const secondFake = candidateClient(candidates.records);
  const second = await runExitFillPass(
    passInput(secondFake.client, {
      feeds: [],
      echo: async (input) => ({
        kind: "ok",
        ip: echoIpForCandidate(input.candidate!),
        country: "US",
      }),
    }),
  );
  assert.equal(second.qualified, 1, "the remembered credentialed proxy can qualify again");
});

test("a P2P liveness probe passes a proxy-only echo input, not a fake sweep candidate", async () => {
  let seen: import("./tuxler/exit-fill.ts").ExitFillEchoInput | undefined;
  const result = await probeP2pExit({
    record: {
      ip: "198.51.100.77",
      source: "p2p-residential",
      feed: "stormsia",
      protocol: "socks5",
      host: "192.0.2.77",
      port: 1080,
      country: "United States",
    },
    proxy: { protocol: "socks5", host: "192.0.2.77", port: 1080 },
    echo: async (input) => {
      seen = input;
      return { kind: "ok", ip: "198.51.100.77", country: "US" };
    },
    endpoint: parseProbeEndpoint("http://127.0.0.1/"),
  });
  assert.equal(result.kind, "ok");
  assert.equal(seen?.candidate, undefined);
  assert.deepEqual(seen?.proxy, { protocol: "socks5", host: "192.0.2.77", port: 1080 });
});

test("feed candidates stop starting probes at the shared pass time box", async () => {
  const feeds: SweepFeed[] = [{ name: "stormsia", url: "https://stormsia.example/list.txt" }];
  const lines = Array.from({ length: 10 }, (_, index) =>
    `socks5://192.0.2.${120 + index}:${10_120 + index}`,
  ).join("\n");
  const fake = candidateClient([]);
  let active = 0;
  let maxActive = 0;
  const started: string[] = [];
  const outcome = await runExitFillPass(
    passInput(fake.client, {
      feeds,
      feedFetch: (async () => new Response(lines, { status: 200 })) as typeof fetch,
      concurrency: 1,
      timeBoxMs: 75,
      echo: async (input) => {
        active += 1;
        maxActive = Math.max(maxActive, active);
        started.push(input.candidate!.url);
        await new Promise((resolve) => setTimeout(resolve, 45));
        active -= 1;
        return { kind: "ok", ip: echoIpForCandidate(input.candidate!), country: "US" };
      },
    }),
  );
  assert.equal(outcome.status, "time-box");
  assert.equal(active, 0, "in-flight feed probes settled before returning");
  assert.ok(started.length >= 1 && started.length < 10);
  assert.equal(maxActive, 1);
});
