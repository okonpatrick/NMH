import { randomUUID } from "node:crypto";
import { createServer } from "node:http";
import { pathToFileURL } from "node:url";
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

export function createApplication({ modules = createModuleServices(), logger = console } = {}) {
  const routes = registerRoutes(modules);

  return createServer(async (request, response) => {
    const requestId = randomUUID();

    try {
      const url = new URL(request.url, "http://localhost");

      if (request.method === "GET" && url.pathname === "/health/live") {
        return sendJson(response, 200, { status: "live" }, requestId);
      }

      if (request.method === "GET" && url.pathname === "/health/ready") {
        return sendJson(response, 200, { status: "ready" }, requestId);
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

export function startServer({ port = Number(process.env.PORT ?? 3000) } = {}) {
  if (!Number.isInteger(port) || port < 0 || port > 65535) {
    throw new Error("PORT must be an integer between 0 and 65535.");
  }

  const server = createApplication();
  server.listen(port, () => {
    const address = server.address();
    console.log(`Neighbourhood Market Hub listening on port ${address.port}`);
  });
  return server;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  startServer();
}
