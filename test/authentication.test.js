import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { once } from "node:events";
import { afterEach, test } from "node:test";
import { loadConfig } from "../src/config.js";
import { createApplication, createModuleServices } from "../src/server.js";

const TOKEN_SECRET = "test-only-signing-secret-with-32-bytes";
const CUSTOMER_ID = "10000000-0000-4000-8000-000000000001";
const SELLER_ID = "10000000-0000-4000-8000-000000000002";
const ADMIN_ID = "10000000-0000-4000-8000-000000000003";
const servers = new Set();

function createToken(
  subject = CUSTOMER_ID,
  claims = {},
  signingSecret = TOKEN_SECRET,
) {
  const nowSeconds = Math.floor(Date.now() / 1000);
  const header = Buffer.from(JSON.stringify({ alg: "HS256", typ: "JWT" })).toString(
    "base64url",
  );
  const payload = Buffer.from(
    JSON.stringify({
      iss: "neighbourhood-market-hub",
      aud: "neighbourhood-market-hub-api",
      sub: subject,
      iat: nowSeconds,
      exp: nowSeconds + 900,
      jti: "10000000-0000-4000-8000-000000000099",
      ...claims,
    }),
  ).toString("base64url");
  const signingInput = `${header}.${payload}`;
  const signature = createHmac("sha256", signingSecret)
    .update(signingInput)
    .digest("base64url");
  return `${signingInput}.${signature}`;
}

function createModules() {
  const actors = new Map([
    [CUSTOMER_ID, { userId: CUSTOMER_ID, roles: ["customer"] }],
    [SELLER_ID, { userId: SELLER_ID, roles: ["seller"] }],
    [ADMIN_ID, { userId: ADMIN_ID, roles: ["administrator"] }],
  ]);
  const calls = [];
  const modules = createModuleServices({ authTokenSecret: TOKEN_SECRET });
  return {
    calls,
    modules: {
      ...modules,
      identity: {
        ...modules.identity,
        async getAuthenticatedActor({ userId }) {
          calls.push({ operation: "resolveActor", userId });
          return actors.get(userId) ?? null;
        },
        getCurrentUser({ actor }) {
          calls.push({ operation: "getCurrentUser", actor });
          return { id: actor.userId, roles: actor.roles };
        },
      },
      shops: {
        ...modules.shops,
        listMyShops({ actor }) {
          calls.push({ operation: "listMyShops", actor });
          return { actorId: actor.userId };
        },
        reviewApplication({ actor }) {
          calls.push({ operation: "reviewApplication", actor });
          return { actorId: actor.userId };
        },
      },
      orders: {
        ...modules.orders,
        submitOrder({ actor }) {
          calls.push({ operation: "submitOrder", actor });
          return { actorId: actor.userId };
        },
      },
    },
  };
}

