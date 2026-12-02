/**
 * The pool registry as a GitHub document.
 *
 * What matters here is that concurrent runners compose instead of overwriting
 * each other: a write that loses the SHA race is replayed on a fresh read. The
 * rest mirrors `MemoryRegistry` — the duplicate rule comes from `reconcile`, and
 * a refresh never resets `firstSeen`, so a long-held exit keeps its seniority.
 */
import assert from "node:assert/strict";
import test from "node:test";

import { GitHubRegistry } from "./github-registry.ts";
import type { ExitRecord } from "./registry.ts";

const OWNER = "acme";
const REPO = "tuxpool";
const TOKEN = "secret-token";

function exit(over: Partial<ExitRecord> = {}): ExitRecord {
  return {
    ip: "1.1.1.1",
    port: 30_000,
    country: "United States",
    city: "Springfield",
    slot: "slot-0",
    bucket: "203.0.113.9",
    live: true,
    firstSeen: 1_000,
    lastSeen: 1_000,
    ...over,
  };
}

interface PutBody {
  message?: string;
  content?: string;
  branch?: string;
  sha?: string;
}

interface FakeFile {
  text: string;
  sha: string;
}

interface FakeOptions {
  owner?: string;
  repo?: string;
  branch?: string;
  defaultBranch?: string;
  branchExists?: boolean;
}

function toUrl(input: string | URL | Request): URL {
  if (typeof input === "string") return new URL(input);
  if (input instanceof URL) return input;
  return new URL(input.url);
}

/**
 * An in-memory stand-in for the GitHub endpoints the registry uses. It enforces
 * the real compare-and-swap rule: a PUT whose `sha` is not the current blob SHA
 * is rejected with 422. `injectOnNextPut` plays the role of a competing runner
 * that commits between our read and our write.
 */
function createFakeGitHub(options: FakeOptions = {}) {
  const owner = options.owner ?? OWNER;
  const repo = options.repo ?? REPO;
  const branch = options.branch ?? "pool-state";
  const defaultBranch = options.defaultBranch ?? "main";

  const refs = new Map<string, string>([[defaultBranch, "default-head"]]);
  if (options.branchExists) refs.set(branch, "default-head");

  const files = new Map<string, FakeFile>();
  const requests: string[] = [];
  const authorizations: string[] = [];
  let shaSeq = 0;
  let putAttempts = 0;
  let conflicts = 0;
  let repoReads = 0;
  let injected: ExitRecord[] | null = null;

  const prefix = `/repos/${owner}/${repo}`;
  const nextSha = () => `blob-${++shaSeq}`;
  const fileKey = (on: string, path: string) => `${on}:${path}`;
  const json = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

  const putFile = (key: string, on: string, body: PutBody): Response => {
    putAttempts += 1;

    if (injected !== null) {
      // A competing runner's commit lands first, so the SHA we sent is stale.
      const current = files.get(key);
      const doc =
        current === undefined
          ? { version: 1, updatedAt: 0, exits: [] as ExitRecord[] }
          : (JSON.parse(current.text) as { exits: ExitRecord[] });
      doc.exits.push(...injected);
      injected = null;
      files.set(key, { text: JSON.stringify(doc), sha: nextSha() });
      conflicts += 1;
      return json({ message: "sha is stale" }, 422);
    }

    const current = files.get(key);
    if (body.sha !== undefined && current?.sha !== body.sha) {
      conflicts += 1;
      return json({ message: "sha does not match" }, 422);
    }
    if (body.sha === undefined && current !== undefined) {
      conflicts += 1;
      return json({ message: "sha is required for an existing file" }, 422);
    }
    if (!refs.has(on)) return json({ message: "Branch not found" }, 404);

    const sha = nextSha();
    files.set(key, { text: Buffer.from(String(body.content), "base64").toString("utf8"), sha });
    return json({ content: { sha } }, current === undefined ? 201 : 200);
  };

  const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = toUrl(input);
    const method = (init?.method ?? "GET").toUpperCase();
    requests.push(`${method} ${url.pathname}${url.search}`);
    authorizations.push(new Headers(init?.headers).get("authorization") ?? "");

    const rest = url.pathname.slice(prefix.length);

    if (rest === "" && method === "GET") {
      repoReads += 1;
      return json({ default_branch: defaultBranch });
    }

    if (rest === "/git/refs" && method === "POST") {
      const body = JSON.parse(String(init?.body ?? "{}")) as { ref?: string; sha?: string };
      const name = String(body.ref ?? "").replace(/^refs\/heads\//, "");
      if (refs.has(name)) return json({ message: "Reference already exists" }, 422);
      refs.set(name, String(body.sha));
      return json({ ref: body.ref, object: { sha: body.sha } }, 201);
    }

    if (rest.startsWith("/git/ref/heads/") && method === "GET") {
      const name = decodeURIComponent(rest.slice("/git/ref/heads/".length));
      const sha = refs.get(name);
      if (sha === undefined) return json({ message: "Not Found" }, 404);
      return json({ ref: `refs/heads/${name}`, object: { sha } });
    }

    if (rest.startsWith("/contents/")) {
      const path = decodeURIComponent(rest.slice("/contents/".length));

      if (method === "GET") {
        const on = url.searchParams.get("ref") ?? defaultBranch;
        if (!refs.has(on)) return json({ message: "No commit found for the ref" }, 404);
        const file = files.get(fileKey(on, path));
        if (file === undefined) return json({ message: "Not Found" }, 404);
        return json({
          content: Buffer.from(file.text, "utf8").toString("base64"),
          encoding: "base64",
          sha: file.sha,
        });
      }

      if (method === "PUT") {
        const body = JSON.parse(String(init?.body ?? "{}")) as PutBody;
        const on = body.branch ?? defaultBranch;
        return putFile(fileKey(on, path), on, body);
      }
    }

    return json({ message: `unhandled ${method} ${url.pathname}` }, 500);
  }) as typeof fetch;

  return {
    fetchImpl,
    requests,
    authorizations,
    get putAttempts() {
      return putAttempts;
    },
    get conflicts() {
      return conflicts;
    },
    get repoReads() {
      return repoReads;
    },
    hasBranch(name = branch) {
      return refs.has(name);
    },
    injectOnNextPut(...records: ExitRecord[]) {
      injected = [...records];
    },
    read(on = branch, path = "registry.json"): { updatedAt: number; exits: ExitRecord[] } | undefined {
      const file = files.get(fileKey(on, path));
      return file === undefined ? undefined : JSON.parse(file.text);
    },
  };
}

