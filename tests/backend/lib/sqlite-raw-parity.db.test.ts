import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  setupIsolatedDbTest,
  type IsolatedDbTestContext,
} from "../helpers/test-db";
import {
  boundIntegerShape,
  collectRawShapes,
  EXPECTED_RAW_SHAPES,
  expectedTimestampReads,
  sqliteTimestampReads,
} from "../../shared/sqlite-raw-parity";

let ctx: IsolatedDbTestContext;
beforeEach(async () => {
  ctx = await setupIsolatedDbTest();
});
afterEach(async () => {
  await ctx.cleanup();
});

// The same check runs on bun:sqlite in tests/server-bun/sqlite-mode.test.ts.
describe("raw SQLite result shapes (better-sqlite3)", () => {
  it("match the shapes the bun:sqlite driver must produce", async () => {
    const { getDB, getRawDB, dbReady } = await import("@core/lib/db");
    const db = getDB();
    await dbReady();

    expect(await collectRawShapes(db, getRawDB())).toEqual(EXPECTED_RAW_SHAPES);
  });

  it("reads a zone-less CURRENT_TIMESTAMP value the way bun:sqlite does", async () => {
    const { getDB, dbReady } = await import("@core/lib/db");
    const db = getDB();
    await dbReady();

    expect(await sqliteTimestampReads(db)).toEqual(expectedTimestampReads());
  });

  it("binds an integral number as REAL (bun:sqlite binds INTEGER)", async () => {
    const { getDB, dbReady } = await import("@core/lib/db");
    const db = getDB();
    await dbReady();

    expect(await boundIntegerShape(db)).toBe("number");
  });
});
