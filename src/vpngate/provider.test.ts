import assert from "node:assert/strict";
import test from "node:test";

import {
  VPNGATE_CSV_URL,
  VpnGateProviderClient,
  decodeOpenVpnConfig,
  parseVpnGateCsv,
  rankUsVpnGateNodes,
  type VpnGateListOutcome,
  type VpnGateNode,
} from "./provider.ts";

const OPENVPN_CONFIG =
  "client\ndev tun\nproto udp\nremote 192.0.2.10 1194\nnobind\npersist-key\npersist-tun\n";

function encodedConfig(text = OPENVPN_CONFIG): string {
  return Buffer.from(text, "utf8").toString("base64");
}

const HEADER =
  "# HostName,IP,Score,Ping,Speed,CountryLong,CountryShort,NumVpnSessions," +
  "Uptime,TotalUsers,TotalTraffic,LogType,Operator,Message,OpenVPN_ConfigData_Base64";

function csvRow(fields: Partial<Record<string, string>> = {}): string {
  const row = {
    HostName: "us1.vpngate.net",
    IP: "192.0.2.10",
    Score: "120",
    Ping: "25",
    Speed: "50000000",
    CountryLong: "United States",
    CountryShort: "US",
    NumVpnSessions: "4",
    Uptime: "3600",
    TotalUsers: "40",
    TotalTraffic: "1024",
    LogType: "2weeks",
    Operator: "academic",
    Message: "ok",
    OpenVPN_ConfigData_Base64: encodedConfig(),
    ...fields,
  };
  return Object.values(row).join(",");
}

function csv(lines: string[]): string {
  return [
    "*VPN Gate Academic Experiment Project at National Tsing Hua University (Taiwan)*",
    "*",
    "* VPN Gate Public VPN Relay Servers",
    HEADER,
    ...lines,
    "*",
  ].join("\r\n");
}

function node(overrides: Partial<VpnGateNode> = {}): VpnGateNode {
  return {
    hostname: "us1.vpngate.net",
    address: "192.0.2.10",
    score: 100,
    ping: 20,
    speed: 10_000_000,
    country: "United States",
    countryCode: "US",
    sessions: 1,
    uptime: 100,
    users: 1,
    traffic: 100,
    logType: "2weeks",
    operator: "academic",
    message: "ok",
    openVpnConfig: OPENVPN_CONFIG,
    ...overrides,
  };
}

test("parseVpnGateCsv tolerates preamble and header and carries decoded nodes", () => {
  const nodes = parseVpnGateCsv(
    csv([
      csvRow({
        HostName: "us-a.vpngate.net",
        IP: "192.0.2.10",
        Score: "90",
        Ping: "18",
        Speed: "10000000",
        CountryLong: "United States",
        CountryShort: "US",
        NumVpnSessions: "3",
        Uptime: "7200",
        TotalUsers: "12",
        TotalTraffic: "4096",
        LogType: "2weeks",
        Operator: "academic-1",
        Message: '"hello, world"',
      }),
    ]),
  );
  assert.equal(nodes.length, 1);
  const first = nodes[0]!;
  assert.equal(first.hostname, "us-a.vpngate.net");
  assert.equal(first.address, "192.0.2.10");
  assert.equal(first.score, 90);
  assert.equal(first.ping, 18);
  assert.equal(first.speed, 10_000_000);
  assert.equal(first.country, "United States");
  assert.equal(first.countryCode, "US");
  assert.equal(first.sessions, 3);
  assert.equal(first.uptime, 7200);
  assert.equal(first.users, 12);
  assert.equal(first.traffic, 4096);
  assert.equal(first.logType, "2weeks");
  assert.equal(first.operator, "academic-1");
  assert.equal(first.message, "hello, world");
  assert.equal(first.openVpnConfig, OPENVPN_CONFIG);
});

test("parseVpnGateCsv drops malformed addresses, rows and configs without discarding valid rows", () => {
  const nodes = parseVpnGateCsv(
    csv([
      csvRow({ HostName: "good-1.vpngate.net", IP: "192.0.2.11" }),
      csvRow({ HostName: "bad-ip.vpngate.net", IP: "999.0.0.1" }),
      csvRow({ HostName: "bad-ipv6.vpngate.net", IP: "not-an-ip" }),
      csvRow({ HostName: "missing-config.vpngate.net", OpenVPN_ConfigData_Base64: "" }),
      csvRow({
        HostName: "bad-base64.vpngate.net",
        OpenVPN_ConfigData_Base64: "!!!not-base64!!!",
      }),
      csvRow({
        HostName: "not-openvpn.vpngate.net",
        OpenVPN_ConfigData_Base64: encodedConfig("plain text, not a config"),
      }),
      csvRow({
        HostName: "undecodable.vpngate.net",
        OpenVPN_ConfigData_Base64: Buffer.from([0xff, 0xfe, 0x00, 0x01]).toString("base64"),
      }),
      csvRow({ HostName: "bad-ping.vpngate.net", Ping: "fast" }),
      csvRow({ HostName: "bad-score.vpngate.net", Score: "-5" }),
      csvRow({ HostName: "bad-country.vpngate.net", CountryShort: "USA" }),
      csvRow({ HostName: "short-row.vpngate.net" }).split(",").slice(0, 5).join(","),
      csvRow({ HostName: "" }),
      csvRow({ HostName: "good-1.vpngate.net", IP: "192.0.2.99" }),
      csvRow({ HostName: "good-2.vpngate.net", IP: "192.0.2.12" }),
    ]),
  );
  assert.deepEqual(
    nodes.map((entry) => entry.hostname),
    ["good-1.vpngate.net", "good-2.vpngate.net"],
  );
  // First occurrence wins on duplicate hostname.
  assert.equal(nodes[0]!.address, "192.0.2.11");
  assert.equal(nodes[1]!.address, "192.0.2.12");
});

