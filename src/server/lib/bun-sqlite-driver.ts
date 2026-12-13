import { Database, type Statement } from "bun:sqlite";
import { PrismaBunSqlite } from "prisma-adapter-bun-sqlite";
import type { RawSqliteDb, SqliteDriver } from "@core/lib/db";

const STATEMENT_SWEEP_THRESHOLD = 256;

/**
 * Raw connection over `bun:sqlite`, matching better-sqlite3 (the Electron
 * driver) where the two differ:
 * - better-sqlite3 is built with SQLITE_DEFAULT_FOREIGN_KEYS=1; Bun's SQLite
 *   leaves foreign keys off, so they are switched on here. The Prisma adapter
 *   turns them on for its own connections.
 * - better-sqlite3's close() finalizes the connection's statements. Bun's
 *   leaves the file open until every prepared statement is finalized (by GC
 *   at the latest), which holds the file lock on Windows and keeps the -wal
 *   around. Statements are tracked weakly and the live ones finalized on
 *   close.
 */
export function openBunSqlite(dbPath: string): RawSqliteDb {
  const db = new Database(dbPath, { create: true, readwrite: true });
  db.exec("PRAGMA foreign_keys = ON");
  const statements = new Set<WeakRef<Statement>>();
  return {
    prepare: (sql) => {
      const stmt = db.prepare(sql);
      if (statements.size >= STATEMENT_SWEEP_THRESHOLD) {
        for (const ref of statements) {
          if (!ref.deref()) statements.delete(ref);
        }
      }
      statements.add(new WeakRef(stmt));
      return stmt;
    },
    exec: (sql) => {
      db.exec(sql);
    },
    pragma: (statement) => {
      db.exec(`PRAGMA ${statement}`);
    },
    transaction: (fn) => db.transaction(fn),
    close: () => {
      for (const ref of statements) ref.deref()?.finalize();
      statements.clear();
      db.close();
    },
  };
}

export const bunSqliteDriver: SqliteDriver = {
  open: openBunSqlite,
  createPrismaAdapter: (dbPath) => new PrismaBunSqlite({ url: dbPath }),
};