async function startAuthServer(modules, tokenSecret = TOKEN_SECRET) {
  const config = loadConfig({ APP_ENV: "test", AUTH_TOKEN_SECRET: tokenSecret });
  const server = createApplication({
    config,
    modules,
    logger: { info() {}, warn() {}, error() {} },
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

test("protected routes uniformly reject absent, malformed, expired, and invalid tokens", async () => {
  const { calls, modules } = createModules();
  const baseUrl = await startAuthServer(modules);
  const nowSeconds = Math.floor(Date.now() / 1000);
  const invalidCases = [
    undefined,
    "Basic dXNlcjpwYXNz",
    "Bearer malformed",
    `Bearer ${createToken(CUSTOMER_ID, { iss: "unexpected-issuer" })}`,
    `Bearer ${createToken(CUSTOMER_ID, { aud: "unexpected-audience" })}`,
    `Bearer ${createToken(CUSTOMER_ID, {
      iat: nowSeconds - 901,
      exp: nowSeconds - 1,
    })}`,
    `Bearer ${createToken(CUSTOMER_ID, {
      iat: nowSeconds + 60,
      exp: nowSeconds + 960,
    })}`,
    `Bearer ${createToken(CUSTOMER_ID, {
      iat: nowSeconds - 900,
      exp: nowSeconds + 1,
    })}`,
    `Bearer ${createToken(CUSTOMER_ID, {}, "different-test-secret-with-32-bytes")}`,
  ];

  for (const authorization of invalidCases) {
    const response = await fetch(`${baseUrl}/v1/me`, {
      headers: authorization ? { authorization } : {},
    });
    assert.equal(response.status, 401);
    assert.equal(response.headers.get("www-authenticate"), "Bearer");
    assert.deepEqual(await response.json(), {
      type: "about:blank",
      title: "Authentication required",
      status: 401,
      code: "UNAUTHENTICATED",
    });
  }
  assert.equal(calls.some((call) => call.operation === "getCurrentUser"), false);
  assert.equal(calls.some((call) => call.operation === "resolveActor"), false);

  const unresolvedUser = await fetch(`${baseUrl}/v1/me`, {
    headers: {
      authorization: `Bearer ${createToken("10000000-0000-4000-8000-000000000099")}`,
    },
  });
  assert.equal(unresolvedUser.status, 401);
  assert.equal((await unresolvedUser.json()).code, "UNAUTHENTICATED");
  assert.equal(calls.some((call) => call.operation === "getCurrentUser"), false);
});

test("current actor and role guards use Identity roles, not client or token role claims", async () => {
  const { calls, modules } = createModules();
  const baseUrl = await startAuthServer(modules);
  const customerTokenWithStaleAdminClaim = createToken(CUSTOMER_ID, {
    roles: ["administrator"],
  });
  const currentUser = await fetch(`${baseUrl}/v1/me?userId=${ADMIN_ID}`, {
    headers: {
      authorization: `Bearer ${customerTokenWithStaleAdminClaim}`,
      "x-user-id": ADMIN_ID,
      "x-user-role": "administrator",
    },
  });
  assert.equal(currentUser.status, 200);
  assert.deepEqual(await currentUser.json(), {
    id: CUSTOMER_ID,
    roles: ["customer"],
  });
  assert.equal(calls.at(-1).actor.userId, CUSTOMER_ID);

  const customerOnSellerRoute = await fetch(`${baseUrl}/v1/seller/shops`, {
    headers: { authorization: `Bearer ${createToken(CUSTOMER_ID)}` },
  });
  assert.equal(customerOnSellerRoute.status, 403);
  assert.deepEqual(await customerOnSellerRoute.json(), {
    type: "about:blank",
    title: "Forbidden",
    status: 403,
    code: "FORBIDDEN",
  });
  assert.equal(calls.some((call) => call.operation === "listMyShops"), false);

  const sellerOnCustomerRoute = await fetch(`${baseUrl}/v1/orders`, {
    method: "POST",
    headers: { authorization: `Bearer ${createToken(SELLER_ID)}` },
    body: JSON.stringify({ userId: ADMIN_ID, role: "administrator" }),
  });
  assert.equal(sellerOnCustomerRoute.status, 403);
  assert.equal((await sellerOnCustomerRoute.json()).code, "FORBIDDEN");
  assert.equal(calls.some((call) => call.operation === "submitOrder"), false);

  const customerOrder = await fetch(`${baseUrl}/v1/orders`, {
    method: "POST",
    headers: {
      authorization: `Bearer ${createToken(CUSTOMER_ID, { roles: ["seller"] })}`,
      "x-user-id": ADMIN_ID,
    },
    body: JSON.stringify({ userId: ADMIN_ID, role: "administrator" }),
  });
  assert.equal(customerOrder.status, 200);
  assert.deepEqual(await customerOrder.json(), { actorId: CUSTOMER_ID });
  const orderCall = calls.find((call) => call.operation === "submitOrder");
  assert.equal(orderCall.actor.userId, CUSTOMER_ID);
  assert.deepEqual(orderCall.actor.roles, ["customer"]);
  assert.equal(Object.isFrozen(orderCall.actor), true);
  assert.equal(Object.isFrozen(orderCall.actor.roles), true);

  const sellerShops = await fetch(`${baseUrl}/v1/seller/shops`, {
    headers: { authorization: `Bearer ${createToken(SELLER_ID)}` },
  });
  assert.equal(sellerShops.status, 200);
  assert.deepEqual(await sellerShops.json(), { actorId: SELLER_ID });

  const adminReview = await fetch(
    `${baseUrl}/v1/admin/shop-applications/10000000-0000-4000-8000-000000000099`,
    { headers: { authorization: `Bearer ${createToken(ADMIN_ID)}` } },
  );
  assert.equal(adminReview.status, 200);
  assert.deepEqual(await adminReview.json(), { actorId: ADMIN_ID });

  const oversizedUnauthenticated = await fetch(`${baseUrl}/v1/orders`, {
    method: "POST",
    body: "x".repeat(64 * 1024 + 1),
  });
  assert.equal(oversizedUnauthenticated.status, 401);
  assert.equal((await oversizedUnauthenticated.json()).code, "UNAUTHENTICATED");
});

test("authenticated actors without an active Identity record are unauthenticated", async () => {
  const { calls, modules } = createModules();
  modules.identity.getAuthenticatedActor = async ({ userId }) => {
    calls.push({ operation: "resolveActor", userId });
    return null;
  };
  const baseUrl = await startAuthServer(modules);
  const response = await fetch(`${baseUrl}/v1/seller/shops`, {
    headers: { authorization: `Bearer ${createToken(SELLER_ID)}` },
  });
  assert.equal(response.status, 401);
  assert.equal((await response.json()).code, "UNAUTHENTICATED");
  assert.equal(calls.some((call) => call.operation === "listMyShops"), false);
});

test("protected routes accept valid multibyte signing secrets", async () => {
  const tokenSecret = "é".repeat(16);
  assert.equal(tokenSecret.length, 16);
  assert.equal(Buffer.byteLength(tokenSecret, "utf8"), 32);

  const { calls, modules } = createModules();
  const baseUrl = await startAuthServer(modules, tokenSecret);
  const response = await fetch(`${baseUrl}/v1/me`, {
    headers: { authorization: `Bearer ${createToken(CUSTOMER_ID, {}, tokenSecret)}` },
  });

  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), {
    id: CUSTOMER_ID,
    roles: ["customer"],
  });
  assert.equal(calls.at(-1).operation, "getCurrentUser");
  assert.equal(calls.at(-1).actor.userId, CUSTOMER_ID);
  assert.deepEqual(calls.at(-1).actor.roles, ["customer"]);
});
