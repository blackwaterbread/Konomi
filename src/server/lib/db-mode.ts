import path from "path";

export type DbMode = "sqlite" | "mariadb";

/**
 * Maps `KONOMI_DB` to the database the server uses. Unset or empty means
 * SQLite. `external` differs from `mariadb` only in whether the Docker
 * entrypoint starts the bundled MariaDB, so the app treats both alike.
 * `auto` is resolved by the entrypoint before the app starts; anything else,
 * `auto` included, is rejected rather than guessed.
 */
export function resolveDbMode(value: string | undefined): DbMode {
  const mode = (value ?? "").trim();
  if (mode === "" || mode === "sqlite") return "sqlite";
  if (mode === "mariadb" || mode === "external") return "mariadb";
  throw new Error(
    `Invalid KONOMI_DB=${JSON.stringify(value)}: expected sqlite, mariadb or external` +
      (mode === "auto" ? ' ("auto" is resolved by the Docker entrypoint)' : ""),
  );
}

/** Where the data lives, for the startup log. Never includes a password. */
export function describeDatabase(mode: DbMode): string {
  if (mode === "sqlite") {
    return path.join(process.env.KONOMI_USER_DATA ?? "", "konomi.db");
  }
  try {
    const url = new URL(process.env.DATABASE_URL ?? "");
    return `${url.hostname}:${url.port || "3306"}${url.pathname}`;
  } catch {
    return "(invalid DATABASE_URL)";
  }
}
