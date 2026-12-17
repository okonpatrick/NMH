import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { once } from "node:events";
import { afterEach, test } from "node:test";
import { fileURLToPath } from "node:url";
import { loadConfig } from "../src/config.js";
import {
  createApplication,
  createLogger,
  createModuleServices,
  startServer,
} from "../src/server.js";

const servers = new Set();
const quietLogger = { info() {}, warn() {}, error() {} };
const serverEntry = fileURLToPath(new URL("../src/server.js", import.meta.url));

function runStartup(environment) {
  const childEnvironment = { ...process.env, ...environment };
  for (const key of [
    "APP_ENV",
    "DATABASE_URL",
    "AUTH_TOKEN_SECRET",
    "HOST",
    "PORT",
    "LOG_LEVEL",
    "MAX_REQUEST_BODY_BYTES",
  ]) {
    if (!(key in environment)) {
      delete childEnvironment[key];
    }
  }
  return spawnSync(process.execPath, [serverEntry], {
    encoding: "utf8",
    env: childEnvironment,
  });
}

function captureLogger(events) {
  return Object.fromEntries(
    ["info", "warn", "error"].map((level) => [
      level,
      (event) => events.push({ level, ...event }),
    ]),
  );
}

async function startApplication(options) {
  const server = createApplication({
    config: loadConfig({ APP_ENV: "test" }),
    logger: quietLogger,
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

test("valid request IDs are echoed and logged with safe route templates", async () => {
  const events = [];
  const baseUrl = await startApplication({ logger: captureLogger(events) });
  const suppliedId = "550E8400-E29B-41D4-A716-446655440000";
  const response = await fetch(`${baseUrl}/health/live`, {
    headers: { "x-request-id": suppliedId },
  });
  await response.text();

  assert.equal(response.headers.get("x-request-id"), suppliedId.toLowerCase());
  const completion = events.find((event) => event.event === "http.request_completed");
  assert.deepEqual(completion, {
    level: "info",
    event: "http.request_completed",
    request_id: suppliedId.toLowerCase(),
    http_method: "GET",
    route: "/health/live",
    status_code: 200,
    duration_ms: completion.duration_ms,
  });
  assert.equal(typeof completion.duration_ms, "number");

  const invalidIdResponse = await fetch(
    `${baseUrl}/v1/orders/private-order-id?access_token=must-not-be-logged`,
    { headers: { "x-request-id": "not-a-uuid" } },
  );
  await invalidIdResponse.text();
  const generatedId = invalidIdResponse.headers.get("x-request-id");
  assert.match(generatedId, /^[0-9a-f-]{36}$/);
  const safeRoute = events.find(
    (event) =>
      event.event === "http.request_completed" &&
      event.request_id === generatedId,
  );
  assert.equal(safeRoute.level, "warn");
  assert.equal(safeRoute.route, "/v1/orders/{id}");
  assert.equal(safeRoute.status_code, 401);
  assert.equal(JSON.stringify(events).includes("private-order-id"), false);
  assert.equal(JSON.stringify(events).includes("access_token"), false);

  const missingResponse = await fetch(
    `${baseUrl}/missing/private-customer-id?email=customer%40example.test`,
  );
  await missingResponse.text();
  const missingId = missingResponse.headers.get("x-request-id");
  const missingRoute = events.find(
    (event) =>
      event.event === "http.request_completed" && event.request_id === missingId,
  );
  assert.equal(missingRoute.level, "warn");
  assert.equal(missingRoute.route, "unmatched");
  assert.equal(missingRoute.status_code, 404);
  assert.equal(JSON.stringify(events).includes("private-customer-id"), false);
  assert.equal(JSON.stringify(events).includes("example.test"), false);
});

test("liveness remains healthy through database failure and readiness is counted safely", async () => {
  const unavailableBaseUrl = await startApplication();
  const unavailable = await fetch(`${unavailableBaseUrl}/health/ready`);
  assert.equal(unavailable.status, 503);
  assert.deepEqual(await unavailable.json(), {
    status: "not_ready",
    dependency: "database",
  });

  const events = [];
  let databaseAvailable = false;
  const failedBaseUrl = await startApplication({
    database: {
      checkConnection: async () => {
        if (databaseAvailable) {
          return;
        }
        const error = new Error("database credentials must not escape");
        error.code = "ECONNREFUSED";
        throw error;
      },
    },
    logger: captureLogger(events),
  });
  const live = await fetch(`${failedBaseUrl}/health/live`);
  assert.equal(live.status, 200);
  assert.deepEqual(await live.json(), { status: "live" });
  assert.equal(events.some((event) => event.event === "database.readiness_failed"), false);

  const notFound = await fetch(`${failedBaseUrl}/missing`);
  assert.equal(notFound.status, 404);
  await notFound.text();
  const failedResponses = [];
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const failed = await fetch(`${failedBaseUrl}/health/ready`);
    assert.equal(failed.status, 503);
    assert.deepEqual(await failed.json(), {
      status: "not_ready",
      dependency: "database",
    });
    failedResponses.push(failed);
  }

  const failedMetricsResponse = await fetch(`${failedBaseUrl}/health/metrics`);
  const failedMetrics = await failedMetricsResponse.json();
  assert.equal(failedMetrics.requests_total, 4);
  assert.deepEqual(failedMetrics.request_outcomes, {
    success: 1,
    client_error: 1,
    server_error: 2,
    other: 0,
  });
  assert.deepEqual(failedMetrics.readiness, {
    state: "not_ready",
    checks_total: 2,
    ready_total: 0,
    not_ready_total: 2,
    database_failures_total: 2,
  });
  const readinessFailures = events.filter(
    (event) => event.event === "database.readiness_failed",
  );
  assert.equal(readinessFailures.length, 1);
  assert.deepEqual(readinessFailures[0], {
    level: "error",
    event: "database.readiness_failed",
    request_id: failedResponses[0].headers.get("x-request-id"),
    dependency: "database",
    error_code: "ECONNREFUSED",
  });
  assert.equal(
    events.filter(
      (event) =>
        event.event === "http.request_completed" &&
        event.route === "/health/ready" &&
        event.status_code === 503 &&
        event.level === "warn",
    ).length,
    2,
  );
  assert.equal(JSON.stringify(events).includes("database credentials"), false);

  databaseAvailable = true;
  const ready = await fetch(`${failedBaseUrl}/health/ready`);
  assert.equal(ready.status, 200);
  assert.deepEqual(await ready.json(), { status: "ready" });
  assert.ok(events.some((event) => event.event === "database.readiness_recovered"));

  const recoveredMetricsResponse = await fetch(`${failedBaseUrl}/health/metrics`);
  const recoveredMetrics = await recoveredMetricsResponse.json();
  assert.equal(recoveredMetrics.requests_total, 6);
  assert.deepEqual(recoveredMetrics.request_outcomes, {
    success: 3,
    client_error: 1,
    server_error: 2,
    other: 0,
  });
  assert.deepEqual(recoveredMetrics.readiness, {
    state: "ready",
    checks_total: 3,
    ready_total: 1,
    not_ready_total: 2,
    database_failures_total: 2,
  });
});

test("readiness bounds a stalled database check and reports a safe timeout category", async () => {
  const events = [];
  let timeoutMs;
  const baseUrl = await startApplication({
    database: {
      checkConnection: (options) => {
        timeoutMs = options.timeoutMs;
        return new Promise(() => {});
      },
    },
    logger: captureLogger(events),
  });
  const startedAt = Date.now();
  const response = await fetch(`${baseUrl}/health/ready`);
  const elapsedMs = Date.now() - startedAt;

  assert.equal(timeoutMs, 1000);
  assert.ok(elapsedMs < 2500);
  assert.equal(response.status, 503);
  assert.deepEqual(await response.json(), {
    status: "not_ready",
    dependency: "database",
  });
  assert.deepEqual(
    events.find((event) => event.event === "database.readiness_failed"),
    {
      level: "error",
      event: "database.readiness_failed",
      request_id: response.headers.get("x-request-id"),
      dependency: "database",
      error_code: "ETIMEDOUT",
    },
  );
  assert.equal(JSON.stringify(events).includes("timed out"), false);
});

test("server startup checks database connectivity before listening", async () => {
  let checks = 0;
  const events = [];
  const database = {
    checkConnection: async () => {
      checks += 1;
    },
    close: async () => {},
  };
  const server = await startServer({
    config: loadConfig({ APP_ENV: "test", PORT: "0" }),
    database,
    logger: captureLogger(events),
  });
  servers.add(server);

  assert.equal(checks, 1);
  assert.equal(server.listening, true);
  assert.equal(events[0].event, "http.server_started");
  assert.equal(events[0].level, "info");
});

test("default logger preserves startup and completion events at every configured level", async () => {
  for (const logLevel of ["debug", "info", "warn", "error"]) {
    const records = [];
    const originalLog = console.log;
    const originalError = console.error;
    const capture = (line) => records.push(JSON.parse(line));
    console.log = capture;
    console.error = capture;

    let server;
    try {
      server = await startServer({
        config: loadConfig({ APP_ENV: "test", LOG_LEVEL: logLevel, PORT: "0" }),
        database: {
          checkConnection: async () => {},
          close: async () => {},
        },
      });
      servers.add(server);

      const baseUrl = `http://127.0.0.1:${server.address().port}`;
      const responses = [];
      for (const [path, method] of [
        ["/health/live", "GET"],
        ["/missing", "GET"],
        ["/v1/orders", "POST"],
      ]) {
        const response = await fetch(`${baseUrl}${path}`, { method });
        await response.text();
        responses.push(response);
      }

      const startup = records.filter((record) => record.event === "http.server_started");
      assert.equal(startup.length, 1, `startup record missing at LOG_LEVEL=${logLevel}`);
      assert.equal(startup[0].level, "info");
      assert.equal(startup[0].service, "neighbourhood-market-hub");
      assert.equal(startup[0].environment, "test");
      assert.equal(typeof startup[0].port, "number");

      const completions = records.filter(
        (record) => record.event === "http.request_completed",
      );
      assert.equal(completions.length, responses.length);
      for (const [index, response] of responses.entries()) {
        const completion = completions.find(
          (record) => record.request_id === response.headers.get("x-request-id"),
        );
        assert.ok(completion, `completion record missing at LOG_LEVEL=${logLevel}`);
        assert.equal(completion.status_code, response.status);
        assert.equal(response.status, [200, 404, 401][index]);
        assert.equal(completion.event, "http.request_completed");
        assert.equal(completion.service, "neighbourhood-market-hub");
        assert.equal(completion.request_id, response.headers.get("x-request-id"));
        assert.equal(
          completion.level,
          response.status >= 500 ? "error" : response.status >= 400 ? "warn" : "info",
        );
        assert.equal(completion.http_method, index === 2 ? "POST" : "GET");
        assert.equal(completion.route, ["/health/live", "unmatched", "/v1/orders"][index]);
        assert.equal(Number.isFinite(completion.duration_ms), true);
        assert.ok(completion.duration_ms >= 0);
      }
    } finally {
      console.log = originalLog;
      console.error = originalError;
      if (server) {
        servers.delete(server);
        await new Promise((resolve, reject) =>
          server.close((error) => (error ? reject(error) : resolve())),
        );
      }
    }
  }
});

test("startup logs configuration and database failures as safe structured records", () => {
  const configFailure = runStartup({ APP_ENV: "production" });
  assert.equal(configFailure.status, 1);
  const configRecord = JSON.parse(configFailure.stderr.trim());
  assert.equal(configRecord.event, "config.validation_failed");
  assert.equal(configRecord.level, "error");
  assert.equal(configRecord.config_key, "DATABASE_URL");
  assert.equal(configRecord.service, "neighbourhood-market-hub");

  const databaseFailure = runStartup({
    APP_ENV: "development",
    AUTH_TOKEN_SECRET: "test-only-signing-secret-with-32-bytes",
    DATABASE_URL:
      "postgresql://sensitive-user:sensitive-password@127.0.0.1:1/nmh_dev",
  });
  assert.equal(databaseFailure.status, 1);
  const databaseRecord = JSON.parse(databaseFailure.stderr.trim());
  assert.equal(databaseRecord.event, "database.startup_failed");
  assert.equal(databaseRecord.level, "error");
  assert.equal(databaseRecord.error_code, "ECONNREFUSED");
  assert.equal(databaseFailure.stderr.includes("sensitive-password"), false);
  assert.equal(databaseFailure.stderr.includes("postgresql://"), false);
});

test("known public routes delegate to their public service boundary", async () => {
  const modules = createModuleServices();
  const baseUrl = await startApplication({ modules });
  const response = await fetch(`${baseUrl}/v1/listings`);

  assert.equal(response.status, 501);
  assert.deepEqual(await response.json(), {
    error: {
      code: "FEATURE_NOT_IMPLEMENTED",
      module: "catalogue",
      operation: "browseListings",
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
    catalogue: {
      browseListings: () => {
        throw new Error("database password must not escape");
      },
    },
  };
  const baseUrl = await startApplication({
    modules,
    logger: captureLogger(events),
  });
  const response = await fetch(`${baseUrl}/v1/listings`);
  const body = await response.text();

  assert.equal(response.status, 500);
  assert.equal(response.headers.get("content-type"), "application/problem+json; charset=utf-8");
  assert.equal(body.includes("database password"), false);
  assert.deepEqual(JSON.parse(body), {
    type: "about:blank",
    title: "Internal error",
    status: 500,
    code: "INTERNAL_ERROR",
  });
  assert.deepEqual(
    events.find((event) => event.event === "http.unhandled_error"),
    {
      level: "error",
      event: "http.unhandled_error",
      request_id: response.headers.get("x-request-id"),
      error_code: "UNEXPECTED",
    },
  );
  assert.ok(
    events.some(
      (event) =>
        event.event === "http.request_completed" &&
        event.request_id === response.headers.get("x-request-id") &&
        event.status_code === 500,
    ),
  );
});

test("request bodies over the configured limit are rejected before routing", async () => {
  const config = { ...loadConfig({ APP_ENV: "test" }), maxRequestBodyBytes: 1024 };
  const baseUrl = await startApplication({ config });
  const response = await fetch(`${baseUrl}/v1/identity/register`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: "x".repeat(1025),
  });

  assert.equal(response.status, 413);
  assert.deepEqual(await response.json(), {
    type: "about:blank",
    title: "Content too large",
    status: 413,
    code: "CONTENT_TOO_LARGE",
  });
});

test("chunked request bodies over the configured limit are rejected", async () => {
  const config = { ...loadConfig({ APP_ENV: "test" }), maxRequestBodyBytes: 1024 };
  const baseUrl = await startApplication({ config });
  const response = await fetch(`${baseUrl}/v1/identity/register`, {
    method: "POST",
    headers: { "content-type": "application/json" },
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
  assert.equal((await response.json()).code, "CONTENT_TOO_LARGE");
});

test("default logger emits structured fields and filters unapproved data", () => {
  const records = [];
  const originalLog = console.log;
  console.log = (line) => records.push(JSON.parse(line));
  try {
    createLogger("info").info({
      event: "test.safe_fields",
      request_id: "550e8400-e29b-41d4-a716-446655440000",
      order_reference: "NMH-DEMO-1001",
      authorization: "Bearer do-not-log",
      request_body: "private details",
    });
    createLogger("error").warn({
      event: "shops.conflict",
      request_id: "550e8400-e29b-41d4-a716-446655440000",
      outcome: "conflict",
      failure_category: "slug_conflict",
      resource_type: "shop",
      error_code: "SHOP_SLUG_UNAVAILABLE",
      slug: "private-shop-name",
    });
    createLogger("error").warn({
      event: "persistence.failure_translated",
      request_id: "550e8400-e29b-41d4-a716-446655440000",
      operation: "createListing",
      outcome: "rejected",
      failure_category: "constrained_value",
      resource_type: "listing",
      error_code: "VALIDATION_FAILED",
      database_error_code: "23514",
      constraint: "private_constraint_name",
      sql: "private SQL statement",
      request_body: "private request values",
    });
  } finally {
    console.log = originalLog;
  }

  assert.deepEqual(records, [
    {
      timestamp: records[0].timestamp,
      level: "info",
      service: "neighbourhood-market-hub",
      event: "test.safe_fields",
      request_id: "550e8400-e29b-41d4-a716-446655440000",
      order_reference: "NMH-DEMO-1001",
    },
    {
      timestamp: records[1].timestamp,
      level: "warn",
      service: "neighbourhood-market-hub",
      event: "shops.conflict",
      request_id: "550e8400-e29b-41d4-a716-446655440000",
      outcome: "conflict",
      failure_category: "slug_conflict",
      resource_type: "shop",
      error_code: "SHOP_SLUG_UNAVAILABLE",
    },
    {
      timestamp: records[2].timestamp,
      level: "warn",
      service: "neighbourhood-market-hub",
      event: "persistence.failure_translated",
      request_id: "550e8400-e29b-41d4-a716-446655440000",
      operation: "createListing",
      outcome: "rejected",
      failure_category: "constrained_value",
      resource_type: "listing",
      error_code: "VALIDATION_FAILED",
      database_error_code: "23514",
    },
  ]);
  assert.equal(Number.isNaN(Date.parse(records[0].timestamp)), false);
  assert.equal(Number.isNaN(Date.parse(records[1].timestamp)), false);
  assert.equal(Number.isNaN(Date.parse(records[2].timestamp)), false);
  assert.equal(JSON.stringify(records).includes("private-shop-name"), false);
  assert.equal(JSON.stringify(records).includes("private_constraint_name"), false);
  assert.equal(JSON.stringify(records).includes("private SQL statement"), false);
  assert.equal(JSON.stringify(records).includes("private request values"), false);
});
