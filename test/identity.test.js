import assert from "node:assert/strict";
import { createHmac, timingSafeEqual } from "node:crypto";
import { once } from "node:events";
import { afterEach, test } from "node:test";
import { loadConfig } from "../src/config.js";
import { createApplication, createModuleServices } from "../src/server.js";

const TOKEN_SECRET = "test-only-signing-secret-with-32-bytes";
const servers = new Set();

function createIdentityDatabase() {
  const users = new Map();
  const credentials = new Map();
  const roles = new Map();
  const database = {
    async connect() {
      let snapshot;
      return {
        async query(sql, values = []) {
          if (sql === "BEGIN") {
            snapshot = {
              users: new Map(users),
              credentials: new Map(credentials),
              roles: new Map([...roles].map(([id, value]) => [id, [...value]])),
            };
            return { rows: [] };
          }
          if (sql === "COMMIT") {
            snapshot = null;
            return { rows: [] };
          }
          if (sql === "ROLLBACK") {
            users.clear();
            credentials.clear();
            roles.clear();
            for (const [email, user] of snapshot.users) users.set(email, user);
            for (const [id, hash] of snapshot.credentials) credentials.set(id, hash);
            for (const [id, userRoles] of snapshot.roles) roles.set(id, userRoles);
            return { rows: [] };
          }
          if (sql.startsWith("INSERT INTO users")) {
            const [id, email, displayName] = values;
            if (users.has(email)) {
              throw Object.assign(new Error("unique violation"), {
                code: "23505",
                constraint: "users_email_lower_uq",
              });
            }
            users.set(email, { id, email, display_name: displayName, status: "active" });
            return { rows: [] };
          }
          if (sql.startsWith("INSERT INTO user_credentials")) {
            credentials.set(values[0], values[1]);
            return { rows: [] };
          }
          if (sql.startsWith("INSERT INTO user_roles")) {
            roles.set(values[0], ["customer"]);
            return { rows: [] };
          }
          throw new Error("Unexpected test query");
        },
        release() {},
      };
    },
    async query(sql, values) {
      assert.match(sql, /FROM users/);
      const user = users.get(values[0]);
      if (!user) return { rows: [] };
      return {
        rows: [
          {
            ...user,
            password_hash: credentials.get(user.id),
            roles: roles.get(user.id) ?? [],
          },
        ],
      };
    },
  };
  return { database, users, credentials };
}

async function startIdentityApplication(database, events, logLevel = "info") {
  const config = loadConfig({
    APP_ENV: "test",
    AUTH_TOKEN_SECRET: TOKEN_SECRET,
    LOG_LEVEL: logLevel,
  });
  const server = createApplication({
    config,
    database,
    modules: createModuleServices({ database, authTokenSecret: config.authTokenSecret }),
    ...(events
      ? {
          logger: {
            info: (event) => events.push({ level: "info", ...event }),
            warn: (event) => events.push({ level: "warn", ...event }),
            error: (event) => events.push({ level: "error", ...event }),
          },
        }
      : {}),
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

test("registration stores only a password hash and public APIs return safe identity data", async () => {
  const state = createIdentityDatabase();
  const events = [];
  const baseUrl = await startIdentityApplication(state.database, events);
  const email = "  CUSTOMER@EXAMPLE.TEST ";
  const password = "correct horse battery staple";
  const response = await fetch(`${baseUrl}/v1/identity/register`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ displayName: "  Casey Customer ", email, password }),
  });

  assert.equal(response.status, 201);
  assert.match(response.headers.get("content-type"), /^application\/json/);
  const registration = await response.json();
  assert.deepEqual(registration.user, {
    id: registration.user.id,
    email: "customer@example.test",
    displayName: "Casey Customer",
    roles: ["customer"],
  });
  assert.match(registration.user.id, /^[0-9a-f-]{36}$/);
  assert.equal(JSON.stringify(registration).includes(password), false);
  assert.equal(Object.hasOwn(registration.user, "passwordHash"), false);

  const storedHash = state.credentials.get(registration.user.id);
  assert.match(storedHash, /^scrypt\$32768\$8\$1\$/);
  assert.equal(storedHash.includes(password), false);
  assert.equal(state.users.get("customer@example.test").email, "customer@example.test");
  assert.deepEqual(events[0], {
    level: "info",
    event: "http.request_completed",
    request_id: response.headers.get("x-request-id"),
    http_method: "POST",
    route: "/v1/identity/register",
    status_code: 201,
    duration_ms: events[0].duration_ms,
  });
});

