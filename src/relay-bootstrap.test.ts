/**
 * Guards the checked-in Gateway relay bootstrap and its runbook.
 *
 * The bootstrap is the only artefact that turns a fresh host into a relay, and
 * no runtime test in this repository can execute cloud-init. A secret in the
 * template, a forwarding rule that drifts from the tunnel's arguments, or a
 * firewall that opens the SOCKS port would therefore ship unproven. This file
 * reads the config as a contract: no secret, key-only SSH, loopback-only
 * reverse forwards, one admin local forward, a default-deny firewall with only
 * SSH public, and a runbook that names the recovery paths.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const repo = join(here, "..");
const bootstrap = readFileSync(join(repo, "deploy", "gateway-relay", "cloud-init.yaml"), "utf8");
const runbook = readFileSync(join(repo, "deploy", "gateway-relay", "runbook.md"), "utf8");

const SSH_CONFIG = "/etc/ssh/sshd_config.d/10-tuxpool-relay.conf";
const ENV_FILE = "/etc/tuxpool/relay.env";

function lines(): string[] {
  return bootstrap.split("\n");
}

/** The line index of a `write_files` entry's `path:` key. */
function writeFileStart(path: string): number {
  const index = lines().findIndex((line) =>
    new RegExp(`^\\s*(?:-\\s+)?path:\\s*${path.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}$`).test(line),
  );
  assert.notEqual(index, -1, `cloud-init must write ${path}`);
  return index;
}

/** The dedented `content: |` block of a `write_files` entry. */
function writeFileContent(path: string): string {
  const source = lines();
  const start = writeFileStart(path);
  const contentStart = source.findIndex(
    (line, index) => index > start && line.trim() === "content: |",
  );
  assert.notEqual(contentStart, -1, `${path} must have a content block`);

  const body: string[] = [];
  for (let index = contentStart + 1; index < source.length; index += 1) {
    const line = source[index] ?? "";
    const indent = line.match(/^\s*/)?.[0].length ?? 0;
    const contentIndent = source[contentStart]?.match(/^\s*/)?.[0].length ?? 0;
    if (line.trim() !== "" && indent <= contentIndent) break;
    body.push(line);
  }

  const indents = body
    .filter((line) => line.trim() !== "")
    .map((line) => line.match(/^\s*/)?.[0].length ?? 0);
  const trim = indents.length === 0 ? 0 : Math.min(...indents);
  return body.map((line) => line.slice(Math.min(trim, line.length))).join("\n");
}

