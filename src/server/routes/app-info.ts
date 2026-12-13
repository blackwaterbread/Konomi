import type { FastifyInstance } from "fastify";
import type { DbMode } from "../lib/db-mode";

/**
 * The server's own environment for the web build's App Info dialog: the
 * browser cannot know the runtime, platform or database of the machine it
 * talks to.
 */
export function registerAppInfoRoutes(
  app: FastifyInstance,
  options: { database: DbMode },
) {
  app.get("/api/app-info", async () => ({
    runtime: `Bun ${Bun.version}`,
    platform: process.platform,
    arch: process.arch,
    database: options.database,
  }));
}