type Server = ReturnType<typeof createFakeGitHub>;

function registryOn(server: Server): GitHubRegistry {
  return new GitHubRegistry({
    token: TOKEN,
    owner: OWNER,
    repo: REPO,
    fetchImpl: server.fetchImpl,
  });
}

test("two exits with the same IP settle on the older live copy", async () => {
  const server = createFakeGitHub();
  const registry = registryOn(server);

  const first = await registry.register(exit({ ip: "9.9.9.9", slot: "slot-0", firstSeen: 100 }), 100);
  const second = await registry.register(
    exit({ ip: "9.9.9.9", port: 30_001, slot: "slot-1", firstSeen: 200 }),
    200,
  );

  assert.equal(first.status, "kept");
  assert.equal(second.status, "shadowed");
  assert.deepEqual(second.evicted.map((record) => record.slot), ["slot-1"]);
  assert.deepEqual((await registry.list()).map((record) => record.slot), ["slot-0"]);
  assert.ok(server.authorizations.every((value) => value === `Bearer ${TOKEN}`));
});

test("a live newcomer takes over a dead holder", async () => {
  const server = createFakeGitHub();
  const registry = registryOn(server);

  await registry.register(exit({ ip: "9.9.9.9", slot: "slot-0", live: false }), 100);
  const result = await registry.register(
    exit({ ip: "9.9.9.9", port: 30_001, slot: "slot-1", live: true, firstSeen: 200 }),
    200,
  );

  assert.equal(result.status, "kept");
  assert.deepEqual(result.evicted.map((record) => record.slot), ["slot-0"]);
  assert.deepEqual((await registry.list()).map((record) => record.slot), ["slot-1"]);
});

test("a stale-SHA write is replayed on a fresh read, losing no update", async () => {
  const server = createFakeGitHub();
  const registry = registryOn(server);
  // Another runner commits between our read and our PUT.
  server.injectOnNextPut(exit({ ip: "7.7.7.7", slot: "slot-9", firstSeen: 50 }));

  const result = await registry.register(exit({ ip: "9.9.9.9", slot: "slot-0", firstSeen: 100 }), 100);

  assert.equal(result.status, "kept");
  assert.equal(server.conflicts, 1);
  assert.equal(server.putAttempts, 2);

  const stored = server.read();
  assert.ok(stored);
  assert.deepEqual(stored.exits.map((record) => record.ip).sort(), ["7.7.7.7", "9.9.9.9"]);
  assert.equal((await registry.list()).length, 2);
});

test("heartbeat refreshes only the matching slot", async () => {
  const server = createFakeGitHub();
  const registry = registryOn(server);

  await registry.register(exit({ slot: "slot-0" }), 1_000);
  await registry.register(exit({ ip: "2.2.2.2", slot: "slot-1" }), 1_000);

  await registry.heartbeat("slot-0", 5_000);

  const lastSeen = new Map((await registry.list()).map((record) => [record.slot, record.lastSeen]));
  assert.equal(lastSeen.get("slot-0"), 5_000);
  assert.equal(lastSeen.get("slot-1"), 1_000);
});

test("prune drops a runner that stopped reporting", async () => {
  const server = createFakeGitHub();
  const registry = registryOn(server);

  await registry.register(exit({ slot: "slot-0" }), 1_000);
  await registry.register(exit({ ip: "2.2.2.2", slot: "slot-1" }), 9_000);

  const dropped = await registry.prune(1_000, 10_000);

  assert.deepEqual(dropped.map((record) => record.slot), ["slot-0"]);
  assert.deepEqual((await registry.list()).map((record) => record.slot), ["slot-1"]);
});

test("a missing registry file lists as empty and creates the branch once", async () => {
  const server = createFakeGitHub();
  const registry = registryOn(server);

  assert.deepEqual(await registry.list(), []);
  assert.ok(server.hasBranch());
  assert.equal(server.repoReads, 1);

  assert.deepEqual(await registry.list(), []);
  assert.equal(server.repoReads, 1);
});

test("a refresh keeps the original firstSeen for the same ip:port", async () => {
  const server = createFakeGitHub();
  const registry = registryOn(server);

  await registry.register(exit({ ip: "9.9.9.9", slot: "slot-0", firstSeen: 1_000 }), 1_000);
  const refreshed = await registry.register(
    exit({ ip: "9.9.9.9", slot: "slot-0", firstSeen: 9_999 }),
    2_000,
  );

  assert.equal(refreshed.status, "kept");
  const [stored] = await registry.list();
  assert.equal(stored.firstSeen, 1_000);
  assert.equal(stored.lastSeen, 2_000);

  // Because the refresh did not make the held exit look new, the fresher
  // duplicate still loses.
  const challenger = await registry.register(
    exit({ ip: "9.9.9.9", port: 30_001, slot: "slot-1", firstSeen: 5_000 }),
    3_000,
  );
  assert.equal(challenger.status, "shadowed");
});