test("registration validation and duplicates use safe stable problem responses", async () => {
  const state = createIdentityDatabase();
  const events = [];
  const baseUrl = await startIdentityApplication(state.database, events);
  const headers = { "content-type": "application/json" };
  const request = (body) =>
    fetch(`${baseUrl}/v1/identity/register`, {
      method: "POST",
      headers,
      body: JSON.stringify(body),
    });

  const unsupportedRole = await request({
    displayName: "Seller",
    email: "seller@example.test",
    password: "a sufficiently long password",
    role: "administrator",
  });
  assert.equal(unsupportedRole.status, 422);
  assert.equal(unsupportedRole.headers.get("content-type").split(";")[0], "application/problem+json");
  assert.equal((await unsupportedRole.json()).code, "VALIDATION_FAILED");

  const invalidEmail = await request({
    displayName: "Customer",
    email: "not-an-email",
    password: "a sufficiently long password",
  });
  assert.equal(invalidEmail.status, 422);
  assert.equal((await invalidEmail.json()).code, "VALIDATION_FAILED");

  const password = "another long password";
  const first = await request({
    displayName: "Casey",
    email: "casey@example.test",
    password,
  });
  assert.equal(first.status, 201);
  await first.text();
  const duplicate = await request({
    displayName: "Different",
    email: "CASEY@example.test",
    password,
  });
  assert.equal(duplicate.status, 409);
  const duplicateProblem = await duplicate.json();
  assert.equal(duplicateProblem.code, "ACCOUNT_UNAVAILABLE");
  assert.equal(JSON.stringify(duplicateProblem).includes("CASEY@example.test"), false);
  assert.ok(
    events.some(
      (event) =>
        event.event === "identity.registration_failed" &&
        event.request_id === duplicate.headers.get("x-request-id") &&
        event.outcome === "rejected" &&
        event.failure_category === "account_unavailable",
    ),
  );
  assert.equal(JSON.stringify(events).includes(password), false);
});

test("registration counts display-name Unicode code points through the 80-character limit", async () => {
  const state = createIdentityDatabase();
  const events = [];
  const baseUrl = await startIdentityApplication(state.database, events);
  const headers = { "content-type": "application/json" };
  const register = (displayName, email) =>
    fetch(`${baseUrl}/v1/identity/register`, {
      method: "POST",
      headers,
      body: JSON.stringify({
        displayName,
        email,
        password: "a sufficiently long password",
      }),
    });

  const fortyOneEmoji = "😀".repeat(41);
  const acceptedEmoji = await register(fortyOneEmoji, "forty-one@example.test");
  assert.equal(acceptedEmoji.status, 201);
  assert.equal((await acceptedEmoji.json()).user.displayName, fortyOneEmoji);

  const eightyEmoji = "😀".repeat(80);
  const acceptedLimit = await register(eightyEmoji, "eighty@example.test");
  assert.equal(acceptedLimit.status, 201);
  assert.equal((await acceptedLimit.json()).user.displayName, eightyEmoji);

  const eightyOneEmoji = "😀".repeat(81);
  const rejectedOverLimit = await register(eightyOneEmoji, "eighty-one@example.test");
  assert.equal(rejectedOverLimit.status, 422);
  const problem = await rejectedOverLimit.json();
  assert.equal(problem.code, "VALIDATION_FAILED");
  assert.ok(problem.errors.some((error) => error.code === "INVALID_DISPLAY_NAME"));
});

