import pg from "pg";

const { Pool } = pg;
const SAFE_SYSTEM_ERROR_CODES = new Set([
  "ECONNABORTED",
  "ECONNREFUSED",
  "ECONNRESET",
  "EHOSTDOWN",
  "EHOSTUNREACH",
  "EAI_AGAIN",
  "ENETUNREACH",
  "ENOTFOUND",
  "ETIMEDOUT",
]);

export function databaseErrorCode(error) {
  const code = error?.code;
  if (typeof code !== "string") {
    return undefined;
  }
  const normalized = code.toUpperCase();
  return /^[0-9A-Z]{5}$/.test(normalized) || SAFE_SYSTEM_ERROR_CODES.has(normalized)
    ? normalized
    : undefined;
}

function connectionFailure(error) {
  const code =
    databaseErrorCode(error) ??
    (error?.message === "Query read timeout" ? "ETIMEDOUT" : undefined);
  const failure = new Error(
    `PostgreSQL connection check failed${code ? ` (${code})` : ""}. ` +
      "Verify DATABASE_URL and that PostgreSQL is available.",
  );
  if (code) {
    failure.code = code;
  }
  return failure;
}

export function createPostgresDatabase(databaseUrl, { logger = console } = {}) {
  if (!databaseUrl) {
    throw new Error("Invalid configuration: DATABASE_URL is required to start the application.");
  }

  const pool = new Pool({
    connectionString: databaseUrl,
    connectionTimeoutMillis: 5000,
    max: 10,
  });
  pool.on("error", (error) => {
    logger.error?.({
      event: "database.idle_client_error",
      error_code: databaseErrorCode(error),
    });
  });

  return {
    query: (text, values) => pool.query(text, values),
    async connect() {
      try {
        return await pool.connect();
      } catch (error) {
        throw connectionFailure(error);
      }
    },
    async checkConnection({ timeoutMs } = {}) {
      try {
        await pool.query({ text: "SELECT 1", query_timeout: timeoutMs });
      } catch (error) {
        throw connectionFailure(error);
      }
    },
    close: () => pool.end(),
  };
}
