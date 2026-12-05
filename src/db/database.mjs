import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { MigrationError, StorageError } from "../errors.mjs";

const migrations = [
  new URL("./migrations/001-initial.sql", import.meta.url),
  new URL("./migrations/002-run-checkpoints.sql", import.meta.url),
  new URL("./migrations/003-auth.sql", import.meta.url),
  new URL("./migrations/004-triggers.sql", import.meta.url),
  new URL("./migrations/005-duplicate-hashes.sql", import.meta.url),
  new URL("./migrations/006-agent-awareness.sql", import.meta.url),
  new URL("./migrations/007-agent-chat.sql", import.meta.url),
  new URL("./migrations/008-skills.sql", import.meta.url),
  new URL("./migrations/009-agent-message-history.sql", import.meta.url),
  new URL("./migrations/010-agent-written-files.sql", import.meta.url),
  new URL("./migrations/011-file-update-grants.sql", import.meta.url),
  new URL("./migrations/012-transaction-ledger.sql", import.meta.url),
  new URL("./migrations/013-agent-sqlite-tables.sql", import.meta.url),
  new URL("./migrations/014-retire-sqlite-ledger-tools.sql", import.meta.url),
  new URL("./migrations/015-drop-legacy-ledger-table.sql", import.meta.url),
  new URL("./migrations/016-run-effects.sql", import.meta.url),
];
export const SCHEMA_VERSION = migrations.length;

function migrate(database, now) {
  // Reserve the write lock before reading migration history so concurrent starts
  // cannot both decide to apply the same migration.
  // The constraint-table rebuild copies rows while the original table names
  // are briefly absent. Validate every reference before committing a migration.
  database.exec("PRAGMA foreign_keys = OFF");
  try {
    database.exec("BEGIN IMMEDIATE");
    try {
      database.exec(`
        CREATE TABLE IF NOT EXISTS schema_version (
          version INTEGER PRIMARY KEY,
          applied_at TEXT NOT NULL
        ) STRICT
      `);

      const applied = database.prepare("SELECT version FROM schema_version ORDER BY version").all();
      if (applied.length > migrations.length || applied.some(({ version }, index) => version !== index + 1)) {
        throw new MigrationError("Unsupported schema_version history");
      }

      const record = database.prepare("INSERT INTO schema_version (version, applied_at) VALUES (?, ?)");
      for (let index = applied.length; index < migrations.length; index++) {
        database.exec(readFileSync(migrations[index], "utf8"));
        record.run(index + 1, now().toISOString());
      }
      if (applied.length < migrations.length && database.prepare("PRAGMA foreign_key_check").get()) {
        throw new MigrationError("A migration left invalid database references");
      }
      database.exec("COMMIT");
    } catch (error) {
      database.exec("ROLLBACK");
      throw error;
    }
  } finally {
    database.exec("PRAGMA foreign_keys = ON");
  }
}

export function openDatabase(path, now = () => new Date()) {
  let database;
  try {
    database = new DatabaseSync(path, { enableForeignKeyConstraints: true });
    database.exec("PRAGMA busy_timeout = 5000");
  } catch (cause) {
    database?.close();
    throw new StorageError("Could not open the Lab Agents database", { cause });
  }

  try {
    migrate(database, now);
    return database;
  } catch (cause) {
    database.close();
    if (cause instanceof MigrationError) throw cause;
    throw new MigrationError("Could not migrate the Lab Agents database", { cause });
  }
}
