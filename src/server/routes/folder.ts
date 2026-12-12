import fs from "fs/promises";
import path from "path";
import type { FastifyInstance } from "fastify";
import type { Services } from "../services";
import type { FolderDuplicateGroupResolution } from "@core/lib/duplicate-detect";
import { listAvailableDirectories, isUnderDataRoot } from "../lib/data-root";

async function isConfirmedGone(p: string): Promise<boolean> {
  try {
    await fs.stat(p);
    return false;
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code;
    return code === "ENOENT" || code === "ENOTDIR";
  }
}

export function registerFolderRoutes(app: FastifyInstance, services: Services) {
  const { folderService, duplicateService, maintenanceService, sender } =
    services;

  // List detected directories under DATA_ROOT (Docker volume mounts)
  app.get("/api/folders/available", async () => {
    return listAvailableDirectories();
  });

  app.get("/api/folders", async () => {
    return folderService.list();
  });

  app.post<{ Body: { name: string; path: string } }>(
    "/api/folders",
    async (req, reply) => {
      const { name, path } = req.body;
      if (!isUnderDataRoot(path)) {
        return reply.code(403).send({ error: "Path is not under data root" });
      }
      const folder = await folderService.create(name, path);
      return folder;
    },
  );

  app.delete<{ Params: { id: string } }>(
    "/api/folders/:id",
    async (req, reply) => {
      const id = Number(req.params.id);
      // Folders follow the directories under DATA_ROOT. One whose directory is
      // still there would be registered again by the next reconcile
      // (data-root-watcher) as a new folder, without the favorites and
      // categories deleted here — so only a folder whose directory is
      // confirmed gone (ENOENT) can be removed. Any other stat failure (a
      // dropped NAS mount answering EIO) leaves the directory listed, so it
      // is refused too.
      const folder = (await folderService.list()).find((f) => f.id === id);
      if (folder && !(await isConfirmedGone(folder.path))) {
        return reply.code(409).send({
          error:
            "The folder's directory is still under the data root; remove its volume mount first",
        });
      }
      // folderService.delete handles ImageSimilarityCache + ImageSearchStat
      // cleanup internally so no per-call-site bookkeeping is needed.
      await folderService.delete(id, (done, total) =>
        sender.send("image:searchStatsProgress", { done, total }),
      );
      // Other open sessions reload their folder list on this event.
      sender.send("folder:listChanged", { added: 0, removed: 1 });
      return null;
    },
  );

  app.patch<{ Params: { id: string }; Body: { name: string } }>(
    "/api/folders/:id",
    async (req) => {
      const id = Number(req.params.id);
      return folderService.rename(id, req.body.name);
    },
  );

  app.get<{ Params: { id: string } }>(
    "/api/folders/:id/subdirectories",
    async (req) => {
      return folderService.getSubfolderPaths(Number(req.params.id));
    },
  );

  app.get<{ Querystring: { path: string } }>(
    "/api/folders/subdirectories",
    async (req, reply) => {
      const folderPath = req.query.path;
      if (!folderPath) {
        return reply.code(400).send({ error: "path query parameter required" });
      }
      if (!isUnderDataRoot(folderPath)) {
        return reply.code(403).send({ error: "Path is not under data root" });
      }
      try {
        const entries = await fs.readdir(folderPath, { withFileTypes: true });
        return entries
          .filter((e) => e.isDirectory())
          .map((e) => ({
            name: e.name,
            path: path.join(folderPath, e.name),
          }));
      } catch {
        return [];
      }
    },
  );

  app.get<{ Params: { id: string } }>("/api/folders/:id/stats", async (req) => {
    return folderService.getStats(Number(req.params.id));
  });

  app.get<{ Params: { id: string } }>("/api/folders/:id/size", async (req) => {
    return folderService.getSize(Number(req.params.id));
  });

  app.post<{ Body: { path: string } }>(
    "/api/folders/duplicates",
    async (req, reply) => {
      // Same gate the other path-taking routes apply. Without it this endpoint
      // walks and reports file names from any directory on the server, which is
      // the one thing the DATA_ROOT confinement exists to prevent.
      if (!req.body?.path || !isUnderDataRoot(req.body.path)) {
        return reply.code(403).send({ error: "Path is not under data root" });
      }
      return services.backgroundTasks.run((signal) =>
        duplicateService.findDuplicates(req.body.path, { signal }),
      );
    },
  );

  app.post<{ Body: { resolutions: FolderDuplicateGroupResolution[] } }>(
    "/api/folders/duplicates/resolve",
    async (req, reply) => {
      // `resolve` unlinks the paths it is handed, both incoming and existing.
      // Refuse the whole request if any of them is outside DATA_ROOT.
      const resolutions = req.body?.resolutions ?? [];
      const paths = resolutions.flatMap((r) => [
        ...(r.incomingPaths ?? []),
        ...(r.existingEntries ?? []).map((e) => e.path),
      ]);
      if (paths.some((p) => typeof p !== "string" || !isUnderDataRoot(p))) {
        return reply.code(403).send({ error: "Path is not under data root" });
      }
      const resolved = await duplicateService.resolve(
        resolutions,
        (done, total) =>
          sender.send("image:searchStatsProgress", { done, total }),
      );
      if (resolved.removedImageIds.length > 0) {
        sender.send("image:removed", resolved.removedImageIds);
      }
      maintenanceService.scheduleAnalysis(0);
      return null;
    },
  );
}