test("sign-in returns a short-lived signed token and hides account lookup failures", async () => {
  const state = createIdentityDatabase();
  const events = [];
  const baseUrl = await startIdentityApplication(state.database, events);
  const headers = { "content-type": "application/json" };
  const password = "correct horse battery staple";
  const registration = await fetch(`${baseUrl}/v1/identity/register`, {
    method: "POST",
    headers,
    body: JSON.stringify({
      displayName: "Casey Customer",
      email: "casey@example.test",
      password,
    }),
  });
  assert.equal(registration.status, 201);
  await registration.text();

  async function signIn(email, value) {
    return fetch(`${baseUrl}/v1/identity/sign-in`, {
      method: "POST",
      headers,
      body: JSON.stringify({ email, password: value }),
    });
  }

  const invalidPassword = await signIn("casey@example.test", "wrong password");
  const invalidPasswordBody = await invalidPassword.json();
  assert.equal(invalidPassword.status, 401);
  assert.equal(invalidPasswordBody.code, "INVALID_CREDENTIALS");
  const unknownAccount = await signIn("unknown@example.test", password);
  const unknownAccountBody = await unknownAccount.json();
  assert.equal(unknownAccount.status, 401);
  assert.deepEqual(unknownAccountBody, invalidPasswordBody);

  state.users.get("casey@example.test").status = "suspended";
  const suspendedAccount = await signIn("casey@example.test", password);
  assert.equal(suspendedAccount.status, 401);
  assert.deepEqual(await suspendedAccount.json(), invalidPasswordBody);
  state.users.get("casey@example.test").status = "active";

  const successful = await signIn("CASEY@example.test", password);
  assert.equal(successful.status, 200);
  const body = await successful.json();
  assert.equal(body.tokenType, "Bearer");
  assert.equal(body.expiresIn, 900);
  assert.deepEqual(body.user, {
    id: [...state.credentials.keys()][0],
    email: "casey@example.test",
    displayName: "Casey Customer",
    roles: ["customer"],
  });
  const [header, payload, signature] = body.accessToken.split(".");
  const signingInput = `${header}.${payload}`;
  const expectedSignature = createHmac("sha256", TOKEN_SECRET)
    .update(signingInput)
    .digest();
  assert.equal(
    timingSafeEqual(Buffer.from(signature, "base64url"), expectedSignature),
    true,
  );
  assert.deepEqual(JSON.parse(Buffer.from(header, "base64url").toString("utf8")), {
    alg: "HS256",
    typ: "JWT",
  });
  const claims = JSON.parse(Buffer.from(payload, "base64url").toString("utf8"));
  assert.equal(claims.sub, body.user.id);
  assert.equal(claims.iss, "neighbourhood-market-hub");
  assert.equal(claims.aud, "neighbourhood-market-hub-api");
  assert.equal(claims.exp - claims.iat, 900);
  assert.deepEqual(claims.roles, ["customer"]);

  const signInFailures = events.filter(
    (event) => event.event === "identity.sign_in_failed",
  );
  assert.equal(signInFailures.length, 3);
  assert.ok(
    signInFailures.every(
      (event) =>
        event.outcome === "rejected" &&
        event.failure_category === "invalid_credentials" &&
        typeof event.request_id === "string",
    ),
  );
  const serializedLogs = JSON.stringify(events);
  assert.equal(serializedLogs.includes(password), false);
  assert.equal(serializedLogs.includes("casey@example.test"), false);
  assert.equal(serializedLogs.includes(body.accessToken), false);
});

test("identity endpoints reject malformed and unsupported request content", async () => {
  const state = createIdentityDatabase();
  const events = [];
  const baseUrl = await startIdentityApplication(state.database, events);
  const url = `${baseUrl}/v1/identity/sign-in`;
  const malformed = await fetch(url, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: "{",
  });
  assert.equal(malformed.status, 400);
  assert.equal((await malformed.json()).code, "INVALID_REQUEST");

  const invalidEncoding = await fetch(url, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: Buffer.from([0x7b, 0x22, 0x78, 0x22, 0x3a, 0x22, 0xff, 0x22, 0x7d]),
  });
  assert.equal(invalidEncoding.status, 400);
  assert.equal((await invalidEncoding.json()).code, "INVALID_REQUEST");

  const unsupported = await fetch(url, {
    method: "POST",
    headers: { "content-type": "text/plain" },
    body: "{}",
  });
  assert.equal(unsupported.status, 415);
  assert.equal((await unsupported.json()).code, "UNSUPPORTED_MEDIA_TYPE");
  const oversized = await fetch(url, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: Buffer.alloc(64 * 1024 + 1, 0x20),
  });
  assert.equal(oversized.status, 413);
  assert.equal((await oversized.json()).code, "CONTENT_TOO_LARGE");
  assert.ok(
    events.some(
      (event) =>
        event.event === "identity.sign_in_failed" &&
        event.failure_category === "invalid_request",
    ),
  );
  assert.ok(
    events.some(
      (event) =>
        event.event === "identity.sign_in_failed" &&
        event.failure_category === "unsupported_media_type",
    ),
  );
});

