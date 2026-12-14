import pg from "pg";

const { Pool } = pg;

export function databaseErrorCode(error) {
  const code = error?.code;
  return typeof code === "string" && /^[A-Za-z0-9_]+$/.test(code) ? code : undefined;
}

function connectionFailure(error) {
  const code = databaseErrorCode(error);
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
      code: databaseErrorCode(error),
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
    async checkConnection() {
      try {
        await pool.query("SELECT 1");
      } catch (error) {
        throw connectionFailure(error);
      }
    },
    close: () => pool.end(),
  };
}