test("decodeOpenVpnConfig rejects missing, malformed and non-OpenVPN payloads", () => {
  assert.equal(decodeOpenVpnConfig(""), null);
  assert.equal(decodeOpenVpnConfig("not base64!?"), null);
  assert.equal(decodeOpenVpnConfig(encodedConfig("hello world")), null);
  assert.equal(
    decodeOpenVpnConfig(Buffer.from([0xff, 0xfe, 0x00]).toString("base64")),
    null,
  );
  assert.equal(decodeOpenVpnConfig(encodedConfig()), OPENVPN_CONFIG);
});

test("rankUsVpnGateNodes covers all tie-breaks and excludes non-US nodes", () => {
  const ranked = rankUsVpnGateNodes([
    node({ hostname: "jp-high.vpngate.net", countryCode: "JP", country: "Japan", score: 999 }),
    node({ hostname: "score-low.vpngate.net", score: 80, ping: 1 }),
    node({ hostname: "score-high.vpngate.net", score: 120, ping: 999 }),
    node({ hostname: "ping-slow.vpngate.net", score: 100, ping: 50 }),
    node({ hostname: "ping-fast.vpngate.net", score: 100, ping: 10, uptime: 100 }),
    node({ hostname: "uptime-low.vpngate.net", score: 100, ping: 10, uptime: 50 }),
    node({ hostname: "host-b.vpngate.net", score: 100, ping: 10, uptime: 200 }),
    node({ hostname: "host-a.vpngate.net", score: 100, ping: 10, uptime: 200 }),
    node({ hostname: "uptime-high.vpngate.net", score: 100, ping: 10, uptime: 300 }),
  ]);
  assert.deepEqual(
    ranked.map((entry) => entry.hostname),
    [
      "score-high.vpngate.net",
      "uptime-high.vpngate.net",
      "host-a.vpngate.net",
      "host-b.vpngate.net",
      "ping-fast.vpngate.net",
      "uptime-low.vpngate.net",
      "ping-slow.vpngate.net",
      "score-low.vpngate.net",
    ],
  );
});

test("VpnGateProviderClient returns last good list on failures and reports outcomes", async () => {
  const requested: string[] = [];
  let response: () => Promise<Response> = async () => new Response(csv([csvRow()]), { status: 200 });
  const client = new VpnGateProviderClient({
    fetchImpl: (async (input: string | URL | Request) => {
      requested.push(String(input));
      return response();
    }) as typeof fetch,
    now: () => 1234,
  });

  const first = await client.fetchList();
  const firstOutcome: VpnGateListOutcome = first.outcome;
  assert.equal(requested[0], VPNGATE_CSV_URL);
  assert.equal(firstOutcome, "fresh");
  assert.equal(first.error, null);
  assert.equal(first.lastGoodAt, 1234);
  assert.equal(first.nodes.length, 1);

  response = async () => new Response("down", { status: 503 });
  const second = await client.fetchList();
  assert.equal(second.outcome, "cached");
  assert.equal(second.error, "HTTP 503");
  assert.equal(second.lastGoodAt, 1234);
  assert.deepEqual(second.nodes, first.nodes);

  response = async () => {
    throw new Error("secret-url-token");
  };
  const third = await client.fetchList();
  assert.equal(third.outcome, "cached");
  assert.notEqual(third.error, null);
  assert.equal(third.error?.includes("secret-url-token"), false);
  assert.deepEqual(third.nodes, first.nodes);

  response = async () => new Response("<html>not csv</html>", { status: 200 });
  const fourth = await client.fetchList();
  assert.equal(fourth.outcome, "cached");
  assert.deepEqual(fourth.nodes, first.nodes);
});

test("VpnGateProviderClient returns an empty list when no good list exists", async () => {
  const logs: string[] = [];
  const client = new VpnGateProviderClient({
    fetchImpl: (async () => new Response("nope", { status: 502 })) as typeof fetch,
    log: (line) => logs.push(line),
  });
  const failed = await client.fetchList();
  assert.equal(failed.outcome, "empty");
  assert.equal(failed.error, "HTTP 502");
  assert.deepEqual(failed.nodes, []);
  assert.equal(failed.lastGoodAt, null);

  const malformedClient = new VpnGateProviderClient({
    fetchImpl: (async () => new Response(csv([]), { status: 200 })) as typeof fetch,
  });
  const malformed = await malformedClient.fetchList();
  assert.equal(malformed.outcome, "empty");
  assert.deepEqual(malformed.nodes, []);
});
