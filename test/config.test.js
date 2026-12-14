import assert from "node:assert/strict";
import { test } from "node:test";
import { loadConfig } from "../src/config.js";

test("development config has safe defaults and no implicit database URL", () => {
  const config = loadConfig({});

  assert.deepEqual(config, {
    appEnvironment: "development",
    host: "127.0.0.1",
    port: 3000,
    databaseUrl: null,
    logLevel: "info",
    maxRequestBodyBytes: 65536,
  });
  assert.equal(Object.isFrozen(config), true);
});

test("production requires a PostgreSQL database URL without echoing its value", () => {
  assert.throws(
    () => loadConfig({ APP_ENV: "production" }),
    (error) =>
      error.message.includes("DATABASE_URL") &&
      error.message.includes("required"),
  );

  const secretValue = "mysql://sensitive-user:sensitive-password@db.example/nmh";
  assert.throws(
    () => loadConfig({ APP_ENV: "production", DATABASE_URL: secretValue }),
    (error) =>
      error.message.includes("DATABASE_URL") &&
      error.message.includes("PostgreSQL") &&
      !error.message.includes(secretValue) &&
      !error.message.includes("sensitive-password"),
  );
});

test("invalid listener, logging, and request-limit settings fail with setting names", () => {
  for (const [env, setting] of [
    [{ PORT: "3000;secret" }, "PORT"],
    [{ HOST: "https://example.com" }, "HOST"],
    [{ LOG_LEVEL: "verbose" }, "LOG_LEVEL"],
    [{ MAX_REQUEST_BODY_BYTES: "2048.5" }, "MAX_REQUEST_BODY_BYTES"],
    [{ DATABASE_URL: "not-a-url-with-secret" }, "DATABASE_URL"],
  ]) {
    assert.throws(() => loadConfig(env), (error) => error.message.includes(setting));
  }
});
