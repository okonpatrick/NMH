import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { once } from "node:events";
import { afterEach, test } from "node:test";
import { loadConfig } from "../src/config.js";
import { createApplication, createModuleServices } from "../src/server.js";

const TOKEN_SECRET = "test-only-signing-secret-with-32-bytes";
const SELLER_A = "10000000-0000-4000-8000-000000000002";
const SELLER_B = "10000000-0000-4000-8000-000000000003";
const CUSTOMER = "10000000-0000-4000-8000-000000000001";
const ADMIN = "10000000-0000-4000-8000-000000000004";
const servers = new Set();

function createToken(userId) {
  const nowSeconds = Math.floor(Date.now() / 1000);
  const header = Buffer.from(JSON.stringify({ alg: "HS256", typ: "JWT" })).toString(
    "base64url",
  );
  const payload = Buffer.from(
    JSON.stringify({
      iss: "neighbourhood-market-hub",
      aud: "neighbourhood-market-hub-api",
      sub: userId,
      iat: nowSeconds,
      exp: nowSeconds + 900,
    }),
  ).toString("base64url");
  const signingInput = `${header}.${payload}`;
  const signature = createHmac("sha256", TOKEN_SECRET)
    .update(signingInput)
    .digest("base64url");
  return `${signingInput}.${signature}`;
}

function copyState(state) {
  return {
    shops: new Map([...state.shops].map(([id, shop]) => [id, { ...shop }])),
    memberships: new Set(state.memberships),
  };
}

function createShopDatabase() {
  const committed = { shops: new Map(), memberships: new Set() };
  let transaction = null;

  async function execute(statement, values, state) {
    const sql = statement.replace(/\s+/g, " ").trim();
    if (sql.startsWith("INSERT INTO shops")) {
      const [id, ownerUserId, slug, name] = values;
      if ([...state.shops.values()].some((shop) => shop.slug === slug)) {
        const error = new Error("duplicate slug");
        error.code = "23505";
        error.constraint = "shops_slug_uq";
        throw error;
      }
      const shop = {
        id,
        ownerUserId,
        slug,
        name,
        status: "active",
        createdAt: new Date("2026-12-15T12:00:00.000Z"),
      };
      state.shops.set(id, shop);
      return { rows: [{ id, name, slug, status: shop.status, createdAt: shop.createdAt }] };
    }
    if (sql.startsWith("INSERT INTO shop_memberships")) {
      const [shopId, userId] = values;
      const shop = state.shops.get(shopId);
      assert.equal(shop?.ownerUserId, userId);
      state.memberships.add(`${shopId}:${userId}`);
      return { rows: [] };
    }
    if (sql.includes("FROM shops") && sql.includes("WHERE owner_user_id = $1")) {
      const [ownerUserId] = values;
      return {
        rows: [...state.shops.values()]
          .filter((shop) => shop.ownerUserId === ownerUserId)
          .map(({ id, name, slug, status, createdAt }) => ({
            id,
            name,
            slug,
            status,
            createdAt,
          })),
      };
    }
    if (sql.startsWith("SELECT") && sql.includes("WHERE id = $1 AND owner_user_id = $2")) {
      const [shopId, ownerUserId] = values;
      const shop = state.shops.get(shopId);
      return {
        rows:
          shop?.ownerUserId === ownerUserId
            ? [{ id: shop.id, name: shop.name, slug: shop.slug, status: shop.status, createdAt: shop.createdAt }]
            : [],
      };
    }
    if (sql.startsWith("UPDATE shops")) {
      assert.match(sql, /WHERE id = \$1 AND owner_user_id = \$2 AND status = 'active'/);
      const [shopId, ownerUserId, name, slug] = values;
      const shop = state.shops.get(shopId);
      if (!shop || shop.ownerUserId !== ownerUserId || shop.status !== "active") {
        return { rows: [] };
      }
      if (slug && [...state.shops.values()].some((other) => other.id !== shopId && other.slug === slug)) {
        const error = new Error("duplicate slug");
        error.code = "23505";
        error.constraint = "shops_slug_uq";
        throw error;
      }
      shop.name = name ?? shop.name;
      shop.slug = slug ?? shop.slug;
      return {
        rows: [
          {
            id: shop.id,
            name: shop.name,
            slug: shop.slug,
            status: shop.status,
            createdAt: shop.createdAt,
          },
        ],
      };
    }
    throw new Error(`Unexpected SQL in shop test: ${sql}`);
  }

  return {
    async query(statement, values) {
      return execute(statement, values, committed);
    },
    async connect() {
      return {
        async query(statement, values) {
          const sql = statement.trim().toUpperCase();
          if (sql === "BEGIN") {
            transaction = copyState(committed);
            return { rows: [] };
          }
          if (sql === "COMMIT") {
            committed.shops = transaction.shops;
            committed.memberships = transaction.memberships;
            transaction = null;
            return { rows: [] };
          }
          if (sql === "ROLLBACK") {
            transaction = null;
            return { rows: [] };
          }
          return execute(statement, values, transaction ?? committed);
        },
        release() {},
      };
    },
    snapshot() {
      return copyState(committed);
    },
  };
}

