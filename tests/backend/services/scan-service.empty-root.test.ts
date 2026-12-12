import fs from "fs";
import path from "path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  setupIsolatedDbTest,
  type IsolatedDbTestContext,
} from "../helpers/test-db";
import type { ImageMeta } from "@core/types/image-meta";

vi.mock("worker_threads", () => {
  class FakeWorker {
    on(): this {
      return this;
    }

    postMessage(): void {
      // The scan service under test is driven with an injected readMeta.
    }
  }
  return { Worker: FakeWorker };
});

let ctx: IsolatedDbTestContext;

beforeEach(async () => {
  ctx = await setupIsolatedDbTest();
});

afterEach(async () => {
  await ctx.cleanup();
});

const META: ImageMeta = {
  prompt: "a prompt",
  negativePrompt: "",
  characterPrompts: [],
  characterNegativePrompts: [],
  characterPositions: [],
  source: "nai",
  model: "nai-diffusion",
  seed: "1",
  width: 512,
  height: 512,
  sampler: "k_euler",
  steps: 28,
  cfgScale: 6,
  cfgRescale: 0,
  noiseSchedule: "karras",
  varietyPlus: false,
  raw: {},
};

describe("scanService with keepRowsWhenRootEmpty", () => {
  async function buildService(keepRowsWhenRootEmpty?: boolean) {
    const { getDB } = await import("@core/lib/db");
    const { createPrismaImageRepo } =
      await import("@core/lib/repositories/prisma-image-repo");
    const { createPrismaFolderRepo } =
      await import("@core/lib/repositories/prisma-folder-repo");
    const { createScanService } = await import("@core/services/scan-service");

    return createScanService({
      imageRepo: createPrismaImageRepo(getDB),
      folderRepo: createPrismaFolderRepo(getDB),
      sender: { send: () => {} },
      readMeta: async () => META,
      keepRowsWhenRootEmpty,
    });
  }

  function writePng(filePath: string) {
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    fs.writeFileSync(filePath, "fake-png-bytes");
  }

  /** A scanned folder with `a.png`, `sub/b.png`; returns its id and root. */
  async function scannedLibrary(keepRowsWhenRootEmpty?: boolean) {
    const root = path.join(ctx.userDataDir, "library");
    writePng(path.join(root, "a.png"));
    writePng(path.join(root, "sub", "b.png"));
    const { getDB } = await import("@core/lib/db");
    const folder = await getDB().folder.create({
      data: { name: "library", path: root },
    });
    const scanService = await buildService(keepRowsWhenRootEmpty);
    await scanService.scanAll();
    return { scanService, folderId: folder.id, root };
  }

  /** Empties the root but leaves the directory itself, like a detached mount. */
  function emptyRoot(root: string) {
    for (const entry of fs.readdirSync(root)) {
      fs.rmSync(path.join(root, entry), { recursive: true, force: true });
    }
  }

  async function rowCount(): Promise<number> {
    const { getDB } = await import("@core/lib/db");
    return getDB().image.count();
  }

  async function storedFileCount(folderId: number) {
    const { getDB } = await import("@core/lib/db");
    const row = await getDB().folder.findUnique({ where: { id: folderId } });
    return row?.lastScanFileCount;
  }

  it("keeps every row and the stored file count when the root is empty", async () => {
    const { scanService, folderId, root } = await scannedLibrary(true);
    expect(await rowCount()).toBe(2);
    expect(await storedFileCount(folderId)).toBe(2);

    emptyRoot(root);
    await scanService.scanAll();

    expect(await rowCount()).toBe(2);
    expect(await storedFileCount(folderId)).toBe(2);
  });

  it("keeps the rows on scanOne too", async () => {
    const { scanService, folderId, root } = await scannedLibrary(true);

    emptyRoot(root);
    await scanService.scanOne(folderId);

    expect(await rowCount()).toBe(2);
  });

  it("still prunes files that are gone while the root has others", async () => {
    const { scanService, folderId, root } = await scannedLibrary(true);

    fs.rmSync(path.join(root, "sub"), { recursive: true, force: true });
    await scanService.scanAll();

    expect(await rowCount()).toBe(1);
    expect(await storedFileCount(folderId)).toBe(1);
  });

  it("prunes an emptied subtree requested as a subPath", async () => {
    const { scanService, root } = await scannedLibrary(true);
    const sub = path.join(root, "sub");

    emptyRoot(sub);
    await scanService.scanAll({ subPaths: [sub] });

    expect(await rowCount()).toBe(1);
  });

  it("prunes an emptied root when the option is off (desktop default)", async () => {
    const { scanService, folderId, root } = await scannedLibrary(undefined);

    emptyRoot(root);
    await scanService.scanAll();

    expect(await rowCount()).toBe(0);
    expect(await storedFileCount(folderId)).toBe(0);
  });
});
