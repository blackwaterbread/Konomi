import path from "path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ImageUpsertData } from "@core/types/repository";
import {
  setupIsolatedDbTest,
  type IsolatedDbTestContext,
} from "../helpers/test-db";

let ctx: IsolatedDbTestContext;
beforeEach(async () => {
  ctx = await setupIsolatedDbTest();
});
afterEach(async () => {
  await ctx.cleanup();
});

async function setup() {
  const { getDB, getReadDB, dbReady } = await import("@core/lib/db");
  const { createPrismaImageRepo } =
    await import("@core/lib/repositories/prisma-image-repo");
  const db = getDB();
  await dbReady();
  const folder = await db.folder.create({
    data: { name: "bulk", path: ctx.userDataDir },
  });
  const repo = createPrismaImageRepo({ read: getReadDB, write: getDB });
  const row = (index: number): ImageUpsertData => ({
    path: path.join(ctx.userDataDir, `${index}.png`),
    folderId: folder.id,
    prompt: `한글 ' ? ); DROP TABLE Image; -- ${index}`,
    negativePrompt: "negative",
    characterPrompts: "[]",
    promptTokens: "[]",
    negativePromptTokens: "[]",
    characterPromptTokens: "[]",
    source: "nai",
    model: "test",
    seed: "12345678901234567890",
    width: 832,
    height: 1216,
    sampler: "test",
    steps: 28,
    cfgScale: 6.5,
    cfgRescale: 0.3,
    noiseSchedule: "karras",
    varietyPlus: true,
    fileSize: 123,
    fileModifiedAt: new Date("2026-09-13T01:02:03.456Z"),
  });
  return { db, repo, row };
}

