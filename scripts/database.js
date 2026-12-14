import { createHash } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import { fileURLToPath, pathToFileURL } from "node:url";
import { loadConfig } from "../src/config.js";
import { createPostgresDatabase, databaseErrorCode } from "../src/database/postgres.js";

const MIGRATIONS_DIRECTORY = fileURLToPath(
  new URL("../db/migrations/", import.meta.url),
);
const MIGRATION_PATTERN = /^(\d{3,})_([a-z0-9_]+)\.sql$/;
const MIGRATION_LOCK_KEY = "781342219";

async function readMigrations() {
  const entries = await readdir(MIGRATIONS_DIRECTORY);
  const files = entries.filter((name) => name.endsWith(".sql"));
  for (const name of files) {
    if (!MIGRATION_PATTERN.test(name)) {
      throw new Error(`Invalid migration filename: ${name}`);
    }
  }
  files.sort(
    (left, right) =>
      Number(MIGRATION_PATTERN.exec(left)[1]) -
      Number(MIGRATION_PATTERN.exec(right)[1]),
  );
  const versions = files.map((name) => MIGRATION_PATTERN.exec(name)[1]);
  if (new Set(versions).size !== versions.length) {
    throw new Error("Migration filenames must use unique version numbers.");
  }
  return Promise.all(
    files.map(async (name) => {
      const match = MIGRATION_PATTERN.exec(name);
      const sql = await readFile(new URL(`../db/migrations/${name}`, import.meta.url), "utf8");
      return {
        version: match[1],
        name,
        sql,
        checksum: createHash("sha256").update(sql).digest("hex"),
      };
    }),
  );
}

async function ensureMigrationTable(client) {
  await client.query(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      version text PRIMARY KEY,
      name text NOT NULL,
      checksum char(64) NOT NULL,
      applied_at timestamptz NOT NULL DEFAULT now()
    )
  `);
}

async function appliedMigrations(client) {
  const result = await client.query(
    "SELECT version, name, checksum, applied_at FROM schema_migrations ORDER BY version",
  );
  return new Map(result.rows.map((row) => [row.version, row]));
}

function assertKnownMigrations(migrations, applied) {
  const known = new Map(migrations.map((migration) => [migration.version, migration]));
  for (const [version, row] of applied) {
    const migration = known.get(version);
    if (!migration) {
      throw new Error("Database contains a migration version absent from this checkout.");
    }
    if (row.name !== migration.name || row.checksum.trim() !== migration.checksum) {
      throw new Error(
        `Applied migration ${version} differs from its checked-in file; add a new migration instead of editing it.`,
      );
    }
  }
}

async function applyPendingMigrations(client, migrations, applied) {
  assertKnownMigrations(migrations, applied);
  const pending = migrations.filter((migration) => !applied.has(migration.version));
  for (const migration of pending) {
    let transactionStarted = false;
    try {
      await client.query("BEGIN");
      transactionStarted = true;
      await client.query(migration.sql);
      await client.query(
        `INSERT INTO schema_migrations (version, name, checksum)
         VALUES ($1, $2, $3)`,
        [migration.version, migration.name, migration.checksum],
      );
      await client.query("COMMIT");
      transactionStarted = false;
      console.log(`Applied ${migration.version} ${migration.name}`);
    } catch (error) {
      let rollbackFailed = false;
      if (transactionStarted) {
        try {
          await client.query("ROLLBACK");
        } catch {
          rollbackFailed = true;
        }
      }
      const code = databaseErrorCode(error);
      throw new Error(
        `Migration ${migration.version} failed${code ? ` (${code})` : ""}. ` +
          (rollbackFailed
            ? "Rollback could not be confirmed; inspect the database before retrying."
            : "The migration transaction was rolled back."),
      );
    }
  }
  if (pending.length === 0) {
    console.log("Database schema is up to date.");
  }
}

async function withMigrationLock(client, action) {
  await client.query("SELECT pg_advisory_lock($1::bigint)", [MIGRATION_LOCK_KEY]);
  try {
    return await action();
  } finally {
    await client.query("SELECT pg_advisory_unlock($1::bigint)", [MIGRATION_LOCK_KEY]);
  }
}

export async function applyMigrations(client) {
  const migrations = await readMigrations();
  await withMigrationLock(client, async () => {
    await ensureMigrationTable(client);
    await applyPendingMigrations(client, migrations, await appliedMigrations(client));
  });
}

export async function getMigrationStatus(client) {
  const migrations = await readMigrations();
  const exists = await client.query("SELECT to_regclass('schema_migrations') AS table_name");
  const applied = exists.rows[0].table_name
    ? await appliedMigrations(client)
    : new Map();
  assertKnownMigrations(migrations, applied);
  return migrations.map((migration) => {
    const record = applied.get(migration.version);
    return {
      version: migration.version,
      name: migration.name,
      status: record ? "applied" : "pending",
      appliedAt: record?.applied_at ?? null,
    };
  });
}

export function assertSafeDevelopmentTarget(
  config,
  environmentSetting = process.env.APP_ENV,
) {
  if (config.appEnvironment !== "development" || environmentSetting !== "development") {
    throw new Error("This local-only command requires APP_ENV=development to be set explicitly.");
  }
  const url = new URL(config.databaseUrl);
  const databaseName = decodeURIComponent(url.pathname.slice(1));
  const hostname = url.hostname.replace(/^\[|\]$/g, "").toLowerCase();
  const isLoopback = ["localhost", "127.0.0.1", "::1"].includes(hostname);
  if (!isLoopback || databaseName !== "nmh_dev" || url.search || url.hash) {
    throw new Error(
      "Local-only command refused. DATABASE_URL must target the local nmh_dev database without connection overrides.",
    );
  }
}

export function assertSafeDevelopmentReset(
  config,
  confirmed,
  environmentSetting = process.env.APP_ENV,
) {
  if (!confirmed) {
    throw new Error("Reset refused. Re-run with --confirm-reset to confirm local data deletion.");
  }
  assertSafeDevelopmentTarget(config, environmentSetting);
}

export async function resetLocalDevelopmentSchema(client) {
  const migrations = await readMigrations();
  await withMigrationLock(client, async () => {
    await client.query("DROP SCHEMA public CASCADE");
    await client.query("CREATE SCHEMA public");
    await ensureMigrationTable(client);
    await applyPendingMigrations(client, migrations, new Map());
  });
}

async function main() {
  const [command, ...arguments_] = process.argv.slice(2);
  if (!["migrate", "status", "reset"].includes(command)) {
    throw new Error("Usage: node scripts/database.js <migrate|status|reset>");
  }

  const config = loadConfig();
  if (command === "reset") {
    assertSafeDevelopmentReset(config, arguments_.includes("--confirm-reset"));
  }

  const database = createPostgresDatabase(config.databaseUrl);
  let client;
  try {
    await database.checkConnection();
    client = await database.connect();
    if (command === "migrate") {
      await applyMigrations(client);
    } else if (command === "status") {
      for (const migration of await getMigrationStatus(client)) {
        console.log(`${migration.version} ${migration.name} ${migration.status}`);
      }
    } else {
      await resetLocalDevelopmentSchema(client);
      console.log("Local development schema reset and migrated.");
    }
  } finally {
    client?.release();
    await database.close();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
