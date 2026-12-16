import { pathToFileURL } from "node:url";
import { loadConfig } from "../src/config.js";
import { createPostgresDatabase, databaseErrorCode } from "../src/database/postgres.js";
import { assertSafeDevelopmentTarget } from "./database.js";

const ALLOWED_ROLES = new Set(["seller", "administrator"]);

function readProvisioningInput(environment = process.env) {
  const email = environment.LOCAL_ROLE_EMAIL?.trim().toLowerCase();
  const role = environment.LOCAL_ROLE?.trim();
  if (!email || email.length > 254) {
    throw new Error("LOCAL_ROLE_EMAIL must name the registered local account.");
  }
  if (!ALLOWED_ROLES.has(role)) {
    throw new Error("LOCAL_ROLE must be seller or administrator.");
  }
  return { email, role };
}

async function main() {
  const config = loadConfig();
  assertSafeDevelopmentTarget(config);
  const { email, role } = readProvisioningInput();
  const database = createPostgresDatabase(config.databaseUrl);
  let client;
  try {
    await database.checkConnection();
    client = await database.connect();
    const result = await client.query(
      `WITH active_account AS (
         SELECT id FROM users WHERE lower(email) = $1 AND status = 'active'
       ), granted AS (
         INSERT INTO user_roles (user_id, role_code)
         SELECT id, $2 FROM active_account
         ON CONFLICT (user_id, role_code) DO NOTHING
       )
       SELECT EXISTS (SELECT 1 FROM active_account) AS account_found`,
      [email, role],
    );
    if (!result.rows[0].account_found) {
      throw new Error("No active local account matched LOCAL_ROLE_EMAIL.");
    }
    console.log(`Local ${role} role is ready for the registered account.`);
  } catch (error) {
    if (error.message.startsWith("LOCAL_ROLE_") || error.message.startsWith("No active local")) {
      throw error;
    }
    const code = databaseErrorCode(error);
    throw new Error(`Local role provisioning failed${code ? ` (${code})` : ""}. Check the local database and migrations.`);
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

export { readProvisioningInput };