describe("bulk image upserts", () => {
  it("generates bound MariaDB upserts and orders results using DB path matches", async () => {
    const { repo, row } = await setup();
    const saved = await repo.upsertBatch([row(1), row(2)]);
    const dbModule = await import("@core/lib/db");
    const { createPrismaImageRepo } =
      await import("@core/lib/repositories/prisma-image-repo");
    const execute = vi.fn().mockResolvedValue(2);
    const query = vi.fn().mockResolvedValue([
      { ordinal: 0, id: saved[1].id },
      { ordinal: 1, id: saved[0].id },
    ]);
    const tx = {
      $executeRawUnsafe: execute,
      $queryRawUnsafe: query,
      image: { findMany: vi.fn().mockResolvedValue(saved) },
    };
    const fakeDb = { $transaction: vi.fn(async (callback) => callback(tx)) };
    vi.spyOn(dbModule, "getDialect").mockReturnValue("mysql");
    const mysqlRepo = createPrismaImageRepo(() => fakeDb as never);
    // Let the simulated DB collation resolve uppercase spellings to saved rows.
    const input = [row(2), row(1)].map((r) => ({
      ...r,
      path: r.path.toUpperCase(),
    }));
    expect(await mysqlRepo.upsertBatch(input)).toEqual([saved[1], saved[0]]);
    const [sql, ...parameters] = execute.mock.calls[0];
    expect(sql).toContain("ON DUPLICATE KEY UPDATE");
    expect(sql).toContain("`prompt` = VALUES(`prompt`)");
    expect(sql).not.toContain(input[0].prompt);
    expect(parameters).toContain(input[0].prompt);
    expect(parameters).toContain(input[0].fileModifiedAt);
    expect(sql).not.toMatch(/isFavorite|pHash/);
    // Written on insert only: an update must keep the row's createdAt.
    expect(sql.split("ON DUPLICATE KEY UPDATE")[1]).not.toMatch(/createdAt/);
    expect(query.mock.calls[0].slice(1)).toEqual([
      0,
      input[0].path,
      1,
      input[1].path,
    ]);
  });

  it("round-trips metadata across chunks in input order and reads its own writes", async () => {
    const { db, repo, row } = await setup();
    const input = Array.from({ length: 70 }, (_, i) => row(70 - i));
    const result = await repo.upsertBatch(input);
    expect(result).toHaveLength(input.length);
    expect(new Set(result.map((saved) => saved.id)).size).toBe(70);
    const stored = new Map(
      (
        await db.image.findMany({
          where: { id: { in: result.map((saved) => saved.id) } },
        })
      ).map((image) => [image.id, image]),
    );
    result.forEach((saved, index) => {
      expect(saved).toEqual({
        id: saved.id,
        path: input[index].path,
        folderId: input[index].folderId,
      });
      const image = stored.get(saved.id)!;
      expect(image).toMatchObject(input[index]);
      expect(image.createdAt).toBeInstanceOf(Date);
      expect(image.isFavorite).toBe(false);
      expect(image.pHash).toBe("");
    });
  });

  it("updates metadata while preserving identity, favorites, hashes and categories", async () => {
    const { db, repo, row } = await setup();
    const [before] = await repo.upsertBatch([row(1)]);
    const { createdAt } = await db.image.findUniqueOrThrow({
      where: { id: before.id },
    });
    await db.image.update({
      where: { id: before.id },
      data: { isFavorite: true, pHash: "hash" },
    });
    const category = await db.category.create({
      data: { name: "keep", order: 0 },
    });
    await db.imageCategory.create({
      data: { imageId: before.id, categoryId: category.id },
    });
    const update = {
      ...row(1),
      prompt: "updated",
      varietyPlus: false,
      fileModifiedAt: new Date("2026-09-14T12:34:56.789Z"),
    };
    const [after, added] = await repo.upsertBatch([update, row(2)]);
    expect(after.id).toBe(before.id);
    expect(
      await db.image.findUniqueOrThrow({ where: { id: after.id } }),
    ).toMatchObject({
      ...update,
      createdAt,
      isFavorite: true,
      pHash: "hash",
    });
    expect(added.path).toBe(row(2).path);
    expect(await db.imageCategory.findMany()).toEqual([
      { imageId: before.id, categoryId: category.id },
    ]);
  });

  it("writes createdAt in UTC so raw queries read the same instant as the client", async () => {
    const { db, repo, row } = await setup();
    const { getRawDB } = await import("@core/lib/db");
    const startedAt = Date.now();
    const [saved] = await repo.upsertBatch([row(1)]);
    const finishedAt = Date.now();

    const stored = getRawDB()
      .prepare('SELECT "createdAt" FROM "Image" WHERE "id" = ?')
      .get(saved.id) as { createdAt: string };
    expect(stored.createdAt).toMatch(
      /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}\+00:00$/,
    );
    const typed = await db.image.findUniqueOrThrow({ where: { id: saved.id } });
    const [raw] = (await db.$queryRawUnsafe(
      'SELECT "createdAt" FROM "Image" WHERE "id" = ?',
      saved.id,
    )) as Array<{ createdAt: Date }>;
    expect(raw.createdAt.getTime()).toBe(typed.createdAt.getTime());
    expect(typed.createdAt.getTime()).toBeGreaterThanOrEqual(startedAt - 1);
    expect(typed.createdAt.getTime()).toBeLessThanOrEqual(finishedAt + 1);
  });

  it("rolls back earlier chunks when a later foreign key fails", async () => {
    const { db, repo, row } = await setup();
    await repo.upsertBatch([row(0)]);
    const before = await db.image.findMany();
    const input = Array.from({ length: 40 }, (_, i) => ({
      ...row(i),
      prompt: "changed",
    }));
    input[39].folderId = -1;
    await expect(repo.upsertBatch(input)).rejects.toThrow();
    expect(await db.image.findMany()).toEqual(before);
  });

  it("writes a scan batch as chunked bulk inserts in one transaction instead of per-image upserts", async () => {
    const { db, repo, row } = await setup();
    const original = db.$transaction.bind(db);
    const writes = vi.fn();
    const upserts = vi.fn();
    vi.spyOn(db, "$transaction").mockImplementation((async (
      callback,
      options,
    ) => {
      return original(
        async (tx) =>
          callback(
            new Proxy(tx, {
              get(target, key) {
                if (key === "$executeRawUnsafe")
                  return (...args: Parameters<typeof tx.$executeRawUnsafe>) => {
                    writes();
                    return target.$executeRawUnsafe(...args);
                  };
                if (key === "image")
                  return new Proxy(target.image, {
                    get(model, method) {
                      if (method === "upsert")
                        return (...args: Parameters<typeof model.upsert>) => {
                          upserts();
                          return model.upsert(...args);
                        };
                      return Reflect.get(model, method);
                    },
                  });
                return Reflect.get(target, key);
              },
            }),
          ),
        options,
      );
    }) as typeof db.$transaction);
    await expect(repo.upsertBatch([])).resolves.toEqual([]);
    expect(writes).not.toHaveBeenCalled();
    // A full scan batch (scan-service BATCH_SIZE) spans several 32-row chunks.
    await repo.upsertBatch(Array.from({ length: 100 }, (_, i) => row(i)));
    expect(db.$transaction).toHaveBeenCalledOnce();
    expect(writes).toHaveBeenCalledTimes(4);
    expect(upserts).not.toHaveBeenCalled();
  });
});
