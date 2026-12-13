import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import fs from "fs";
import os from "os";
import path from "path";
import { deflateSync } from "zlib";
import {
  boundIntegerShape,
  collectRawShapes,
  EXPECTED_RAW_SHAPES,
  expectedTimestampReads,
  sqliteTimestampReads,
} from "../shared/sqlite-raw-parity";

// konomi-server in SQLite mode, in process: the same setup index.ts does for
// KONOMI_DB=sqlite, then migrations → bootstrap → scan → analysis → favorite →
// full disconnect → reopen. Core's DB module keeps its state for the whole
// bun test process, so this is the only file that goes through it; the steps
// below run in order and build on each other.

const repoRoot = path.resolve(import.meta.dir, "../..");
const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "konomi-server-sqlite-"));
const userData = path.join(tmpRoot, "config");
const dataRoot = path.join(tmpRoot, "images");
const libraryDir = path.join(dataRoot, "library");
const migrationsPath = path.join(repoRoot, "prisma", "migrations", "sqlite");

// Read at module load by data-root.ts / logger, so set before the imports.
process.env.KONOMI_USER_DATA = userData;
process.env.KONOMI_DATA_ROOT = dataRoot;
process.env.KONOMI_MIGRATIONS_PATH = migrationsPath;
process.env.KONOMI_PREBUILDS_PATH ??= path.join(repoRoot, "prebuilds");
process.env.KONOMI_LOG_LEVEL ??= "warn";

// ── PNG fixtures with NovelAI text metadata ─────────────────────

const CRC_TABLE = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});

function crc32(buf: Buffer): number {
  let c = 0xffffffff;
  for (const byte of buf) c = CRC_TABLE[(c ^ byte) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function chunk(type: string, data: Buffer): Buffer {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, "ascii"), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body));
  return Buffer.concat([len, body, crc]);
}

function textChunk(key: string, value: string): Buffer {
  return chunk(
    "tEXt",
    Buffer.concat([
      Buffer.from(key, "latin1"),
      Buffer.from([0]),
      Buffer.from(value, "latin1"),
    ]),
  );
}