test("registration and sign-in reject unsupported content encodings", async () => {
  const state = createIdentityDatabase();
  const events = [];
  const baseUrl = await startIdentityApplication(state.database, events);
  const requests = [
    {
      operation: "register",
      path: "/v1/identity/register",
      category: "identity.registration_failed",
      body: {
        displayName: "Casey",
        email: "casey@example.test",
        password: "a sufficiently long password",
      },
    },
    {
      operation: "signIn",
      path: "/v1/identity/sign-in",
      category: "identity.sign_in_failed",
      body: { email: "casey@example.test", password: "a sufficiently long password" },
    },
  ];

  for (const request of requests) {
    const response = await fetch(`${baseUrl}${request.path}`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "content-encoding": "gzip",
      },
      body: JSON.stringify(request.body),
    });
    assert.equal(response.status, 415);
    assert.deepEqual(await response.json(), {
      type: "about:blank",
      title: "Unsupported media type",
      status: 415,
      code: "UNSUPPORTED_MEDIA_TYPE",
    });
    assert.ok(
      events.some(
        (event) =>
          event.event === request.category &&
          event.request_id === response.headers.get("x-request-id") &&
          event.outcome === "rejected" &&
          event.failure_category === "unsupported_content_encoding",
      ),
      `${request.operation} rejection event missing`,
    );
  }
});

test("identity dependency failures return a safe response and sanitized event", async () => {
  const events = [];
  const database = {
    async query() {
      throw Object.assign(new Error("database URL and query details"), { code: "08006" });
    },
  };
  const baseUrl = await startIdentityApplication(database, events);
  const response = await fetch(`${baseUrl}/v1/identity/sign-in`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ email: "casey@example.test", password: "valid password" }),
  });
  assert.equal(response.status, 503);
  const problem = await response.json();
  assert.equal(problem.code, "TEMPORARILY_UNAVAILABLE");
  assert.equal(JSON.stringify(problem).includes("database URL"), false);
  assert.ok(
    events.some(
      (event) =>
        event.event === "identity.request_failed" &&
        event.request_id === response.headers.get("x-request-id") &&
        event.outcome === "failure" &&
        event.failure_category === "dependency_failure" &&
        event.error_code === "08006",
    ),
  );
  assert.equal(JSON.stringify(events).includes("database URL"), false);
});

test("default logger preserves registration and sign-in failures at every log level", async () => {
  const originalLog = console.log;
  const originalError = console.error;
  const password = "registration password must not appear";
  try {
    for (const logLevel of ["debug", "info", "warn", "error"]) {
      const records = [];
      console.log = (line) => records.push(JSON.parse(line));
      console.error = (line) => records.push(JSON.parse(line));
      const database = {
        async query() {
          return { rows: [] };
        },
      };
      const baseUrl = await startIdentityApplication(database, null, logLevel);
      const registration = await fetch(`${baseUrl}/v1/identity/register`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          displayName: "Customer",
          email: "customer@example.test",
          password,
          role: "seller",
        }),
      });
      assert.equal(registration.status, 422);
      await registration.arrayBuffer();
      const signIn = await fetch(`${baseUrl}/v1/identity/sign-in`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ email: "customer@example.test", password }),
      });
      assert.equal(signIn.status, 401);
      await signIn.arrayBuffer();

      for (const [event, response, category] of [
        ["identity.registration_failed", registration, "validation"],
        ["identity.sign_in_failed", signIn, "invalid_credentials"],
      ]) {
        assert.ok(
          records.some(
            (record) =>
              record.event === event &&
              record.request_id === response.headers.get("x-request-id") &&
              record.outcome === "rejected" &&
              record.failure_category === category,
          ),
          `${event} missing at LOG_LEVEL=${logLevel}`,
        );
      }
      const serializedRecords = JSON.stringify(records);
      assert.equal(serializedRecords.includes(password), false);
      assert.equal(serializedRecords.includes("scrypt$"), false);
      assert.equal(serializedRecords.includes("accessToken"), false);
    }
  } finally {
    console.log = originalLog;
    console.error = originalError;
  }
});
