import assert from "node:assert/strict";
import { test } from "node:test";
import { loadConfig } from "../src/config.js";

test("test config has safe defaults and no implicit database URL", () => {
  const config = loadConfig({ APP_ENV: "test" });

  assert.deepEqual(config, {
    appEnvironment: "test",
    host: "127.0.0.1",
    port: 3000,
    databaseUrl: null,
    authTokenSecret: null,
    logLevel: "info",
    maxRequestBodyBytes: 65536,
  });
  assert.equal(Object.isFrozen(config), true);
});

test("development config requires a database URL", () => {
  assert.throws(
    () => loadConfig({ APP_ENV: "development" }),
    (error) => error.message.includes("DATABASE_URL") && error.message.includes("required"),
  );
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

test("token signing secret is required outside tests and must have sufficient entropy", () => {
  const database = "postgresql://user:pass@localhost/nmh_dev";
  assert.throws(
    () => loadConfig({ APP_ENV: "development", DATABASE_URL: database }),
    (error) => error.message.includes("AUTH_TOKEN_SECRET"),
  );
  assert.throws(
    () =>
      loadConfig({
        APP_ENV: "development",
        DATABASE_URL: database,
        AUTH_TOKEN_SECRET: "too-short",
      }),
    (error) => error.message.includes("AUTH_TOKEN_SECRET"),
  );
  assert.equal(
    loadConfig({
      APP_ENV: "development",
      DATABASE_URL: database,
      AUTH_TOKEN_SECRET: "a".repeat(32),
    }).authTokenSecret,
    "a".repeat(32),
  );
});

test("invalid listener, logging, and request-limit settings fail with setting names", () => {
  for (const [env, setting] of [
    [{ APP_ENV: "test", PORT: "3000;secret" }, "PORT"],
    [{ APP_ENV: "test", HOST: "https://example.com" }, "HOST"],
    [{ APP_ENV: "test", LOG_LEVEL: "verbose" }, "LOG_LEVEL"],
    [{ APP_ENV: "test", MAX_REQUEST_BODY_BYTES: "2048.5" }, "MAX_REQUEST_BODY_BYTES"],
    [{ APP_ENV: "test", DATABASE_URL: "not-a-url-with-secret" }, "DATABASE_URL"],
  ]) {
    assert.throws(() => loadConfig(env), (error) => error.message.includes(setting));
  }
});
