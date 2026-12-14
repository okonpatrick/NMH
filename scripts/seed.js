import { readFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import { loadConfig } from "../src/config.js";
import { createPostgresDatabase, databaseErrorCode } from "../src/database/postgres.js";
import { assertSafeDevelopmentTarget } from "./database.js";

const SEED_FILE = new URL("../db/seeds/local_development.sql", import.meta.url);

export async function seedLocalMarketplace(client) {
  const seedSql = await readFile(SEED_FILE, "utf8");
  await client.query(seedSql);
}

async function main() {
  const config = loadConfig();
  assertSafeDevelopmentTarget(config);
  const database = createPostgresDatabase(config.databaseUrl);
  let client;
  let transactionStarted = false;
  try {
    await database.checkConnection();
    client = await database.connect();
    const schema = await client.query(
      "SELECT to_regclass('schema_migrations') IS NOT NULL AS present",
    );
    if (!schema.rows[0].present) {
      throw new Error("Apply the database baseline first with npm run db:migrate.");
    }
    const migration = await client.query(
      "SELECT EXISTS (SELECT 1 FROM schema_migrations WHERE version = '003') AS applied",
    );
    if (!migration.rows[0].applied) {
      throw new Error("Apply the latest database migrations first with npm run db:migrate.");
    }

    await client.query("BEGIN");
    transactionStarted = true;
    await seedLocalMarketplace(client);
    await client.query("COMMIT");
    transactionStarted = false;
    console.log("Local marketplace seed applied. Re-running restores the same sample records.");
  } catch (error) {
    if (transactionStarted) {
      try {
        await client.query("ROLLBACK");
      } catch {
        throw new Error("Local marketplace seed failed and rollback could not be confirmed.");
      }
    }
    if (error.message.startsWith("Apply the database baseline first")) {
      throw error;
    }
    const code = databaseErrorCode(error);
    throw new Error(
      `Local marketplace seed failed${code ? ` (${code})` : ""}. ` +
        "Check the local database and baseline migration.",
    );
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
