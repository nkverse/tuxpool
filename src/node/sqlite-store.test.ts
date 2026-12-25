import assert from "node:assert/strict";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { SqlitePoolDocumentStore } from "./sqlite-store.ts";

const require = createRequire(import.meta.url);
const { DatabaseSync } = require("node:sqlite") as {
  DatabaseSync: new (file: string) => {
    prepare(sql: string): { get(): unknown };
    close(): void;
  };
};

async function tempDir(): Promise<string> {
  return mkdtemp(path.join(os.tmpdir(), "tuxpool-sqlite-store-"));
}

test("SQLite store keeps the pool document and alarm across a reopen in WAL mode", async () => {
  const dir = await tempDir();
  const file = path.join(dir, "tuxpool.sqlite");
  try {
    const store = new SqlitePoolDocumentStore(file);
    assert.equal(await store.getPool(), undefined);
    assert.equal(await store.getAlarm(), null);

    await store.putPool({ version: 2, exits: { a: { ip: "203.0.113.1" } } });
    await store.setAlarm(1_234_567);
    assert.deepEqual(await store.getPool(), {
      version: 2,
      exits: { a: { ip: "203.0.113.1" } },
    });
    assert.equal(await store.getAlarm(), 1_234_567);

    const probe = new DatabaseSync(file);
    const mode = probe.prepare("PRAGMA journal_mode").get() as { journal_mode?: unknown };
    probe.close();
    assert.equal(String(mode.journal_mode).toLowerCase(), "wal");

    await store.putPool({ version: 2, exits: {} });
    await store.setAlarm(7_654_321);
    store.close();

    const reopened = new SqlitePoolDocumentStore(file);
    assert.deepEqual(await reopened.getPool(), { version: 2, exits: {} });
    assert.equal(await reopened.getAlarm(), 7_654_321);
    reopened.close();

    const entries = await readdir(dir);
    assert.ok(
      entries.every((name) => name === "tuxpool.sqlite" || name.startsWith("tuxpool.sqlite-")),
      `only SQLite files live beside the database: ${entries.join(", ")}`,
    );
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("a failed document write leaves the previous document intact", async () => {
  const dir = await tempDir();
  const file = path.join(dir, "tuxpool.sqlite");
  try {
    const store = new SqlitePoolDocumentStore(file);
    await store.putPool({ version: 2, marker: "before" });
    await assert.rejects(store.putPool({ broken: 1n }));
    assert.deepEqual(await store.getPool(), { version: 2, marker: "before" });
    await assert.rejects(store.setAlarm(Number.NaN));
    assert.equal(await store.getAlarm(), null);
    store.close();
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
