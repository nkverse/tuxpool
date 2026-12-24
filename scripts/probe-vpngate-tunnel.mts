/**
 * Live proof helper: open one tunnel to a non-US VPN Gate node, make one HTTP
 * request through the local microsocks endpoint, and print the address the
 * outside world observes. Used by live-slot.yml in egressMode=vpngate so the
 * evidence explicitly distinguishes traffic carried through the node from a
 * host-route leak. Cleans up every tunnel before exiting.
 *
 *   node --import tsx scripts/probe-vpngate-tunnel.mts [--nodes 5]
 */
import dns from "node:dns/promises";
import net from "node:net";

import { connectViaProxy } from "../src/tuxler/proxy.ts";
import { fetchOwnEgressIp } from "../src/tuxler/sweep.ts";
import { orderVpnGateEgressNodes } from "../src/vpngate/egress-selection.ts";
import { VpnGateProviderClient } from "../src/vpngate/provider.ts";
import {
  createVpnTunnelSupervisor,
  type VpnTunnel,
} from "../src/vpngate/tunnel-supervisor.ts";

function arg(name: string, fallback: string): string {
  const index = process.argv.indexOf(name);
  return index === -1 ? fallback : (process.argv[index + 1] ?? fallback);
}

async function fetchIpThroughTunnel(
  tunnel: VpnTunnel,
  options: { timeoutMs?: number; useTunnelDns?: boolean } = {},
): Promise<string> {
  const timeoutMs = options.timeoutMs ?? 15_000;
  const targetHost =
    options.useTunnelDns === true
      ? "api.ipify.org"
      : (await dns.lookup("api.ipify.org", { family: 4 })).address;
  const socket = await connectViaProxy(tunnel.proxy, { host: targetHost, port: 80 }, timeoutMs);
  try {
    return await new Promise<string>((resolve, reject) => {
      let body = "";
      let settled = false;
      const finish = (error: Error | null): void => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        socket.destroy();
        if (error !== null) {
          reject(error);
          return;
        }
        const split = body.indexOf("\r\n\r\n");
        const payload = split === -1 ? body : body.slice(split + 4);
        const trimmed = payload.trim();
        if (net.isIP(trimmed) === 0) {
          reject(new Error(`echo returned no IP: ${payload.slice(0, 120)}`));
          return;
        }
        resolve(trimmed);
      };
      const timer = setTimeout(() => finish(new Error("echo request timed out")), timeoutMs);
      socket.on("data", (chunk: Buffer) => {
        body += chunk.toString("utf8");
      });
      socket.once("error", (error) => finish(error));
      socket.once("end", () => finish(null));
      socket.once("close", () => finish(null));
      socket.write(
        "GET / HTTP/1.0\r\nHost: api.ipify.org\r\nConnection: close\r\n\r\n",
      );
    });
  } catch (error) {
    socket.destroy();
    throw error;
  }
}

const maxNodes = Math.max(1, Number.parseInt(arg("--nodes", "5"), 10) || 5);
const log = (line: string) => console.log(line);
const provider = new VpnGateProviderClient({ log });
const supervisor = createVpnTunnelSupervisor({ cap: 2, log });

let exitCode = 1;
try {
  const directIp = await fetchOwnEgressIp();
  log(`vpngate proof: directIp=${directIp}`);
  const list = await provider.fetchList();
  if (list.nodes.length === 0) {
    throw new Error(`VPN Gate list unavailable (${list.error ?? list.outcome})`);
  }
  const nonUs = orderVpnGateEgressNodes(list.nodes).filter(
    (node) => node.countryCode.toUpperCase() !== "US",
  );
  log(`vpngate proof: listNodes=${list.nodes.length} nonUsNodes=${nonUs.length} trying=${Math.min(maxNodes, nonUs.length)}`);
  for (const node of nonUs.slice(0, maxNodes)) {
    const acquired = await supervisor.acquireEgress(node);
    if (acquired.status !== "ready") {
      const detail =
        acquired.status === "failed"
          ? `${acquired.reason}: ${acquired.detail}`
          : acquired.status === "refused"
            ? `${acquired.reason}: ${acquired.detail}`
            : `${acquired.reason}: ${acquired.detail}`;
      log(`vpngate proof: node=${node.hostname} country=${node.countryCode} acquire=${acquired.status} detail="${detail.replace(/\s+/g, " ").slice(0, 240)}"`);
      continue;
    }
    const tunnel = acquired.tunnel;
    try {
      const observedIp = await fetchIpThroughTunnel(tunnel);
      const throughNode = observedIp !== directIp;
      log(
        `vpngate proof: tunnel node=${node.hostname} country=${node.countryCode} ` +
          `declaredIp=${node.address} observedIp=${observedIp} ` +
          `throughNode=${throughNode ? "yes" : "no"} ` +
          `localSocks=${tunnel.endpoint.url}`,
      );
      if (throughNode) {
        exitCode = 0;
      } else {
        log("vpngate proof: echo answered with the runner direct egress IP; tunnel did not carry the request");
      }
      if (throughNode) {
        try {
          const dnsIp = await fetchIpThroughTunnel(tunnel, {
            useTunnelDns: true,
            timeoutMs: 8_000,
          });
          log(`vpngate proof: dns-through-tunnel hostname=api.ipify.org observedIp=${dnsIp}`);
        } catch (error) {
          log(
            `vpngate proof: dns-through-tunnel failed: ${
              error instanceof Error ? error.message : String(error)
            }`,
          );
        }
      }
    } catch (error) {
      log(
        `vpngate proof: node=${node.hostname} echo failed: ` +
          `${error instanceof Error ? error.message : String(error)}`,
      );
    }
    await supervisor.release(tunnel);
    if (exitCode === 0) break;
  }
} catch (error) {
  log(`vpngate proof: failed: ${error instanceof Error ? error.message : String(error)}`);
  exitCode = 1;
} finally {
  await supervisor.cleanup();
  log(`vpngate proof: cleanup complete result=${exitCode === 0 ? "ok" : "failed"}`);
}
process.exit(exitCode);
