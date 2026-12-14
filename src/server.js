import { randomUUID } from "node:crypto";
import { createServer } from "node:http";
import { performance } from "node:perf_hooks";
import { pathToFileURL } from "node:url";
import { loadConfig } from "./config.js";
import { createPostgresDatabase, databaseErrorCode } from "./database/postgres.js";
import { registerRoutes } from "./http/routes.js";
import { createCatalogueService } from "./modules/catalogue/index.js";
import { createIdentityService } from "./modules/identity/index.js";
import { createInventoryService } from "./modules/inventory/index.js";
import { createNotificationsService } from "./modules/notifications/index.js";
import { createOrdersService } from "./modules/orders/index.js";
import { createShopsService } from "./modules/shops/index.js";

export function createModuleServices() {
  return Object.freeze({
    identity: createIdentityService(),
    shops: createShopsService(),
    catalogue: createCatalogueService(),
    inventory: createInventoryService(),
    orders: createOrdersService(),
    notifications: createNotificationsService(),
  });
}

function sendJson(response, statusCode, body, requestId) {
  response.writeHead(statusCode, {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
    "x-request-id": requestId,
  });
  response.end(JSON.stringify(body));
}

const LOG_LEVEL_PRIORITY = { debug: 10, info: 20, warn: 30, error: 40 };
const REQUIRED_LOG_EVENTS = new Set(["http.server_started", "http.request_completed"]);
const SERVICE_NAME = "neighbourhood-market-hub";
const SAFE_LOG_FIELDS = new Set([
  "event",
  "request_id",
  "http_method",
  "route",
  "status_code",
  "duration_ms",
  "environment",
  "host",
  "port",
  "config_key",
  "reason",
  "error_code",
  "dependency",
  "outcome",
  "order_reference",
  "stock_conflict_id",
  "notification_work_id",
]);
const REQUEST_ID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function createLogger(level) {
  function write(severity, event) {
    if (
      !REQUIRED_LOG_EVENTS.has(event.event) &&
      LOG_LEVEL_PRIORITY[severity] < LOG_LEVEL_PRIORITY[level]
    ) {
      return;
    }
    const output = severity === "error" ? console.error : console.log;
    const record = {
      timestamp: new Date().toISOString(),
      level: severity,
      service: SERVICE_NAME,
    };
    for (const [field, value] of Object.entries(event)) {
      if (SAFE_LOG_FIELDS.has(field) && value !== undefined) {
        record[field] = value;
      }
    }
    output(JSON.stringify(record));
  }

  return {
    info: (event) => write("info", event),
    warn: (event) => write("warn", event),
    error: (event) => write("error", event),
  };
}

function getRequestId(request) {
  const inbound = request.headers["x-request-id"];
  return typeof inbound === "string" && REQUEST_ID_PATTERN.test(inbound)
    ? inbound.toLowerCase()
    : randomUUID();
}

function logStartupFailure(error) {
  const message = error instanceof Error ? error.message : "";
  const configFailure = /^Invalid configuration: ([A-Z_]+) (.+)\.$/.exec(message);
  const event = configFailure
    ? "config.validation_failed"
    : message.startsWith("PostgreSQL connection check failed")
      ? "database.startup_failed"
      : "http.startup_failed";
  const record = {
    timestamp: new Date().toISOString(),
    level: "error",
    service: SERVICE_NAME,
    event,
  };
  if (configFailure) {
    record.config_key = configFailure[1];
    record.reason = configFailure[2];
  } else {
    record.error_code = databaseErrorCode(error) ?? "STARTUP_FAILED";
  }
  process.stderr.write(`${JSON.stringify(record)}\n`);
}

async function isWithinBodyLimit(request, maximumBytes) {
  const contentLength = request.headers["content-length"];
  if (contentLength !== undefined && Number(contentLength) > maximumBytes) {
    return false;
  }

  return new Promise((resolve, reject) => {
    let receivedBytes = 0;
    const cleanup = () => {
      request.off("data", onData);
      request.off("end", onEnd);
      request.off("error", onError);
    };
    const onData = (chunk) => {
      receivedBytes += chunk.length;
      if (receivedBytes > maximumBytes) {
        cleanup();
        request.pause();
        resolve(false);
      }
    };
    const onEnd = () => {
      cleanup();
      resolve(true);
    };
    const onError = (error) => {
      cleanup();
      reject(error);
    };
    request.on("data", onData);
    request.once("end", onEnd);
    request.once("error", onError);
  });
}