function createNaiPng(
  prompt: string,
  seed: number,
  pixel: (x: number, y: number) => number,
): Buffer {
  const size = 64;
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // RGB
  const rows = Buffer.alloc(size * (size * 3 + 1));
  for (let y = 0; y < size; y++) {
    const rowStart = y * (size * 3 + 1);
    for (let x = 0; x < size; x++) {
      const v = pixel(x, y) & 0xff;
      rows.fill(v, rowStart + 1 + x * 3, rowStart + 1 + x * 3 + 3);
    }
  }
  const comment = JSON.stringify({
    prompt,
    uc: "lowres",
    seed,
    width: size,
    height: size,
    steps: 28,
    scale: 5,
    sampler: "k_euler",
  });
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", ihdr),
    textChunk("Software", "NovelAI"),
    textChunk("Source", "NovelAI Diffusion V4.5 4BDE2A90"),
    textChunk("Comment", comment),
    chunk("IDAT", deflateSync(rows)),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

const gradient = (x: number, y: number) => x * 4 + y * 2;
const checker = (x: number, y: number) => (((x >> 3) + (y >> 3)) % 2 ? 255 : 0);

// ── Modules, loaded after the env above ────────────────────────

type CoreDb = typeof import("../../src/core/lib/db");
type ServerDb = typeof import("../../src/server/db");
type ServerServices = typeof import("../../src/server/services");

let core: CoreDb;
let serverDb: ServerDb;
let serverServices: ServerServices;
let services: ReturnType<ServerServices["createServices"]>;
let shutdownPools: () => Promise<unknown>;
const events: Array<{ channel: string; data: unknown }> = [];

beforeAll(async () => {
  fs.mkdirSync(libraryDir, { recursive: true });
  // a and b share their pixels (one visual group); c differs.
  fs.writeFileSync(
    path.join(libraryDir, "a.png"),
    createNaiPng("1girl, solo, smile", 1, gradient),
  );
  fs.writeFileSync(
    path.join(libraryDir, "b.png"),
    createNaiPng("1girl, solo, smile, outdoors", 2, gradient),
  );
  fs.writeFileSync(
    path.join(libraryDir, "c.png"),
    createNaiPng("landscape, mountain", 3, checker),
  );

  core = await import("../../src/core/lib/db");
  serverDb = await import("../../src/server/db");
  serverServices = await import("../../src/server/services");
  const { bunSqliteDriver } =
    await import("../../src/server/lib/bun-sqlite-driver");
  const { naiPool } = await import("../../src/core/lib/image-infra");
  const { pHashPool } = await import("../../src/core/lib/phash");
  shutdownPools = () =>
    Promise.allSettled([naiPool.shutdown(), pHashPool.shutdown()]);

  // What index.ts does for KONOMI_DB=sqlite.
  serverDb.setDbMode("sqlite");
  core.setSqliteDriver(bunSqliteDriver);
});

afterAll(async () => {
  services?.maintenanceService.requestShutdown();
  await services?.maintenanceService.flush();
  await shutdownPools?.();
  await serverDb?.disconnectDB();
  fs.rmSync(tmpRoot, { recursive: true, force: true });
});

function walPath(): string {
  return path.join(userData, "konomi.db-wal");
}

describe("konomi-server in SQLite mode", () => {
  test("applies every SQLite migration through bun:sqlite", async () => {
    await core.runMigrations();

    const applied = core
      .getRawDB()
      .prepare(
        'SELECT migration_name FROM "_prisma_migrations" ORDER BY migration_name',
      )
      .all()
      .map((r) => (r as { migration_name: string }).migration_name);
    const onDisk = fs
      .readdirSync(migrationsPath)
      .filter((d) => /^\d{14}/.test(d))
      .sort();
    expect(applied).toEqual(onDisk);
    expect(core.getRawDB().prepare("PRAGMA journal_mode").get()).toEqual({
      journal_mode: "wal",
    });
  });

  test("opens a reader that refuses writes", async () => {
    await core.dbReady();

    // PrismaPromise is a thenable, not a Promise; bun's `rejects` needs one.
    await expect(
      Promise.resolve(
        core.getReadDB().category.create({ data: { name: "nope", order: 99 } }),
      ),
    ).rejects.toThrow(/readonly/i);
    await core.getDB().category.create({ data: { name: "ok", order: 99 } });
    expect(
      await core.getReadDB().category.count({ where: { name: "ok" } }),
    ).toBe(1);
  });

  test("bootstraps, registers the data-root folder and scans it", async () => {
    services = serverServices.createServices({
      send: (channel, data) => events.push({ channel, data }),
    });
    await serverServices.bootstrap(services);
    const folders = await services.folderService.list();
    expect(folders.map((f) => f.name)).toEqual(["library"]);

    await serverServices.runInitialScan(services);

    const images = await serverDb
      .getDB()
      .image.findMany({ orderBy: { path: "asc" } });
    expect(images.map((i) => path.basename(i.path))).toEqual([
      "a.png",
      "b.png",
      "c.png",
    ]);
    expect(images.map((i) => i.source)).toEqual(["nai", "nai", "nai"]);
    expect(images[0].prompt).toBe("1girl, solo, smile");
    expect(images[0].model).toBe("nai-diffusion-4-5-full");
    expect(events.some((e) => e.channel === "image:batch")).toBe(true);
  });

  test("computes hashes and similar groups through the raw driver", async () => {
    await services.maintenanceService.runAnalysisNow();
    await services.maintenanceService.flush();

    const images = await serverDb
      .getDB()
      .image.findMany({ orderBy: { path: "asc" } });
    expect(images.every((i) => i.pHash !== "")).toBe(true);

    const { getSimilarGroups } = await import("../../src/core/lib/phash");
    const groups = await getSimilarGroups(12);
    const grouped = groups.map((g) => [...g.imageIds].sort((x, y) => x - y));
    // Scan order assigns the ids, so compare sorted.
    expect(grouped).toContainEqual(
      [images[0].id, images[1].id].sort((x, y) => x - y),
    );
    expect(grouped.flat()).not.toContain(images[2].id);
  });

  test("keeps a favorite across a full disconnect and leaves no WAL behind", async () => {
    const a = await serverDb
      .getDB()
      .image.findFirstOrThrow({ where: { path: { endsWith: "a.png" } } });
    await services.imageRepo.setFavorite(a.id, true);

    await serverDb.disconnectDB();
    expect(fs.existsSync(walPath())).toBe(false);

    await core.dbReady();
    const reopened = await serverDb
      .getDB()
      .image.findUniqueOrThrow({ where: { id: a.id } });
    expect(reopened.isFavorite).toBe(true);
    expect(await serverDb.getDB().image.count()).toBe(3);
  });

  test("returns the raw result shapes the better-sqlite3 driver returns", async () => {
    expect(await collectRawShapes(core.getDB(), core.getRawDB())).toEqual(
      EXPECTED_RAW_SHAPES,
    );
  });

  test("reads a zone-less CURRENT_TIMESTAMP value the way better-sqlite3 does", async () => {
    expect(await sqliteTimestampReads(core.getDB())).toEqual(
      expectedTimestampReads(),
    );
  });

  test("binds an integral number as INTEGER (better-sqlite3 binds REAL)", async () => {
    expect(await boundIntegerShape(core.getDB())).toBe("bigint");
  });
});
