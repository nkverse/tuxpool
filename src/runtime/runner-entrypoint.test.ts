/**
 * Runner container entrypoint contract: a relay SSH key passed through env is
 * written to a mode-600 file, TUXPOOL_RELAY_KEY_PATH is exported, the raw key
 * env is removed for the child process, and no credential is logged. A mounted
 * key file is preserved and pointed to when no key env is supplied.
 */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";

const dockerDir = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../../docker",
);
const entrypoint = path.join(dockerDir, "runner-entrypoint.sh");
const runnerDockerfile = path.join(dockerDir, "runner.Dockerfile");

test("the production Runner image keeps the production command and omits the probe", () => {
  const dockerfile = readFileSync(runnerDockerfile, "utf8");
  assert.doesNotMatch(
    dockerfile,
    /runner-probe/,
    "the probe stays out of the production Runner image",
  );
  assert.match(
    dockerfile,
    /^CMD \["node", "--import", "tsx", "scripts\/runner\.mts"\]$/m,
    "the production default command is the runner entry point",
  );
});

test("runner entrypoint writes an env relay key to a mode-600 file without logging it", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "tuxpool-runner-entry-"));
  try {
    const keyPath = path.join(dir, "run", "relay_key");
    const key = "-----BEGIN OPENSSH PRIVATE KEY-----\nTESTKEY\n-----END OPENSSH PRIVATE KEY-----";
    const result = spawnSync(
      "sh",
      [
        entrypoint,
        "sh",
        "-c",
        'printf "%s" "$TUXPOOL_RELAY_KEY_PATH"; if [ -n "${TUXPOOL_RELAY_SSH_KEY+x}" ]; then printf "leaked-env"; fi',
      ],
      {
        env: {
          PATH: process.env.PATH ?? "/usr/bin:/bin",
          TUXPOOL_RELAY_SSH_KEY: key,
          TUXPOOL_RELAY_KEY_PATH: keyPath,
        },
        encoding: "utf8",
      },
    );
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stdout, keyPath);
    assert.equal(result.stderr, "");
    assert.equal(await readFile(keyPath, "utf8"), `${key}\n`);
    assert.equal((await stat(keyPath)).mode & 0o777, 0o600);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("runner entrypoint preserves a mounted relay key file without a key env", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "tuxpool-runner-entry-"));
  try {
    const keyPath = path.join(dir, "mounted_key");
    const key = "-----BEGIN OPENSSH PRIVATE KEY-----\nMOUNTED\n-----END OPENSSH PRIVATE KEY-----\n";
    await writeFile(keyPath, key, { mode: 0o600 });
    const result = spawnSync(
      "sh",
      [
        entrypoint,
        "sh",
        "-c",
        'printf "%s" "$TUXPOOL_RELAY_KEY_PATH"; if [ -n "${TUXPOOL_RELAY_SSH_KEY+x}" ]; then printf "leaked-env"; fi',
      ],
      {
        env: {
          PATH: process.env.PATH ?? "/usr/bin:/bin",
          TUXPOOL_RELAY_KEY_PATH: keyPath,
        },
        encoding: "utf8",
      },
    );
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stdout, keyPath);
    assert.equal(result.stderr, "");
    assert.equal(await readFile(keyPath, "utf8"), key);
    assert.equal((await stat(keyPath)).mode & 0o777, 0o600);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
