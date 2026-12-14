import { isIP } from "node:net";

const APPLICATION_ENVIRONMENTS = ["development", "test", "staging", "production"];
const LOG_LEVELS = ["debug", "info", "warn", "error"];
const DEFAULT_MAX_REQUEST_BODY_BYTES = 64 * 1024;
const MAX_REQUEST_BODY_BYTES_LIMIT = 1024 * 1024;

function invalid(name, expectation) {
  throw new Error(`Invalid configuration: ${name} ${expectation}.`);
}

function readEnum(env, name, fallback, allowed) {
  const value = env[name] ?? fallback;
  if (!allowed.includes(value)) {
    invalid(name, `must be one of ${allowed.join(", ")}`);
  }
  return value;
}

function readInteger(env, name, fallback, minimum, maximum) {
  const value = env[name] ?? String(fallback);
  if (!/^(0|[1-9]\d*)$/.test(value)) {
    invalid(name, "must be a base-10 integer");
  }

  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed < minimum || parsed > maximum) {
    invalid(name, `must be between ${minimum} and ${maximum}`);
  }
  return parsed;
}

function readHost(env) {
  const host = env.HOST ?? "127.0.0.1";
  const isHostname =
    host.length <= 253 &&
    host.split(".").every((label) => /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?$/.test(label));
  if (host.length === 0 || (isIP(host) === 0 && !isHostname)) {
    invalid("HOST", "must be an IP address or valid hostname");
  }
  return host;
}

function readDatabaseUrl(env, appEnvironment) {
  const value = env.DATABASE_URL;
  const required = appEnvironment !== "test";

  if (value === undefined && !required) {
    return null;
  }
  if (value === undefined || value.length === 0) {
    invalid("DATABASE_URL", required ? "is required" : "must not be empty when set");
  }

  try {
    const url = new URL(value);
    if (!["postgres:", "postgresql:"].includes(url.protocol) || !url.hostname) {
      invalid("DATABASE_URL", "must be a PostgreSQL connection URL");
    }
  } catch (error) {
    if (error.message.startsWith("Invalid configuration: DATABASE_URL")) {
      throw error;
    }
    invalid("DATABASE_URL", "must be a valid PostgreSQL connection URL");
  }

  return value;
}

function readAuthTokenSecret(env, appEnvironment) {
  const value = env.AUTH_TOKEN_SECRET;
  if (appEnvironment === "test" && value === undefined) {
    return null;
  }
  if (value === undefined || value.length === 0) {
    invalid("AUTH_TOKEN_SECRET", "is required");
  }
  if (Buffer.byteLength(value, "utf8") < 32) {
    invalid("AUTH_TOKEN_SECRET", "must contain at least 32 bytes");
  }
  return value;
}

/**
 * @typedef {object} AppConfig
 * @property {"development" | "test" | "staging" | "production"} appEnvironment
 * @property {string} host
 * @property {number} port
 * @property {string | null} databaseUrl
 * @property {string | null} authTokenSecret
 * @property {"debug" | "info" | "warn" | "error"} logLevel
 * @property {number} maxRequestBodyBytes
 */

/**
 * Read and validate all runtime settings once at the application boundary.
 * Error messages name the setting and expectation, never its configured value.
 * @param {NodeJS.ProcessEnv} [env]
 * @returns {Readonly<AppConfig>}
 */
export function loadConfig(env = process.env) {
  const appEnvironment = readEnum(
    env,
    "APP_ENV",
    "development",
    APPLICATION_ENVIRONMENTS,
  );

  return Object.freeze({
    appEnvironment,
    host: readHost(env),
    port: readInteger(env, "PORT", 3000, 0, 65535),
    databaseUrl: readDatabaseUrl(env, appEnvironment),
    authTokenSecret: readAuthTokenSecret(env, appEnvironment),
    logLevel: readEnum(env, "LOG_LEVEL", "info", LOG_LEVELS),
    maxRequestBodyBytes: readInteger(
      env,
      "MAX_REQUEST_BODY_BYTES",
      DEFAULT_MAX_REQUEST_BODY_BYTES,
      1024,
      MAX_REQUEST_BODY_BYTES_LIMIT,
    ),
  });
}
