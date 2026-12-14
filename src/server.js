import { randomUUID } from "node:crypto";
import { createServer } from "node:http";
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

function createLogger(level) {
  function write(severity, event) {
    if (LOG_LEVEL_PRIORITY[severity] < LOG_LEVEL_PRIORITY[level]) {
      return;
    }
    const output = severity === "error" ? console.error : console.log;
    output(JSON.stringify({ level: severity, ...event }));
  }

  return {
    info: (event) => write("info", event),
    error: (event) => write("error", event),
  };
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
    const requestId = randomUUID();

    try {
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

      const url = new URL(request.url, "http://localhost");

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
            requestId,
            code: databaseErrorCode(error),
          });
          return sendJson(response, 503, { status: "not_ready" }, requestId);
        }
      }

      const matchedRoute = routes.find(
        (candidate) =>
          candidate.method === request.method && candidate.pattern.test(url.pathname),
      );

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
      logger.error?.({ event: "http.unhandled_error", requestId });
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
        code: databaseErrorCode(error),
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
      console.error(error.message);
      process.exitCode = 1;
    });
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