async function startServer(database, events) {
  const defaults = createModuleServices({
    database,
    authTokenSecret: TOKEN_SECRET,
  });
  const actors = new Map([
    [SELLER_A, { userId: SELLER_A, roles: ["seller"] }],
    [SELLER_B, { userId: SELLER_B, roles: ["seller"] }],
    [CUSTOMER, { userId: CUSTOMER, roles: ["customer"] }],
    [ADMIN, { userId: ADMIN, roles: ["administrator"] }],
  ]);
  const server = createApplication({
    config: loadConfig({ APP_ENV: "test", AUTH_TOKEN_SECRET: TOKEN_SECRET }),
    modules: {
      ...defaults,
      identity: {
        ...defaults.identity,
        async getAuthenticatedActor({ userId }) {
          return actors.get(userId) ?? null;
        },
      },
    },
    logger: {
      info() {},
      warn(event) {
        events.push(event);
      },
      error() {},
    },
  });
  servers.add(server);
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  return `http://127.0.0.1:${server.address().port}`;
}

function authHeaders(userId, body) {
  return {
    authorization: `Bearer ${createToken(userId)}`,
    ...(body === undefined ? {} : { "content-type": "application/json" }),
  };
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

test("shop creation, reads, and updates are scoped to the verified seller", async () => {
  const database = createShopDatabase();
  const events = [];
  const baseUrl = await startServer(database, events);

  const create = await fetch(`${baseUrl}/v1/seller/shops`, {
    method: "POST",
    headers: authHeaders(SELLER_A, true),
    body: JSON.stringify({ name: "Riley's Orchard", slug: "rileys-orchard" }),
  });
  assert.equal(create.status, 201);
  const createdShop = await create.json();
  assert.deepEqual(createdShop, {
    id: createdShop.id,
    name: "Riley's Orchard",
    slug: "rileys-orchard",
    status: "active",
    createdAt: "2026-12-15T12:00:00.000Z",
  });
  const shopId = createdShop.id;
  assert.ok(database.snapshot().memberships.has(`${shopId}:${SELLER_A}`));

  for (const userId of [CUSTOMER, ADMIN]) {
    const deniedRead = await fetch(`${baseUrl}/v1/seller/shops/${shopId}`, {
      headers: authHeaders(userId),
    });
    assert.equal(deniedRead.status, 403);
    assert.equal((await deniedRead.json()).code, "FORBIDDEN");
  }

  const ownShop = await fetch(`${baseUrl}/v1/seller/shops/${shopId}`, {
    headers: authHeaders(SELLER_A),
  });
  assert.equal(ownShop.status, 200);
  assert.deepEqual(await ownShop.json(), createdShop);
  const ownList = await fetch(`${baseUrl}/v1/seller/shops`, {
    headers: authHeaders(SELLER_A),
  });
  assert.deepEqual((await ownList.json()).data, [createdShop]);

  const update = await fetch(`${baseUrl}/v1/seller/shops/${shopId}`, {
    method: "PATCH",
    headers: authHeaders(SELLER_A, true),
    body: JSON.stringify({ name: "Riley's Local Orchard" }),
  });
  assert.equal(update.status, 200);
  const updatedShop = await update.json();
  assert.equal(updatedShop.name, "Riley's Local Orchard");

  const foreignRead = await fetch(`${baseUrl}/v1/seller/shops/${shopId}`, {
    headers: authHeaders(SELLER_B),
  });
  const missingRead = await fetch(
    `${baseUrl}/v1/seller/shops/20000000-0000-4000-8000-000000000099`,
    { headers: authHeaders(SELLER_B) },
  );
  assert.equal(foreignRead.status, 404);
  assert.deepEqual(await foreignRead.json(), await missingRead.json());

  const foreignUpdate = await fetch(`${baseUrl}/v1/seller/shops/${shopId}`, {
    method: "PATCH",
    headers: authHeaders(SELLER_B, true),
    body: JSON.stringify({ name: "Hijacked Shop" }),
  });
  assert.equal(foreignUpdate.status, 404);
  assert.equal((await foreignUpdate.json()).code, "NOT_FOUND");
  const unchangedShop = await fetch(`${baseUrl}/v1/seller/shops/${shopId}`, {
    headers: authHeaders(SELLER_A),
  });
  assert.equal((await unchangedShop.json()).name, "Riley's Local Orchard");

  const foreignList = await fetch(`${baseUrl}/v1/seller/shops`, {
    headers: authHeaders(SELLER_B),
  });
  assert.deepEqual((await foreignList.json()).data, []);

  const ownershipEvents = events.filter(
    (event) => event.event === "shops.ownership_denied",
  );
  assert.equal(ownershipEvents.length, 3);
  for (const event of ownershipEvents) {
    assert.deepEqual(event, {
      event: "shops.ownership_denied",
      request_id: event.request_id,
      outcome: "denied",
      failure_category: "inaccessible_or_missing",
      resource_type: "shop",
    });
    assert.equal(JSON.stringify(event).includes(SELLER_A), false);
    assert.equal(JSON.stringify(event).includes("Riley's"), false);
  }
});

test("shop routes reject non-sellers and client-supplied ownership fields", async () => {
  const database = createShopDatabase();
  const events = [];
  const baseUrl = await startServer(database, events);

  for (const userId of [CUSTOMER, ADMIN]) {
    const response = await fetch(`${baseUrl}/v1/seller/shops`, {
      method: "POST",
      headers: authHeaders(userId, true),
      body: JSON.stringify({ name: "Invalid Shop", slug: "invalid-shop" }),
    });
    assert.equal(response.status, 403);
    assert.equal((await response.json()).code, "FORBIDDEN");
  }

  const forgedOwner = await fetch(`${baseUrl}/v1/seller/shops`, {
    method: "POST",
    headers: authHeaders(SELLER_A, true),
    body: JSON.stringify({
      name: "Forged Shop",
      slug: "forged-shop",
      ownerUserId: SELLER_B,
    }),
  });
  assert.equal(forgedOwner.status, 422);
  assert.equal((await forgedOwner.json()).code, "VALIDATION_FAILED");
  assert.equal(database.snapshot().shops.size, 0);

  const duplicateSlug = await fetch(`${baseUrl}/v1/seller/shops`, {
    method: "POST",
    headers: authHeaders(SELLER_A, true),
    body: JSON.stringify({ name: "First Shop", slug: "shared-slug" }),
  });
  assert.equal(duplicateSlug.status, 201);
  const duplicate = await fetch(`${baseUrl}/v1/seller/shops`, {
    method: "POST",
    headers: authHeaders(SELLER_B, true),
    body: JSON.stringify({ name: "Second Shop", slug: "shared-slug" }),
  });
  assert.equal(duplicate.status, 409);
  assert.equal((await duplicate.json()).code, "SHOP_SLUG_UNAVAILABLE");
  assert.equal(database.snapshot().shops.size, 1);
});
