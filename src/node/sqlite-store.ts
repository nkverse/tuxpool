/**
 * Node persistence for the single Pool document and its alarm time.
 *
 * One SQLite file on the mounted data folder holds the whole `pool` document
 * and the armed alarm timestamp. Every persist is one atomic transaction on the
 * document row, and WAL keeps readers and the single writer from fighting.
 * The interface stays small and separate from SQLite so another store can be
 * swapped in later.
 */
import { mkdirSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";

interface SqliteStatement {
  get(...params: unknown[]): unknown;
  run(...params: unknown[]): unknown;
}

interface SqliteDatabase {
  exec(sql: string): void;
  prepare(sql: string): SqliteStatement;
  close(): void;
}

const require = createRequire(import.meta.url);
const { DatabaseSync } = require("node:sqlite") as {
  DatabaseSync: new (path: string) => SqliteDatabase;
};

/** Persistence behind the Node Pool runtime: one document plus its alarm. */
export interface PoolDocumentStore {
  /** The stored `pool` document, or `undefined` when none was written yet. */
  getPool(): Promise<unknown>;
  /** Replace the stored `pool` document in one atomic transaction. */
  putPool(value: unknown): Promise<void>;
  /** The stored alarm time in epoch ms, or `null` when none is armed. */
  getAlarm(): Promise<number | null>;
  /** Persist the alarm time. */
  setAlarm(at: number): Promise<void>;
  /** Flush and close the underlying database. */
  close(): void;
}

/** SQLite-backed document store used by the self-hosted Node server. */
export class SqlitePoolDocumentStore implements PoolDocumentStore {
  private readonly db: SqliteDatabase;

  constructor(readonly filePath: string) {
    mkdirSync(path.dirname(filePath), { recursive: true });
    this.db = new DatabaseSync(filePath);
    this.db.exec("PRAGMA journal_mode = WAL");
    this.db.exec("PRAGMA synchronous = FULL");
    this.db.exec("PRAGMA busy_timeout = 5000");
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS pool_document (
        id INTEGER PRIMARY KEY CHECK (id = 1),
        document TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS pool_alarm (
        id INTEGER PRIMARY KEY CHECK (id = 1),
        at INTEGER NOT NULL
      );
    `);
  }

  async getPool(): Promise<unknown> {
    const row = this.db
      .prepare("SELECT document FROM pool_document WHERE id = 1")
      .get() as { document?: unknown } | undefined;
    if (row === undefined || typeof row.document !== "string") return undefined;
    return JSON.parse(row.document) as unknown;
  }

  async putPool(value: unknown): Promise<void> {
    // Serialize before opening the transaction so a bad value writes nothing.
    const document = JSON.stringify(value);
    this.transaction(() => {
      this.db
        .prepare(
          "INSERT INTO pool_document (id, document) VALUES (1, ?) " +
            "ON CONFLICT(id) DO UPDATE SET document = excluded.document",
        )
        .run(document);
    });
  }

  async getAlarm(): Promise<number | null> {
    const row = this.db
      .prepare("SELECT at FROM pool_alarm WHERE id = 1")
      .get() as { at?: unknown } | undefined;
    return row !== undefined && typeof row.at === "number" ? row.at : null;
  }

  async setAlarm(at: number): Promise<void> {
    if (!Number.isFinite(at)) throw new Error("alarm time must be a finite number");
    this.transaction(() => {
      this.db
        .prepare(
          "INSERT INTO pool_alarm (id, at) VALUES (1, ?) " +
            "ON CONFLICT(id) DO UPDATE SET at = excluded.at",
        )
        .run(at);
    });
  }

  close(): void {
    try {
      this.db.exec("PRAGMA wal_checkpoint(TRUNCATE)");
    } finally {
      this.db.close();
    }
  }

  private transaction(run: () => void): void {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      run();
      this.db.exec("COMMIT");
    } catch (error) {
      try {
        this.db.exec("ROLLBACK");
      } catch {
        // The original failure is the one worth reporting.
      }
      throw error;
    }
  }
}
