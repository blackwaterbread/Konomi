import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Services } from "../../../src/server/services";

type DetectedDir = { name: string; path: string };
type FolderRow = { id: number; name: string; path: string };

const listAvailableDirectoriesMock = vi.fn<() => Promise<DetectedDir[]>>();

vi.mock("../../../src/server/lib/data-root", () => ({
  DATA_ROOT: "/images",
  listAvailableDirectories: () => listAvailableDirectoriesMock(),
  dataRootExists: async () => true,
}));

let rows: FolderRow[];
let events: { channel: string; data: unknown }[];

function createServices() {
  let nextId = 100;
  const folderService = {
    list: vi.fn(async () => rows.slice()),
    create: vi.fn(async (name: string, folderPath: string) => {
      const row = { id: nextId++, name, path: folderPath };
      rows.push(row);
      return row;
    }),
    delete: vi.fn(async () => {}),
  };
  const services = {
    folderService,
    scanService: { scanOne: vi.fn(async () => {}) },
    maintenanceService: { scheduleAnalysis: vi.fn() },
    scanState: { active: false, shuttingDown: false, cancelToken: null },
    setScanActive: vi.fn(),
    sender: {
      send: (channel: string, data: unknown) => events.push({ channel, data }),
    },
  } as unknown as Services;
  return { services, folderService };
}

beforeEach(() => {
  rows = [];
  events = [];
  listAvailableDirectoriesMock.mockReset();
});

describe("data-root-watcher reconcile", () => {
  it("keeps a folder whose directory disappeared", async () => {
    rows = [
      { id: 1, name: "photos", path: "/images/photos" },
      { id: 2, name: "art", path: "/images/art" },
    ];
    listAvailableDirectoriesMock.mockResolvedValue([]);
    const { services, folderService } = createServices();
    const { createDataRootWatcher } =
      await import("../../../src/server/lib/data-root-watcher");

    await createDataRootWatcher(services).reconcileNow();

    expect(folderService.delete).not.toHaveBeenCalled();
    expect(events).toEqual([]);
  });

  it("registers and scans a newly mounted directory", async () => {
    rows = [{ id: 1, name: "photos", path: "/images/photos" }];
    listAvailableDirectoriesMock.mockResolvedValue([
      { name: "photos", path: "/images/photos" },
      { name: "art", path: "/images/art" },
    ]);
    const { services, folderService } = createServices();
    const { createDataRootWatcher } =
      await import("../../../src/server/lib/data-root-watcher");

    const watcher = createDataRootWatcher(services);
    await watcher.reconcileNow();
    await watcher.awaitInFlight();

    expect(folderService.create).toHaveBeenCalledWith("art", "/images/art");
    expect(events).toContainEqual({
      channel: "folder:listChanged",
      data: { added: 1, removed: 0 },
    });
    expect(services.scanService.scanOne).toHaveBeenCalledWith(
      100,
      expect.anything(),
    );
  });
});
