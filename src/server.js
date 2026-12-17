import { randomUUID } from "node:crypto";
import { createServer } from "node:http";
import { performance } from "node:perf_hooks";
import { pathToFileURL } from "node:url";
import { TextDecoder } from "node:util";
import { loadConfig } from "./config.js";
import {
  PersistenceError,
  translatePersistenceError,
} from "./database/persistence-errors.js";
import { createPostgresDatabase, databaseErrorCode } from "./database/postgres.js";
import { authenticateRequest } from "./http/authentication.js";
import { hasAnyRole } from "./http/authorization.js";
import { registerRoutes } from "./http/routes.js";
import { CatalogueError, createCatalogueService } from "./modules/catalogue/index.js";
import { IdentityError, createIdentityService } from "./modules/identity/index.js";
import { createInventoryService } from "./modules/inventory/index.js";
import { createNotificationsService } from "./modules/notifications/index.js";
import { createOrdersService } from "./modules/orders/index.js";
import { createShopsService, ShopsError } from "./modules/shops/index.js";

export function createModuleServices({ database, authTokenSecret } = {}) {
  return Object.freeze({
    identity: createIdentityService({ database, authTokenSecret }),
    shops: createShopsService({ database }),
    catalogue: createCatalogueService({ database }),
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

function sendProblem(response, statusCode, body, requestId, headers = {}) {
  response.writeHead(statusCode, {
    "content-type": "application/problem+json; charset=utf-8",
    "cache-control": "no-store",
    "x-request-id": requestId,
    ...headers,
  });
  response.end(JSON.stringify(body));
}

const LOG_LEVEL_PRIORITY = { debug: 10, info: 20, warn: 30, error: 40 };
const REQUIRED_LOG_EVENTS = new Set([
  "http.server_started",
  "http.request_completed",
  "persistence.failure_translated",
  "persistence.operation_failed",
  "identity.registration_failed",
  "identity.sign_in_failed",
  "identity.request_failed",
  "shops.ownership_denied",
  "shops.conflict",
]);
const SERVICE_NAME = "neighbourhood-market-hub";
const READINESS_TIMEOUT_MS = 1000;
const SAFE_LOG_FIELDS = new Set([
  "event",
  "request_id",
  "http_method",
  "route",
  "operation",
  "status_code",
  "duration_ms",
  "environment",
  "host",
  "port",
  "config_key",
  "reason",
  "error_code",
  "database_error_code",
  "failure_category",
  "dependency",
  "outcome",
  "resource_type",
  "order_reference",
  "stock_conflict_id",
  "notification_work_id",
]);
const REQUEST_ID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const PERSISTENCE_OPERATIONS = new Map([
  ["applyForShop", "shop_application"],
  ["createShop", "shop"],
  ["listMyShops", "shop"],
  ["getMyShop", "shop"],
  ["updateMyShop", "shop"],
  ["reviewApplication", "shop_application"],
  ["decideApplication", "shop_application"],
  ["listSellerListings", "listing"],
  ["getSellerListing", "listing"],
  ["createListing", "listing"],
  ["updateListing", "listing"],
  ["archiveListing", "listing"],
]);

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

function withTimeout(promise, timeoutMs) {
  let timer;
  const timeout = new Promise((resolve, reject) => {
    timer = setTimeout(() => {
      const error = new Error("Readiness dependency check timed out");
      error.code = "ETIMEDOUT";
      reject(error);
    }, timeoutMs);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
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

function logIdentityRejection(logger, route, requestId, failureCategory) {
  logger.warn?.({
    event:
      route.operation === "register"
        ? "identity.registration_failed"
        : "identity.sign_in_failed",
    request_id: requestId,
    outcome: "rejected",
    failure_category: failureCategory,
  });
}

async function readRequestBody(request, maximumBytes, collectBody) {
  const contentLength = request.headers["content-length"];
  if (contentLength !== undefined && Number(contentLength) > maximumBytes) {
    return { tooLarge: true, body: null };
  }

  return new Promise((resolve, reject) => {
    let receivedBytes = 0;
    const chunks = [];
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
        resolve({ tooLarge: true, body: null });
        return;
      }
      if (collectBody) {
        chunks.push(chunk);
      }
    };
    const onEnd = () => {
      cleanup();
      resolve({
        tooLarge: false,
        body: collectBody ? Buffer.concat(chunks) : null,
      });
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
  database = null,
  modules = createModuleServices({ database, authTokenSecret: config.authTokenSecret }),
  logger = createLogger(config.logLevel),
} = {}) {
  const routes = registerRoutes(modules);
  const metrics = {
    requests_total: 0,
    request_outcomes: {
      success: 0,
      client_error: 0,
      server_error: 0,
      other: 0,
    },
    readiness: {
      state: "unknown",
      checks_total: 0,
      ready_total: 0,
      not_ready_total: 0,
      database_failures_total: 0,
    },
  };

  function recordReadinessFailure(requestId, errorCode) {
    const shouldLogFailure = metrics.readiness.state !== "not_ready";
    metrics.readiness.checks_total += 1;
    metrics.readiness.not_ready_total += 1;
    metrics.readiness.database_failures_total += 1;
    metrics.readiness.state = "not_ready";
    if (shouldLogFailure) {
      logger.error?.({
        event: "database.readiness_failed",
        request_id: requestId,
        dependency: "database",
        error_code: errorCode,
      });
    }
  }

  function recordReadinessSuccess(requestId) {
    const recovered = metrics.readiness.state === "not_ready";
    metrics.readiness.checks_total += 1;
    metrics.readiness.ready_total += 1;
    metrics.readiness.state = "ready";
    if (recovered) {
      logger.info?.({
        event: "database.readiness_recovered",
        request_id: requestId,
        dependency: "database",
        outcome: "ready",
      });
    }
  }

  return createServer(async (request, response) => {
    const requestId = getRequestId(request);
    const startedAt = performance.now();
    response.setHeader("x-request-id", requestId);
    let routeTemplate = "unmatched";
    response.once("finish", () => {
      const statusCode = response.statusCode;
      metrics.requests_total += 1;
      const outcome =
        statusCode >= 500
          ? "server_error"
          : statusCode >= 400
            ? "client_error"
            : statusCode >= 200 && statusCode < 300
              ? "success"
              : "other";
      metrics.request_outcomes[outcome] += 1;
      const severity =
        statusCode >= 500 &&
        !(statusCode === 503 && routeTemplate === "/health/ready")
          ? "error"
          : statusCode >= 400
            ? "warn"
            : "info";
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
      if (
        url.pathname === "/health/live" ||
        url.pathname === "/health/ready" ||
        url.pathname === "/health/metrics"
      ) {
        routeTemplate = url.pathname;
      } else if (matchedRoute) {
        routeTemplate = matchedRoute.template;
      }

      if (request.method === "GET" && url.pathname === "/health/live") {
        return sendJson(response, 200, { status: "live" }, requestId);
      }

      if (request.method === "GET" && url.pathname === "/health/ready") {
        if (!database) {
          recordReadinessFailure(requestId, "DATABASE_NOT_CONFIGURED");
          return sendJson(
            response,
            503,
            { status: "not_ready", dependency: "database" },
            requestId,
          );
        }
        try {
          await withTimeout(
            Promise.resolve().then(() =>
              database.checkConnection({ timeoutMs: READINESS_TIMEOUT_MS }),
            ),
            READINESS_TIMEOUT_MS,
          );
          recordReadinessSuccess(requestId);
          return sendJson(response, 200, { status: "ready" }, requestId);
        } catch (error) {
          recordReadinessFailure(
            requestId,
            databaseErrorCode(error) ?? "DATABASE_UNAVAILABLE",
          );
          return sendJson(
            response,
            503,
            { status: "not_ready", dependency: "database" },
            requestId,
          );
        }
      }

      if (request.method === "GET" && url.pathname === "/health/metrics") {
        return sendJson(
          response,
          200,
          {
            requests_total: metrics.requests_total,
            request_outcomes: { ...metrics.request_outcomes },
            readiness: { ...metrics.readiness },
          },
          requestId,
        );
      }

      if (!matchedRoute) {
        return sendJson(
          response,
          404,
          { error: { code: "NOT_FOUND", message: "Route not found." } },
          requestId,
        );
      }

      let actor = null;
      if (matchedRoute.requiresAuthentication) {
        actor = await authenticateRequest(request, {
          identity: modules.identity,
          tokenSecret: config.authTokenSecret,
        });
        if (!actor) {
          return sendProblem(
            response,
            401,
            {
              type: "about:blank",
              title: "Authentication required",
              status: 401,
              code: "UNAUTHENTICATED",
            },
            requestId,
            { "www-authenticate": "Bearer" },
          );
        }
        if (!hasAnyRole(actor, matchedRoute.requiredRoles)) {
          return sendProblem(
            response,
            403,
            {
              type: "about:blank",
              title: "Forbidden",
              status: 403,
              code: "FORBIDDEN",
            },
            requestId,
          );
        }
      }

      const requestBody = await readRequestBody(
        request,
        config.maxRequestBodyBytes,
        matchedRoute.requiresJsonBody,
      );
      if (requestBody.tooLarge) {
        if (matchedRoute.requiresJsonBody) {
          logIdentityRejection(logger, matchedRoute, requestId, "content_too_large");
        }
        response.shouldKeepAlive = false;
        response.setHeader("Connection", "close");
        if (matchedRoute.requiresJsonBody) {
          return sendProblem(
            response,
            413,
            {
              type: "about:blank",
              title: "Content too large",
              status: 413,
              code: "CONTENT_TOO_LARGE",
            },
            requestId,
          );
        }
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

      let body;
      if (matchedRoute.requiresJsonBody) {
        const contentType = request.headers["content-type"]
          ?.split(";")[0]
          .trim()
          .toLowerCase();
        if (!matchedRoute.jsonContentTypes.includes(contentType)) {
          logIdentityRejection(
            logger,
            matchedRoute,
            requestId,
            "unsupported_media_type",
          );
          return sendProblem(
            response,
            415,
            {
              type: "about:blank",
              title: "Unsupported media type",
              status: 415,
              code: "UNSUPPORTED_MEDIA_TYPE",
            },
            requestId,
          );
        }
        const contentEncoding = request.headers["content-encoding"]
          ?.trim()
          .toLowerCase();
        if (contentEncoding && contentEncoding !== "identity") {
          logIdentityRejection(
            logger,
            matchedRoute,
            requestId,
            "unsupported_content_encoding",
          );
          return sendProblem(
            response,
            415,
            {
              type: "about:blank",
              title: "Unsupported media type",
              status: 415,
              code: "UNSUPPORTED_MEDIA_TYPE",
            },
            requestId,
          );
        }
        if (requestBody.body.length === 0) {
          logIdentityRejection(logger, matchedRoute, requestId, "invalid_request");
          return sendProblem(
            response,
            400,
            {
              type: "about:blank",
              title: "Invalid request",
              status: 400,
              code: "INVALID_REQUEST",
            },
            requestId,
          );
        }
        try {
          body = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(requestBody.body));
        } catch {
          logIdentityRejection(logger, matchedRoute, requestId, "invalid_request");
          return sendProblem(
            response,
            400,
            {
              type: "about:blank",
              title: "Invalid request",
              status: 400,
              code: "INVALID_REQUEST",
            },
            requestId,
          );
        }
      }

      let result;
      try {
        result = await matchedRoute.invoke({ body, actor }, url);
      } catch (error) {
        const resourceType = PERSISTENCE_OPERATIONS.get(matchedRoute.operation);
        const persistenceError = error instanceof PersistenceError
          ? error
          : resourceType
            ? translatePersistenceError(error, { resourceType })
            : undefined;
        const responseError = persistenceError ?? error;
        if (
          responseError instanceof ShopsError ||
          responseError instanceof CatalogueError ||
          responseError instanceof PersistenceError
        ) {
          if (responseError instanceof PersistenceError) {
            logger.warn?.({
              event: "persistence.failure_translated",
              request_id: requestId,
              operation: matchedRoute.operation,
              outcome: responseError.status === 409
                ? "conflict"
                : responseError.status === 404
                  ? "denied"
                  : "rejected",
              failure_category: responseError.category,
              resource_type: responseError.resourceType,
              error_code: responseError.code,
              database_error_code: responseError.databaseErrorCode,
            });
          }
          if (responseError.category === "inaccessible_or_missing") {
            logger.warn?.({
              event: "shops.ownership_denied",
              request_id: requestId,
              outcome: "denied",
              failure_category: error.category,
              resource_type: "shop",
            });
          } else if (
            responseError.category === "slug_conflict" &&
            (responseError instanceof PersistenceError
              ? responseError.resourceType === "shop"
              : true)
          ) {
            logger.warn?.({
              event: "shops.conflict",
              request_id: requestId,
              outcome: "conflict",
              failure_category: responseError.category,
              resource_type: "shop",
              error_code: responseError.code,
            });
          }
          const problem = {
            type: "about:blank",
            title: responseError.title,
            status: responseError.status,
            code: responseError.code,
          };
          if (responseError.errors) {
            problem.errors = responseError.errors;
          }
          return sendProblem(response, responseError.status, problem, requestId);
        }
        if (resourceType) {
          const errorCode = databaseErrorCode(error);
          logger.error?.({
            event: "persistence.operation_failed",
            request_id: requestId,
            operation: matchedRoute.operation,
            outcome: "failure",
            failure_category: errorCode ? "database_failure" : "unexpected_failure",
            resource_type: resourceType,
            error_code: errorCode ?? "UNEXPECTED",
          });
          return sendProblem(
            response,
            500,
            {
              type: "about:blank",
              title: "Internal error",
              status: 500,
              code: "INTERNAL_ERROR",
            },
            requestId,
          );
        }
        if (matchedRoute.operation === "register" || matchedRoute.operation === "signIn") {
          if (error instanceof IdentityError) {
            logIdentityRejection(logger, matchedRoute, requestId, error.category);
            const problem = {
              type: "about:blank",
              title: error.title,
              status: error.status,
              code: error.code,
            };
            if (error.errors) {
              problem.errors = error.errors;
            }
            return sendProblem(response, error.status, problem, requestId);
          }
          const dependencyFailed = Boolean(databaseErrorCode(error));
          logger.error?.({
            event: "identity.request_failed",
            request_id: requestId,
            outcome: "failure",
            failure_category: dependencyFailed ? "dependency_failure" : "internal_error",
            ...(dependencyFailed ? { error_code: databaseErrorCode(error) } : {}),
          });
          return sendProblem(
            response,
            dependencyFailed ? 503 : 500,
            {
              type: "about:blank",
              title: dependencyFailed ? "Service temporarily unavailable" : "Internal error",
              status: dependencyFailed ? 503 : 500,
              code: dependencyFailed ? "TEMPORARILY_UNAVAILABLE" : "INTERNAL_ERROR",
            },
            requestId,
          );
        }
        throw error;
      }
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

      return sendJson(
        response,
        matchedRoute.successStatus,
        result,
        requestId,
      );
    } catch {
      if (response.destroyed || response.headersSent) {
        return;
      }
      logger.error?.({
        event: "http.unhandled_error",
        request_id: requestId,
        error_code: "UNEXPECTED",
      });
      return sendProblem(
        response,
        500,
        {
          type: "about:blank",
          title: "Internal error",
          status: 500,
          code: "INTERNAL_ERROR",
        },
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
