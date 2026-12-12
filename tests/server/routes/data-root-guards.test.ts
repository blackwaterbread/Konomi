import fs from "fs";
import os from "os";
import path from "path";
import Fastify, { type FastifyInstance } from "fastify";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Services } from "../../../src/server/services";

vi.mock("../../../src/server/db", () => ({
  getDB: () => ({}),
}));
vi.mock("bun:sqlite", () => ({ Database: class {} }));

const tempDirs: string[] = [];
const originalDataRoot = process.env.KONOMI_DATA_ROOT;

function createTempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "konomi-guard-test-"));
  tempDirs.push(dir);
  return dir;
}

let app: FastifyInstance;
let dataRoot: string;
let outside: string;
let events: { channel: string; data: unknown }[];

const folderService = {
  list: vi.fn(),
  delete: vi.fn(async () => {}),
};
const duplicateService = {
  resolve: vi.fn(async () => ({
    removedImageIds: [],
    retainedIncomingPaths: [],
    touchedIncomingPaths: [],
  })),
};
const naiGenService = { generate: vi.fn(async () => "/out.png") };
const imageRepo = { findByPath: vi.fn(async () => null) };

beforeEach(async () => {
  dataRoot = createTempDir();
  outside = createTempDir();
  process.env.KONOMI_DATA_ROOT = dataRoot;
  vi.resetModules();
  events = [];

  const services = {
    folderService,
    duplicateService,
    naiGenService,
    imageRepo,
    imageService: { registerExternalPath: vi.fn(async () => null) },
    maintenanceService: { scheduleAnalysis: vi.fn() },
    sender: {
      send: (channel: string, data: unknown) => events.push({ channel, data }),
    },
  } as unknown as Services;

  const { registerFolderRoutes } =
    await import("../../../src/server/routes/folder");
  const { registerImageRoutes } =
    await import("../../../src/server/routes/image");
  const { registerNaiRoutes } = await import("../../../src/server/routes/nai");
  app = Fastify({ logger: false });
  registerFolderRoutes(app, services);
  registerImageRoutes(app, services);
  registerNaiRoutes(app, services);
});

afterEach(async () => {
  await app.close();
  while (tempDirs.length > 0) {
    fs.rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
  if (originalDataRoot === undefined) delete process.env.KONOMI_DATA_ROOT;
  else process.env.KONOMI_DATA_ROOT = originalDataRoot;
});

describe("POST /api/images/delete", () => {
  it("refuses a path outside DATA_ROOT and leaves the file", async () => {
    const file = path.join(outside, "keep.txt");
    fs.writeFileSync(file, "x");

    const res = await app.inject({
      method: "POST",
      url: "/api/images/delete",
      payload: { path: file },
    });

    expect(res.statusCode).toBe(403);
    expect(fs.existsSync(file)).toBe(true);
  });

  it("refuses a .. path that resolves outside DATA_ROOT", async () => {
    const file = path.join(outside, "keep.txt");
    fs.writeFileSync(file, "x");
    const traversal = path.join(
      dataRoot,
      "..",
      path.basename(outside),
      "keep.txt",
    );

    const res = await app.inject({
      method: "POST",
      url: "/api/images/delete",
      payload: { path: traversal },
    });

    expect(res.statusCode).toBe(403);
    expect(fs.existsSync(file)).toBe(true);
  });

  it("deletes a file under DATA_ROOT", async () => {
    const file = path.join(dataRoot, "photos", "a.png");
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, "x");

    const res = await app.inject({
      method: "POST",
      url: "/api/images/delete",
      payload: { path: file },
    });

    expect(res.statusCode).toBe(200);
    expect(fs.existsSync(file)).toBe(false);
  });
});

describe("POST /api/folders/duplicates/resolve", () => {
  const resolution = (incoming: string, existing: string) => ({
    id: "g",
    hash: "h",
    keep: "existing",
    incomingPaths: [incoming],
    existingEntries: [{ imageId: 1, path: existing }],
  });

  it("refuses the request when an incoming path is outside DATA_ROOT", async () => {
    const res = await app.inject({
      method: "POST",
      url: "/api/folders/duplicates/resolve",
      payload: {
        resolutions: [
          resolution(path.join(outside, "x.png"), path.join(dataRoot, "a.png")),
        ],
      },
    });

    expect(res.statusCode).toBe(403);
    expect(duplicateService.resolve).not.toHaveBeenCalled();
  });

  it("refuses the request when an existing entry is outside DATA_ROOT", async () => {
    const res = await app.inject({
      method: "POST",
      url: "/api/folders/duplicates/resolve",
      payload: {
        resolutions: [
          resolution(path.join(dataRoot, "x.png"), path.join(outside, "a.png")),
        ],
      },
    });

    expect(res.statusCode).toBe(403);
    expect(duplicateService.resolve).not.toHaveBeenCalled();
  });

  it("resolves when every path is under DATA_ROOT", async () => {
    const res = await app.inject({
      method: "POST",
      url: "/api/folders/duplicates/resolve",
      payload: {
        resolutions: [
          resolution(
            path.join(dataRoot, "x.png"),
            path.join(dataRoot, "a.png"),
          ),
        ],
      },
    });

    expect(res.statusCode).toBe(200);
    expect(duplicateService.resolve).toHaveBeenCalledOnce();
  });
});

describe("POST /api/nai/generate", () => {
  it("refuses an output folder outside DATA_ROOT", async () => {
    const res = await app.inject({
      method: "POST",
      url: "/api/nai/generate",
      payload: { prompt: "p", outputFolder: outside },
    });

    expect(res.statusCode).toBe(403);
    expect(naiGenService.generate).not.toHaveBeenCalled();
  });

  it("generates into an output folder under DATA_ROOT", async () => {
    const res = await app.inject({
      method: "POST",
      url: "/api/nai/generate",
      payload: { prompt: "p", outputFolder: path.join(dataRoot, "nai") },
    });

    expect(res.statusCode).toBe(200);
    expect(naiGenService.generate).toHaveBeenCalledOnce();
  });
});

describe("DELETE /api/folders/:id", () => {
  it("refuses a folder whose directory is still under DATA_ROOT", async () => {
    const dir = path.join(dataRoot, "photos");
    fs.mkdirSync(dir);
    folderService.list.mockResolvedValue([
      { id: 1, name: "photos", path: dir },
    ]);

    const res = await app.inject({ method: "DELETE", url: "/api/folders/1" });

    expect(res.statusCode).toBe(409);
    expect(folderService.delete).not.toHaveBeenCalled();
    expect(events).toEqual([]);
  });

  it("deletes a folder whose directory is gone and tells other clients", async () => {
    folderService.list.mockResolvedValue([
      { id: 1, name: "photos", path: path.join(dataRoot, "photos") },
    ]);

    const res = await app.inject({ method: "DELETE", url: "/api/folders/1" });

    expect(res.statusCode).toBe(200);
    expect(folderService.delete).toHaveBeenCalledWith(1, expect.any(Function));
    expect(events).toContainEqual({
      channel: "folder:listChanged",
      data: { added: 0, removed: 1 },
    });
  });
});
