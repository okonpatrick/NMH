import assert from "node:assert/strict";
import { test } from "node:test";
import { createPostgresDatabase } from "../src/database/postgres.js";
import {
  assertSafeDevelopmentReset,
  assertSafeDevelopmentTarget,
} from "../scripts/database.js";

test("database connection failures are actionable without exposing the URL", async () => {
  const databaseUrl =
    "postgresql://sensitive-user:sensitive-password@127.0.0.1:1/nmh_test";
  const database = createPostgresDatabase(databaseUrl);
  try {
    await assert.rejects(
      database.checkConnection(),
      (error) =>
        error.message.includes("PostgreSQL connection check failed") &&
        error.message.includes("Verify DATABASE_URL") &&
        !error.message.includes("sensitive-user") &&
        !error.message.includes("sensitive-password") &&
        !error.message.includes(databaseUrl),
    );
  } finally {
    await database.close();
  }
});

test("development reset is limited to confirmed local nmh_dev targets", () => {
  const config = {
    appEnvironment: "development",
    databaseUrl: "postgresql://local-user:local-password@localhost:5432/nmh_dev",
  };
  assert.doesNotThrow(() => assertSafeDevelopmentTarget(config, "development"));
  assert.doesNotThrow(() => assertSafeDevelopmentReset(config, true, "development"));
  assert.throws(() => assertSafeDevelopmentTarget(config, ""), /set explicitly/);
  assert.throws(
    () =>
      assertSafeDevelopmentTarget(
        { ...config, appEnvironment: "production" },
        "production",
      ),
    /APP_ENV=development/,
  );
  assert.throws(
    () => assertSafeDevelopmentReset(config, false, "development"),
    /--confirm-reset/,
  );
  assert.throws(
    () =>
      assertSafeDevelopmentReset(
        { ...config, databaseUrl: "postgresql://user:pass@db.example/nmh_dev" },
        true,
        "development",
      ),
    /local nmh_dev database/,
  );
  assert.throws(
    () =>
      assertSafeDevelopmentReset(
        { ...config, databaseUrl: "postgresql://user:pass@localhost/nmh_prod" },
        true,
        "development",
      ),
    /local nmh_dev database/,
  );
  assert.throws(
    () =>
      assertSafeDevelopmentReset(
        {
          ...config,
          databaseUrl: "postgresql://user:pass@localhost/nmh_dev?host=db.example",
        },
        true,
        "development",
      ),
    /connection overrides/,
  );
  assert.doesNotThrow(() =>
    assertSafeDevelopmentReset(
      { ...config, databaseUrl: "postgresql://user:pass@[::1]/nmh_dev" },
      true,
      "development",
    ),
  );
});
