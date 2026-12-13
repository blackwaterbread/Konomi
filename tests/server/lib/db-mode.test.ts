import { describe, expect, it } from "vitest";
import { resolveDbMode } from "../../../src/server/lib/db-mode";

describe("resolveDbMode", () => {
  it("defaults to SQLite when KONOMI_DB is unset or blank", () => {
    expect(resolveDbMode(undefined)).toBe("sqlite");
    expect(resolveDbMode("")).toBe("sqlite");
    expect(resolveDbMode("  ")).toBe("sqlite");
  });

  it("treats an external server like the bundled MariaDB", () => {
    expect(resolveDbMode("mariadb")).toBe("mariadb");
    expect(resolveDbMode("external")).toBe("mariadb");
    expect(resolveDbMode(" sqlite ")).toBe("sqlite");
  });

  it("rejects auto, which only the Docker entrypoint resolves", () => {
    expect(() => resolveDbMode("auto")).toThrow(/entrypoint/);
  });

  it("rejects an unknown value instead of falling back", () => {
    expect(() => resolveDbMode("mysql")).toThrow(/KONOMI_DB/);
    expect(() => resolveDbMode("SQLite")).toThrow(/KONOMI_DB/);
  });
});