export function createApplication({
  config = loadConfig(),
  modules = createModuleServices(),
  logger = createLogger(config.logLevel),
  database = null,
} = {}) {
  const routes = registerRoutes(modules);

  return createServer(async (request, response) => {
    const requestId = getRequestId(request);
    const startedAt = performance.now();
    response.setHeader("x-request-id", requestId);
    let routeTemplate = "unmatched";
    response.once("finish", () => {
      const statusCode = response.statusCode;
      const severity =
        statusCode >= 500 ? "error" : statusCode >= 400 ? "warn" : "info";
      logger[severity]?.({
        event: "http.request_completed",
        request_id: requestId,
        http_method: request.method,
        route: routeTemplate,
        status_code: statusCode,
        duration_ms: Math.round(performance.now() - startedAt),
      });
    });

    try {
      const url = new URL(request.url, "http://localhost");
      const matchedRoute = routes.find(
        (candidate) =>
          candidate.method === request.method && candidate.pattern.test(url.pathname),
      );
      if (url.pathname === "/health/live" || url.pathname === "/health/ready") {
        routeTemplate = url.pathname;
      } else if (matchedRoute) {
        routeTemplate = matchedRoute.template;
      }

      if (!(await isWithinBodyLimit(request, config.maxRequestBodyBytes))) {
        response.setHeader("Connection", "close");
        response.once("finish", () => request.destroy());
        return sendJson(
          response,
          413,
          {
            error: {
              code: "CONTENT_TOO_LARGE",
              message: "Request body exceeds the allowed size.",
            },
          },
          requestId,
        );
      }

      if (request.method === "GET" && url.pathname === "/health/live") {
        return sendJson(response, 200, { status: "live" }, requestId);
      }

      if (request.method === "GET" && url.pathname === "/health/ready") {
        if (!database) {
          return sendJson(response, 503, { status: "not_ready" }, requestId);
        }
        try {
          await database.checkConnection();
          return sendJson(response, 200, { status: "ready" }, requestId);
        } catch (error) {
          logger.error?.({
            event: "database.readiness_failed",
            request_id: requestId,
            error_code: databaseErrorCode(error) ?? "DATABASE_UNAVAILABLE",
          });
          return sendJson(response, 503, { status: "not_ready" }, requestId);
        }
      }

      if (!matchedRoute) {
        return sendJson(
          response,
          404,
          { error: { code: "NOT_FOUND", message: "Route not found." } },
          requestId,
        );
      }

      const result = await matchedRoute.invoke();
      if (result?.kind === "not_implemented") {
        return sendJson(
          response,
          501,
          {
            error: {
              code: "FEATURE_NOT_IMPLEMENTED",
              module: result.module,
              operation: result.operation,
            },
          },
          requestId,
        );
      }

      return sendJson(response, 200, result, requestId);
    } catch {
      if (response.destroyed || response.headersSent) {
        return;
      }
      logger.error?.({
        event: "http.unhandled_error",
        request_id: requestId,
        error_code: "UNEXPECTED",
      });
      return sendJson(
        response,
        500,
        { error: { code: "INTERNAL_ERROR", message: "An unexpected error occurred." } },
        requestId,
      );
    }
  });
}

export async function startServer({
  config = loadConfig(),
  logger = createLogger(config.logLevel),
  database = createPostgresDatabase(config.databaseUrl, { logger }),
} = {}) {
  try {
    await database.checkConnection();
  } catch (error) {
    await database.close();
    throw error;
  }
  const server = createApplication({ config, logger, database });
  server.once("close", () => {
    database.close().catch((error) => {
      logger.error?.({
        event: "database.pool_close_failed",
        error_code: databaseErrorCode(error),
      });
    });
  });
  await new Promise((resolve, reject) => {
    const onError = (error) => reject(error);
    server.once("error", onError);
    server.once("listening", () => {
      server.off("error", onError);
      const address = server.address();
      logger.info({
        event: "http.server_started",
        environment: config.appEnvironment,
        host: config.host,
        port: address.port,
      });
      resolve();
    });
    server.listen(config.port, config.host);
  }).catch(async (error) => {
    await database.close();
    throw error;
  });
  return server;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    startServer().catch((error) => {
      logStartupFailure(error);
      process.exitCode = 1;
    });
  } catch (error) {
    logStartupFailure(error);
    process.exitCode = 1;
  }
}
