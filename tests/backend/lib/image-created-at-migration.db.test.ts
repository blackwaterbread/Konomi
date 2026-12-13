import fs from "fs";
import path from "path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  setupIsolatedDbTest,
  type IsolatedDbTestContext,
} from "../helpers/test-db";

const MIGRATION = path.resolve(
  process.cwd(),
  "prisma/migrations/sqlite/20261213000000_normalize_image_created_at/migration.sql",
);

let ctx: IsolatedDbTestContext;
beforeEach(async () => {
  ctx = await setupIsolatedDbTest();
});
afterEach(async () => {
  await ctx.cleanup();
});

describe("normalize_image_created_at migration", () => {
  it("rewrites zone-less CURRENT_TIMESTAMP values and leaves every other value alone", async () => {
    const { getDB, getRawDB, dbReady } = await import("@core/lib/db");
    const db = getDB();
    await dbReady();
    const folder = await db.folder.create({
      data: { name: "f", path: ctx.userDataDir },
    });
    const raw = getRawDB();
    const insert = raw.prepare(
      'INSERT INTO "Image" ("path", "folderId", "fileModifiedAt", "createdAt") VALUES (?, ?, ?, ?)',
    );
    const values: Record<string, unknown> = {
      zoneless: "2026-01-02 03:04:05",
      iso: "2026-01-02T03:04:05.678+00:00",
      unreadable: "not a date",
      integer: 1767322800000,
    };
    for (const [name, createdAt] of Object.entries(values)) {
      insert.run(name, folder.id, "2026-01-01T00:00:00.000+00:00", createdAt);
    }

    raw.exec(fs.readFileSync(MIGRATION, "utf8"));

    const stored = Object.fromEntries(
      (
        raw.prepare('SELECT "path", "createdAt" FROM "Image"').all() as Array<{
          path: string;
          createdAt: unknown;
        }>
      ).map((r) => [r.path, r.createdAt]),
    );
    expect(stored).toEqual({
      ...values,
      zoneless: "2026-01-02T03:04:05.000+00:00",
    });
    // The point of the rewrite: a raw query now reads the instant the
    // typed client reads, in any time zone.
    const [rawRead] = (await db.$queryRawUnsafe(
      'SELECT "createdAt" FROM "Image" WHERE "path" = ?',
      "zoneless",
    )) as Array<{ createdAt: Date }>;
    expect(rawRead.createdAt.toISOString()).toBe("2026-01-02T03:04:05.000Z");
  });
});
