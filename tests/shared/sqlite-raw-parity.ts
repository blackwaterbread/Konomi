import type { PrismaClient } from "../../generated/prisma/client";
import type { RawSqliteDb } from "../../src/core/lib/db";

/**
 * Raw-query result shapes that core's SQLite code relies on. The backend
 * suite collects them through better-sqlite3 (Electron) and
 * tests/server-bun through bun:sqlite (konomi-server); both must equal
 * EXPECTED_RAW_SHAPES, so a driver that returns a number where the other
 * returns a bigint, or stores DateTime in another text format, fails one of
 * the two suites.
 */

const PARITY_FOLDER_PATH = "/parity";
const PARITY_IMAGE_PATH = "/parity/image.png";
const PARITY_MODIFIED_AT = new Date("2026-01-02T03:04:05.678Z");

function shape(value: unknown): string {
  if (value === null) return "null";
  if (value instanceof Date) return "Date";
  return typeof value;
}

function shapeRow(row: unknown): Record<string, string> {
  return Object.fromEntries(
    Object.entries(row as Record<string, unknown>).map(([k, v]) => [
      k,
      shape(v),
    ]),
  );
}

/** Digits masked, so a stored timestamp compares by format, not by value. */
function textFormat(value: unknown): string {
  return typeof value === "string" ? value.replace(/\d/g, "d") : shape(value);
}

async function first(
  db: PrismaClient,
  sql: string,
  ...values: unknown[]
): Promise<Record<string, unknown>> {
  const rows = (await db.$queryRawUnsafe(sql, ...values)) as Record<
    string,
    unknown
  >[];
  return rows[0];
}

export async function collectRawShapes(db: PrismaClient, raw: RawSqliteDb) {
  const folder = await db.folder.create({
    data: { name: "parity", path: PARITY_FOLDER_PATH },
  });
  await db.image.create({
    data: {
      path: PARITY_IMAGE_PATH,
      folderId: folder.id,
      seed: "123",
      width: 832,
      height: 1216,
      cfgScale: 5.5,
      isFavorite: true,
      fileSize: 1234,
      fileModifiedAt: PARITY_MODIFIED_AT,
      pHash: "0f0f0f0f0f0f0f0f",
    },
  });

  const count = await first(
    db,
    "SELECT COUNT(*) AS c FROM Image WHERE path = ?",
    PARITY_IMAGE_PATH,
  );
  const row = await first(
    db,
    "SELECT id, folderId, seed, width, cfgScale, varietyPlus, isFavorite, fileSize, fileModifiedAt, createdAt, pHash FROM Image WHERE path = ?",
    PARITY_IMAGE_PATH,
  );
  const grouped = await first(
    db,
    "SELECT width, height, COUNT(*) AS count FROM Image WHERE path = ? GROUP BY width, height",
    PARITY_IMAGE_PATH,
  );
  const constant = await first(db, "SELECT 1 AS found");

  const rawRow = raw
    .prepare(
      "SELECT id, folderId, isFavorite, cfgScale, fileSize, fileModifiedAt, createdAt FROM Image WHERE path = ?",
    )
    .get(PARITY_IMAGE_PATH) as Record<string, unknown>;
  const [iterated] = [
    ...raw
      .prepare("SELECT id, pHash FROM Image WHERE path = ?")
      .iterate(PARITY_IMAGE_PATH),
  ];

  return {
    count: shapeRow(count),
    row: shapeRow(row),
    rowModifiedAt: (row.fileModifiedAt as Date).toISOString(),
    grouped: shapeRow(grouped),
    constant: shapeRow(constant),
    rawRow: shapeRow(rawRow),
    rawModifiedAtFormat: textFormat(rawRow.fileModifiedAt),
    rawCreatedAtFormat: textFormat(rawRow.createdAt),
    iterated: shapeRow(iterated),
  };
}

/**
 * A DateTime column filled by SQLite's CURRENT_TIMESTAMP holds
 * "YYYY-MM-DD HH:MM:SS" in UTC with no zone marker — what `Image.createdAt`
 * got from the scan's raw upsert until it wrote the value itself (the
 * normalize_image_created_at migration rewrites the old rows). Read back
 * through the typed client and through `$queryRawUnsafe`.
 */
const ZONELESS_TIMESTAMP = "2026-01-02 03:04:05";

/**
 * Both drivers hand the stored text through unchanged. The typed client reads
 * it as UTC; a raw query result is parsed like `new Date(text)`, i.e. as
 * local time — off by the zone offset outside UTC, on Electron and the
 * server alike, which is why the app must not leave zone-less timestamps in
 * columns it reads raw. Not a driver difference; this pins that the two
 * drivers agree on it.
 */
export function expectedTimestampReads() {
  return {
    typed: "2026-01-02T03:04:05.000Z",
    raw: new Date(ZONELESS_TIMESTAMP).toISOString(),
  };
}

export async function sqliteTimestampReads(db: PrismaClient) {
  const folder = await db.folder.create({
    data: { name: "parity-ts", path: "/parity-ts" },
  });
  const created = await db.image.create({
    data: {
      path: "/parity-ts/image.png",
      folderId: folder.id,
      fileModifiedAt: PARITY_MODIFIED_AT,
    },
  });
  await db.$executeRawUnsafe(
    "UPDATE Image SET createdAt = ? WHERE id = ?",
    ZONELESS_TIMESTAMP,
    created.id,
  );
  const typed = await db.image.findUniqueOrThrow({ where: { id: created.id } });
  const raw = await first(
    db,
    "SELECT createdAt FROM Image WHERE id = ?",
    created.id,
  );
  return {
    typed: typed.createdAt.toISOString(),
    raw: (raw.createdAt as Date).toISOString(),
  };
}

export const EXPECTED_RAW_SHAPES = {
  // Prisma raw queries: aggregates and untyped expressions come back as
  // bigint (both adapters read with safe integers), typed columns follow
  // their declared type.
  count: { c: "bigint" },
  row: {
    id: "number",
    folderId: "number",
    seed: "string",
    width: "number",
    cfgScale: "number",
    varietyPlus: "boolean",
    isFavorite: "boolean",
    fileSize: "number",
    fileModifiedAt: "Date",
    createdAt: "Date",
    pHash: "string",
  },
  rowModifiedAt: "2026-01-02T03:04:05.678Z",
  grouped: { width: "number", height: "number", count: "bigint" },
  constant: { found: "bigint" },
  // The raw driver (getRawDB) reads without safe integers and returns the
  // stored text of DateTime columns.
  rawRow: {
    id: "number",
    folderId: "number",
    isFavorite: "number",
    cfgScale: "number",
    fileSize: "number",
    fileModifiedAt: "string",
    createdAt: "string",
  },
  rawModifiedAtFormat: "dddd-dd-ddTdd:dd:dd.ddd+dd:dd",
  rawCreatedAtFormat: "dddd-dd-ddTdd:dd:dd.ddd+dd:dd",
  iterated: { id: "number", pHash: "string" },
};

/**
 * Known difference, asserted per driver: better-sqlite3 binds an integral JS
 * number as REAL, bun:sqlite as INTEGER. Columns with INTEGER/REAL affinity
 * store the same value either way; only a bound number that is selected back
 * as is (or lands in a TEXT column: '5.0' vs '5') differs. No SQLite query in
 * core does that — upsertBatch's `SELECT ? AS ordinal` is MariaDB-only — so
 * this pins the difference instead of hiding it.
 */
export async function boundIntegerShape(db: PrismaClient): Promise<string> {
  const row = await first(db, "SELECT ? AS ordinal", 0);
  return shape(row.ordinal);
}