/** A scalar property of a `write_files` entry, with quotes removed. */
function writeFileProperty(path: string, name: string): string | undefined {
  const source = lines();
  const start = writeFileStart(path);
  for (let index = start; index < source.length; index += 1) {
    const line = source[index] ?? "";
    if (index > start && /^\s*-\s+path:/.test(line)) return undefined;
    const match = new RegExp(`^\\s*${name}:\\s*(.*)$`).exec(line);
    if (match !== null) return (match[1] ?? "").replace(/^['"]|['"]$/g, "");
  }
  return undefined;
}

/** The first value of every sshd keyword, lowercased key, later duplicates ignored. */
function settings(config: string): Map<string, string> {
  const result = new Map<string, string>();
  for (const raw of config.split("\n")) {
    const line = raw.replace(/#.*/, "").trim();
    if (line === "") continue;
    const [key, ...rest] = line.split(/\s+/);
    if (key === undefined) continue;
    const name = key.toLowerCase();
    if (!result.has(name)) result.set(name, rest.join(" "));
  }
  return result;
}

const sshdConfig = writeFileContent(SSH_CONFIG);
const global = settings(sshdConfig.split(/^Match\s/m)[0] ?? "");
const matchStart = sshdConfig.split("\n").findIndex((line) => /^Match\s+User\s+tunnel$/i.test(line.trim()));
assert.notEqual(matchStart, -1, "the sshd drop-in must restrict the tunnel account in a Match block");
const tunnel = settings(sshdConfig.split("\n").slice(matchStart).join("\n"));

test("the bootstrap template embeds no secret", () => {
  assert.doesNotMatch(bootstrap, /BEGIN [A-Z ]*PRIVATE KEY/);
  assert.doesNotMatch(bootstrap, /AAAA[A-Za-z0-9+/]{20,}/);
  assert.doesNotMatch(bootstrap, /\b(?:ghp_|github_pat_|sk-)[A-Za-z0-9_-]{16,}/);
  assert.doesNotMatch(bootstrap, /--auth-key/);

  for (const line of bootstrap.split("\n")) {
    const assignment = /^\s*([A-Z][A-Z0-9_]*(?:TOKEN|SECRET|PASSWORD|KEY)[A-Z0-9_]*)=(.*)$/.exec(line);
    if (assignment !== null) {
      assert.equal(
        (assignment[2] ?? "").trim(),
        "",
        `${assignment[1]} must be empty in the template, not a checked-in secret`,
      );
    }
  }
});

test("sshd refuses root, password, agent and X11 logins", () => {
  assert.equal(global.get("permitrootlogin"), "no");
  assert.equal(global.get("passwordauthentication"), "no");
  assert.equal(global.get("kbdinteractiveauthentication"), "no");
  assert.equal(global.get("pubkeyauthentication"), "yes");
  assert.equal(global.get("permitemptypasswords"), "no");
  assert.equal(global.get("authenticationmethods"), "publickey");
  assert.equal(global.get("x11forwarding"), "no");
  assert.equal(global.get("allowagentforwarding"), "no");
  assert.equal(global.get("permittunnel"), "no");
});

test("the tunnel account may forward only loopback reverse ports and the admin local port", () => {
  assert.equal(tunnel.get("allowtcpforwarding"), "yes");
  assert.equal(tunnel.get("gatewayports"), "no");
  assert.equal(tunnel.get("permittunnel"), "no");
  assert.equal(tunnel.get("allowagentforwarding"), "no");
  assert.equal(tunnel.get("x11forwarding"), "no");
  assert.equal(tunnel.get("permittty"), "no");
  assert.equal(tunnel.get("maxsessions"), "0");

  const listen = tunnel.get("permitlisten") ?? "";
  assert.match(listen, /(?:^|\s)127\.0\.0\.1:\*(?:\s|$)/);
  // The v1 tunnel requests no listen host, which sshd calls "localhost".
  assert.match(listen, /(?:^|\s)localhost:\*(?:\s|$)/);
  assert.equal(tunnel.get("permitopen"), "127.0.0.1:8787");
});

test("the environment file is mode 600, private by default, and carries no secret", () => {
  const env = writeFileContent(ENV_FILE);
  assert.equal(writeFileProperty(ENV_FILE, "permissions"), "0600");
  assert.equal(writeFileProperty(ENV_FILE, "owner"), "root:root");
  assert.match(env, /^RELAY_BIND_MODE=private$/m);
  assert.match(env, /^RELAY_BIND_HOST=$/m);
  assert.match(env, /^RELAY_PUBLIC_BIND=0$/m);
  assert.match(env, /^RELAY_SOCKS_PORT=1080$/m);
  assert.match(env, /^RELAY_ADMIN_PORT=8787$/m);
  assert.match(env, /^RELAY_TOKEN=$/m);
});

test("the admin local forward matches the environment file's admin port", () => {
  const env = writeFileContent(ENV_FILE);
  const port = /^RELAY_ADMIN_PORT=(\d+)$/m.exec(env)?.[1];
  assert.equal(port, "8787");
  assert.equal(tunnel.get("permitopen"), `127.0.0.1:${port}`);
});

test("the firewall defaults to deny and exposes only SSH publicly", () => {
  assert.match(bootstrap, /ufw default deny incoming/);
  assert.match(bootstrap, /ufw default allow outgoing/);
  assert.match(bootstrap, /ufw allow 22\/tcp/);
  assert.match(bootstrap, /ufw --force enable/);

  const socksRules = bootstrap
    .split("\n")
    .filter((line) => /ufw allow/.test(line) && /1080/.test(line));
  assert.equal(socksRules.length, 1, "the SOCKS port must have exactly one allow rule");
  assert.match(socksRules[0] ?? "", /ufw allow in on tailscale0 to any port 1080 proto tcp/);
  assert.doesNotMatch(bootstrap, /ufw allow 1080/);
});

test("the bootstrap creates the Router paths and starts no Router unit", () => {
  assert.match(bootstrap, /\/srv\/tuxpool\/relay/);
  assert.match(bootstrap, /\/etc\/tuxpool\/relay\.env/);
  assert.match(bootstrap, /chmod 600 \/etc\/tuxpool\/relay\.env/);
  assert.doesNotMatch(bootstrap, /tuxpool-relay\.service|tuxpool-router/);
  assert.doesNotMatch(bootstrap, /ExecStart=.*(?:router|relay)/i);
});

test("Node 22 is installed by the template", () => {
  assert.match(bootstrap, /node_22\.x/);
  assert.match(bootstrap, /process\.versions\.node/);
});

test("the runbook covers update, rebuild, Tailscale, rotation, rollback and the free tier", () => {
  assert.match(runbook, /npm run relay:push/i);
  assert.match(runbook, /\/v1\/version/);
  assert.match(runbook, /tuxpool-router/);
  assert.match(runbook, /systemd unit/i);
  for (const topic of [
    "Update the Router",
    "Rebuild",
    "Tailscale",
    "SSH key rotation",
    "Route token rotation",
    "Rollback",
    "free tier",
    "public bind",
  ]) {
    assert.match(runbook, new RegExp(topic, "i"), `the runbook must cover: ${topic}`);
  }
});

test("the runbook's checks quote the template's rules", () => {
  assert.match(runbook, /sshd -T/);
  assert.match(runbook, /permitlisten 127\.0\.0\.1:\* localhost:\*/i);
  assert.match(runbook, /permitopen 127\.0\.0\.1:8787/i);
  assert.match(runbook, /ufw allow in on tailscale0 to any port 1080 proto tcp/);
  assert.match(runbook, /ufw allow 22\/tcp/);
  assert.match(runbook, /\/etc\/tuxpool\/relay\.env/);
  assert.match(runbook, /\/srv\/tuxpool\/relay/);
  assert.match(runbook, /npm ci/);
});
