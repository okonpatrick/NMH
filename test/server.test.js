import assert from "node:assert/strict";
import { once } from "node:events";
import { afterEach, test } from "node:test";
import { loadConfig } from "../src/config.js";
import { createApplication, createModuleServices, startServer } from "../src/server.js";

const servers = new Set();

async function startApplication(options) {
  const server = createApplication({
    config: loadConfig({ APP_ENV: "test" }),
    ...options,
  });
  servers.add(server);
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  return `http://127.0.0.1:${server.address().port}`;
}

afterEach(async () => {
  await Promise.all(
    [...servers].map(
      (server) =>
        new Promise((resolve, reject) =>
          server.close((error) => (error ? reject(error) : resolve())),
        ),
    ),
  );
  servers.clear();
});

test("health endpoints return deterministic status and request ID", async () => {
  const baseUrl = await startApplication();
  const response = await fetch(`${baseUrl}/health/live`);

  assert.equal(response.status, 200);
  assert.match(response.headers.get("x-request-id"), /^[0-9a-f-]{36}$/);
  assert.deepEqual(await response.json(), { status: "live" });
});

test("readiness requires a successful database connection check", async () => {
  const unavailableBaseUrl = await startApplication();
  const unavailable = await fetch(`${unavailableBaseUrl}/health/ready`);
  assert.equal(unavailable.status, 503);
  assert.deepEqual(await unavailable.json(), { status: "not_ready" });

  const events = [];
  const failedBaseUrl = await startApplication({
    database: {
      checkConnection: async () => {
        const error = new Error("database credentials must not escape");
        error.code = "ECONNREFUSED";
        throw error;
      },
    },
    logger: { error: (event) => events.push(event) },
  });
  const failed = await fetch(`${failedBaseUrl}/health/ready`);
  assert.equal(failed.status, 503);
  assert.deepEqual(await failed.json(), { status: "not_ready" });
  assert.deepEqual(events, [
    {
      event: "database.readiness_failed",
      requestId: failed.headers.get("x-request-id"),
      code: "ECONNREFUSED",
    },
  ]);

  const readyBaseUrl = await startApplication({
    database: { checkConnection: async () => {} },
  });
  const ready = await fetch(`${readyBaseUrl}/health/ready`);
  assert.equal(ready.status, 200);
  assert.deepEqual(await ready.json(), { status: "ready" });
});

test("server startup checks database connectivity before listening", async () => {
  let checks = 0;
  const database = {
    checkConnection: async () => {
      checks += 1;
    },
    close: async () => {},
  };
  const server = await startServer({
    config: loadConfig({ APP_ENV: "test", PORT: "0" }),
    database,
    logger: { info: () => {} },
  });
  servers.add(server);

  assert.equal(checks, 1);
  assert.equal(server.listening, true);
});

test("known module routes delegate to their public service boundary", async () => {
  const modules = createModuleServices();
  const baseUrl = await startApplication({ modules });
  const response = await fetch(`${baseUrl}/v1/orders`, { method: "POST" });

  assert.equal(response.status, 501);
  assert.deepEqual(await response.json(), {
    error: {
      code: "FEATURE_NOT_IMPLEMENTED",
      module: "orders",
      operation: "submitOrder",
    },
  });
});

test("unknown paths and unsupported methods return a stable 404", async () => {
  const baseUrl = await startApplication();

  for (const [path, method] of [["/missing", "GET"], ["/v1/orders", "GET"]]) {
    const response = await fetch(`${baseUrl}${path}`, { method });
    assert.equal(response.status, 404);
    assert.deepEqual(await response.json(), {
      error: { code: "NOT_FOUND", message: "Route not found." },
    });
  }
});

test("unexpected errors return a safe response and log only correlation data", async () => {
  const events = [];
  const modules = {
    ...createModuleServices(),
    orders: {
      submitOrder: () => {
        throw new Error("database password must not escape");
      },
    },
  };
  const baseUrl = await startApplication({
    modules,
    logger: { error: (event) => events.push(event) },
  });
  const response = await fetch(`${baseUrl}/v1/orders`, { method: "POST" });
  const body = await response.text();

  assert.equal(response.status, 500);
  assert.equal(body.includes("database password"), false);
  assert.deepEqual(JSON.parse(body), {
    error: { code: "INTERNAL_ERROR", message: "An unexpected error occurred." },
  });
  assert.deepEqual(events, [
    { event: "http.unhandled_error", requestId: response.headers.get("x-request-id") },
  ]);
});

test("request bodies over the configured limit are rejected before routing", async () => {
  const config = { ...loadConfig({ APP_ENV: "test" }), maxRequestBodyBytes: 1024 };
  const baseUrl = await startApplication({ config });
  const response = await fetch(`${baseUrl}/v1/orders`, {
    method: "POST",
    body: "x".repeat(1025),
  });

  assert.equal(response.status, 413);
  assert.deepEqual(await response.json(), {
    error: {
      code: "CONTENT_TOO_LARGE",
      message: "Request body exceeds the allowed size.",
    },
  });
});

test("chunked request bodies over the configured limit are rejected", async () => {
  const config = { ...loadConfig({ APP_ENV: "test" }), maxRequestBodyBytes: 1024 };
  const baseUrl = await startApplication({ config });
  const response = await fetch(`${baseUrl}/v1/orders`, {
    method: "POST",
    body: new ReadableStream({
      start(controller) {
        controller.enqueue(new Uint8Array(1025));
        controller.close();
      },
    }),
    duplex: "half",
  });

  assert.equal(response.status, 413);
  assert.equal(response.headers.get("connection"), "close");
});
