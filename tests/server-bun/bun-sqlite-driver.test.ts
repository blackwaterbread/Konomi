import { afterEach, describe, expect, test } from "bun:test";
import fs from "fs";
import os from "os";
import path from "path";
import { openBunSqlite } from "../../src/server/lib/bun-sqlite-driver";
import type { RawSqliteDb } from "../../src/core/lib/db";

// Core's DB module is stateful and bun test shares modules across files, so
// everything that goes through core lives in sqlite-mode.test.ts. This file
// only exercises the raw wrapper.

let dir: string;
let db: RawSqliteDb | null = null;

function open(): RawSqliteDb {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "konomi-bun-driver-"));
  db = openBunSqlite(path.join(dir, "test.db"));
  return db;
}

afterEach(() => {
  db?.close();
  db = null;
  fs.rmSync(dir, { recursive: true, force: true });
});

describe("openBunSqlite", () => {
  test("exec runs every statement of a multi-statement script", () => {
    const raw = open();
    // The migration runner passes a whole migration.sql to exec().
    raw.exec(`
      CREATE TABLE "Parent" ("id" INTEGER NOT NULL PRIMARY KEY);
      -- a comment between statements
      CREATE TABLE "Child" (
        "id" INTEGER NOT NULL PRIMARY KEY,
        "parentId" INTEGER NOT NULL,
        CONSTRAINT "Child_parentId_fkey" FOREIGN KEY ("parentId") REFERENCES "Parent" ("id") ON DELETE CASCADE
      );
      INSERT INTO "Parent" ("id") VALUES (1);
      INSERT INTO "Child" ("id", "parentId") VALUES (10, 1);
    `);

    expect(raw.prepare('SELECT COUNT(*) AS c FROM "Child"').get()).toEqual({
      c: 1,
    });
  });

  test("enforces foreign keys like better-sqlite3 does by default", () => {
    const raw = open();
    raw.exec(`
      CREATE TABLE "Parent" ("id" INTEGER NOT NULL PRIMARY KEY);
      CREATE TABLE "Child" (
        "id" INTEGER NOT NULL PRIMARY KEY,
        "parentId" INTEGER NOT NULL REFERENCES "Parent" ("id") ON DELETE CASCADE
      );
      INSERT INTO "Parent" ("id") VALUES (1);
      INSERT INTO "Child" ("id", "parentId") VALUES (10, 1);
    `);

    expect(() =>
      raw
        .prepare('INSERT INTO "Child" ("id", "parentId") VALUES (?, ?)')
        .run(11, 99),
    ).toThrow(/FOREIGN KEY/);
    raw.prepare('DELETE FROM "Parent" WHERE "id" = ?').run(1);
    expect(raw.prepare('SELECT COUNT(*) AS c FROM "Child"').get()).toEqual({
      c: 0,
    });
  });

  test("transaction rolls back every write when the function throws", () => {
    const raw = open();
    raw.exec('CREATE TABLE "T" ("v" TEXT NOT NULL)');
    const insert = raw.prepare('INSERT INTO "T" ("v") VALUES (?)');
    const apply = raw.transaction((first: string, second: string) => {
      insert.run(first);
      insert.run(second);
      throw new Error("migration failed");
    });

    expect(() => apply("a", "b")).toThrow("migration failed");
    expect(raw.prepare('SELECT COUNT(*) AS c FROM "T"').get()).toEqual({
      c: 0,
    });
  });

  test("iterate binds positional parameters and yields rows lazily", () => {
    const raw = open();
    raw.exec('CREATE TABLE "T" ("id" INTEGER NOT NULL, "score" REAL NOT NULL)');
    const insert = raw.prepare('INSERT INTO "T" ("id", "score") VALUES (?, ?)');
    for (let i = 1; i <= 5; i++) insert.run(i, i / 10);

    const rows = [
      ...raw
        .prepare(
          'SELECT "id" FROM "T" WHERE "id" <= ? OR "score" >= ? ORDER BY "id"',
        )
        .iterate(1, 0.45),
    ];
    expect(rows).toEqual([{ id: 1 }, { id: 5 }]);
  });

  test("close releases the file while a prepared statement is still referenced", () => {
    const raw = open();
    raw.pragma("journal_mode = WAL");
    raw.exec('CREATE TABLE "T" ("v" TEXT)');
    const insert = raw.prepare('INSERT INTO "T" ("v") VALUES (?)');
    insert.run("x");
    const walPath = path.join(dir, "test.db-wal");
    expect(fs.existsSync(walPath)).toBe(true);

    raw.close();
    db = null;

    // The last connection to close removes the WAL; a connection left open
    // by an unfinalized statement would keep it.
    expect(fs.existsSync(walPath)).toBe(false);
    expect(insert).toBeDefined();
  });

  test("pragma switches the file to WAL and checkpoints it", () => {
    const raw = open();
    raw.pragma("journal_mode = WAL");
    raw.exec('CREATE TABLE "T" ("v" TEXT)');
    raw.pragma("wal_checkpoint(TRUNCATE)");

    expect(raw.prepare("PRAGMA journal_mode").get()).toEqual({
      journal_mode: "wal",
    });
  });
});
