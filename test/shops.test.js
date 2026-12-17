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
    applications: new Map(
      [...state.applications].map(([id, application]) => [id, { ...application }]),
    ),
    sellerRoles: new Set(state.sellerRoles),
    audit: state.audit.map((entry) => ({ ...entry })),
  };
}

function createShopDatabase({
  failMembershipOnce = false,
  applicationInsertFailure,
  shopInsertFailure,
} = {}) {
  const committed = {
    shops: new Map(),
    memberships: new Set(),
    applications: new Map(),
    sellerRoles: new Set(),
    audit: [],
  };
  let transaction = null;
  let shouldFailMembership = failMembershipOnce;

  async function execute(statement, values, state) {
    const sql = statement.replace(/\s+/g, " ").trim();
    if (sql.startsWith("INSERT INTO shop_applications")) {
      if (applicationInsertFailure) {
        const error = new Error(applicationInsertFailure.message);
        error.code = applicationInsertFailure.code;
        error.constraint = applicationInsertFailure.constraint;
        throw error;
      }
      const [id, applicantUserId, name, slug, description] = values;
      const application = {
        id,
        applicantUserId,
        name,
        slug,
        description,
        status: "pending",
        submittedAt: new Date("2026-12-15T12:00:00.000Z"),
        decision: null,
        decisionReason: null,
        decidedByUserId: null,
        decidedAt: null,
        shopId: null,
        applicantStatus: "active",
      };
      state.applications.set(id, application);
      return {
        rows: [
          {
            id,
            name,
            slug,
            status: application.status,
            submittedAt: application.submittedAt,
          },
        ],
      };
    }
    if (
      sql.startsWith("SELECT") &&
      sql.includes("FROM shop_applications AS application")
    ) {
      const application = state.applications.get(values[0]);
      return { rows: application ? [{ ...application }] : [] };
    }
    if (sql.startsWith("INSERT INTO user_roles")) {
      state.sellerRoles.add(values[0]);
      return { rows: [] };
    }
    if (sql.startsWith("UPDATE shop_applications")) {
      const [id, status, decision, reason, decidedByUserId, shopId] = values;
      const application = state.applications.get(id);
      if (!application || application.status !== "pending") {
        return { rows: [] };
      }
      Object.assign(application, {
        status,
        decision,
        decisionReason: reason,
        decidedByUserId,
        decidedAt: new Date("2026-12-15T12:05:00.000Z"),
        shopId,
      });
      return { rows: [{ ...application }] };
    }
    if (sql.startsWith("INSERT INTO shop_application_audit")) {
      const [id, applicationId, actorUserId, decision, reason] = values;
      const isReview = sql.includes("'review'");
      const audit = {
        id,
        applicationId,
        actorUserId,
        action: isReview ? "review" : decision,
        reason: isReview ? null : reason,
        outcome: "succeeded",
        createdAt: new Date("2026-12-15T12:04:00.000Z"),
      };
      state.audit.push(audit);
      return {
        rows: isReview ? [{ reviewedAt: audit.createdAt }] : [],
      };
    }
    if (sql.startsWith("INSERT INTO shops")) {
      const [id, ownerUserId, slug, name] = values;
      if (shopInsertFailure) {
        const error = new Error(shopInsertFailure.message);
        error.code = shopInsertFailure.code;
        error.constraint = shopInsertFailure.constraint;
        throw error;
      }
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
      if (shouldFailMembership) {
        shouldFailMembership = false;
        const error = new Error("private persistence details must not escape");
        error.code = "23505";
        error.constraint = "private_membership_constraint";
        throw error;
      }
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
            committed.applications = transaction.applications;
            committed.sellerRoles = transaction.sellerRoles;
            committed.audit = transaction.audit;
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
      error(event) {
        events.push(event);
      },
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
  assert.equal(database.snapshot().shops.get(shopId).ownerUserId, SELLER_A);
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

  for (const body of [
    { name: "x".repeat(121) },
    { slug: "Invalid-Slug" },
    { ownerUserId: SELLER_B },
    {},
  ]) {
    const invalidUpdate = await fetch(`${baseUrl}/v1/seller/shops/${shopId}`, {
      method: "PATCH",
      headers: authHeaders(SELLER_A, true),
      body: JSON.stringify(body),
    });
    assert.equal(invalidUpdate.status, 422);
    assert.equal((await invalidUpdate.json()).code, "VALIDATION_FAILED");
  }
  const unchangedAfterInvalidUpdate = await fetch(
    `${baseUrl}/v1/seller/shops/${shopId}`,
    { headers: authHeaders(SELLER_A) },
  );
  assert.equal(
    (await unchangedAfterInvalidUpdate.json()).name,
    "Riley's Local Orchard",
  );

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

  for (const body of [
    { slug: "missing-name" },
    { name: "x".repeat(121), slug: "long-name" },
    { name: "Valid name", slug: "a".repeat(81) },
    { name: "Valid name", slug: "Invalid-Slug" },
  ]) {
    const invalid = await fetch(`${baseUrl}/v1/seller/shops`, {
      method: "POST",
      headers: authHeaders(SELLER_A, true),
      body: JSON.stringify(body),
    });
    assert.equal(invalid.status, 422);
    assert.equal((await invalid.json()).code, "VALIDATION_FAILED");
  }
  assert.equal(database.snapshot().shops.size, 0);

  const maximumLengthShop = await fetch(`${baseUrl}/v1/seller/shops`, {
    method: "POST",
    headers: authHeaders(SELLER_A, true),
    body: JSON.stringify({
      name: "😀".repeat(120),
      slug: "a".repeat(80),
    }),
  });
  assert.equal(maximumLengthShop.status, 201);
  const maximumLengthShopBody = await maximumLengthShop.json();
  assert.equal([...maximumLengthShopBody.name].length, 120);
  assert.equal(maximumLengthShopBody.slug.length, 80);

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
  assert.equal(database.snapshot().shops.size, 2);

  const secondShop = await fetch(`${baseUrl}/v1/seller/shops`, {
    method: "POST",
    headers: authHeaders(SELLER_B, true),
    body: JSON.stringify({ name: "Second Shop", slug: "second-shop" }),
  });
  assert.equal(secondShop.status, 201);
  const secondShopId = (await secondShop.json()).id;
  const duplicateUpdate = await fetch(
    `${baseUrl}/v1/seller/shops/${secondShopId}`,
    {
      method: "PATCH",
      headers: authHeaders(SELLER_B, true),
      body: JSON.stringify({ slug: "shared-slug" }),
    },
  );
  assert.equal(duplicateUpdate.status, 409);
  assert.equal((await duplicateUpdate.json()).code, "SHOP_SLUG_UNAVAILABLE");

  const minimumLengthUpdate = await fetch(
    `${baseUrl}/v1/seller/shops/${secondShopId}`,
    {
      method: "PATCH",
      headers: authHeaders(SELLER_B, true),
      body: JSON.stringify({ name: "A", slug: "a1" }),
    },
  );
  assert.equal(minimumLengthUpdate.status, 200);
  const minimumLengthShop = await minimumLengthUpdate.json();
  assert.equal(minimumLengthShop.name, "A");
  assert.equal(minimumLengthShop.slug, "a1");

  const conflictEvents = events.filter((event) => event.event === "shops.conflict");
  assert.equal(conflictEvents.length, 2);
  for (const event of conflictEvents) {
    assert.deepEqual(event, {
      event: "shops.conflict",
      request_id: event.request_id,
      outcome: "conflict",
      failure_category: "slug_conflict",
      resource_type: "shop",
      error_code: "SHOP_SLUG_UNAVAILABLE",
    });
    assert.equal(JSON.stringify(event).includes("shared-slug"), false);
    assert.equal(JSON.stringify(event).includes(SELLER_A), false);
  }
});

test("unexpected shop persistence failures return a problem response and roll back", async () => {
  const database = createShopDatabase({ failMembershipOnce: true });
  const events = [];
  const baseUrl = await startServer(database, events);
  const response = await fetch(`${baseUrl}/v1/seller/shops`, {
    method: "POST",
    headers: authHeaders(SELLER_A, true),
    body: JSON.stringify({ name: "Failed Shop", slug: "failed-shop" }),
  });

  assert.equal(response.status, 500);
  assert.equal(
    response.headers.get("content-type"),
    "application/problem+json; charset=utf-8",
  );
  assert.deepEqual(await response.json(), {
    type: "about:blank",
    title: "Internal error",
    status: 500,
    code: "INTERNAL_ERROR",
  });
  assert.equal(database.snapshot().shops.size, 0);
  assert.equal(database.snapshot().memberships.size, 0);
  assert.deepEqual(
    events.find((event) => event.event === "persistence.operation_failed"),
    {
      event: "persistence.operation_failed",
      request_id: response.headers.get("x-request-id"),
      operation: "createShop",
      outcome: "failure",
      failure_category: "database_failure",
      resource_type: "shop",
      error_code: "23505",
    },
  );
  assert.equal(JSON.stringify(events).includes("private persistence details"), false);
  assert.equal(JSON.stringify(events).includes("private_membership_constraint"), false);
});

test("known shop check violations return validation errors and roll back provisioning", async () => {
  const database = createShopDatabase({
    shopInsertFailure: {
      code: "23514",
      constraint: "shops_slug_valid",
      message: "private schema details",
    },
  });
  const events = [];
  const baseUrl = await startServer(database, events);
  const applicationResponse = await fetch(`${baseUrl}/v1/seller/shop-applications`, {
    method: "POST",
    headers: authHeaders(CUSTOMER, true),
    body: JSON.stringify({
      name: "Applicant Shop",
      slug: "applicant-shop",
      description: "Application details",
    }),
  });
  assert.equal(applicationResponse.status, 201);
  const application = await applicationResponse.json();
  const response = await fetch(
    `${baseUrl}/v1/admin/shop-applications/${application.id}/decision`,
    {
      method: "POST",
      headers: authHeaders(ADMIN, true),
      body: JSON.stringify({ decision: "approve", reason: "Verified" }),
    },
  );

  assert.equal(response.status, 422);
  const problem = await response.json();
  assert.equal(problem.code, "VALIDATION_FAILED");
  assert.deepEqual(problem.errors, [{
    code: "INVALID_SLUG",
    message: "Shop slug must use 2 to 80 lowercase letters, numbers, or hyphens.",
    pointer: "/slug",
  }]);
  const snapshot = database.snapshot();
  assert.equal(snapshot.shops.size, 0);
  assert.equal(snapshot.memberships.size, 0);
  assert.equal(snapshot.sellerRoles.has(CUSTOMER), false);
  assert.equal(snapshot.applications.get(application.id).status, "pending");
  assert.equal(snapshot.audit.length, 0);
  assert.equal(response.headers.get("content-type"), "application/problem+json; charset=utf-8");
  assert.equal(JSON.stringify(problem).includes("private schema details"), false);
  assert.equal(JSON.stringify(events).includes("private schema details"), false);
  assert.deepEqual(
    events.find((event) => event.event === "persistence.failure_translated"),
    {
      event: "persistence.failure_translated",
      request_id: response.headers.get("x-request-id"),
      operation: "decideApplication",
      outcome: "rejected",
      failure_category: "constrained_value",
      resource_type: "shop",
      error_code: "VALIDATION_FAILED",
      database_error_code: "23514",
    },
  );
});

test("pending application uniqueness maps to a stable safe conflict", async () => {
  const database = createShopDatabase({
    applicationInsertFailure: {
      code: "23505",
      constraint: "shop_applications_one_pending_per_applicant_uq",
      message: "private application constraint details",
    },
  });
  const events = [];
  const baseUrl = await startServer(database, events);
  const response = await fetch(`${baseUrl}/v1/seller/shop-applications`, {
    method: "POST",
    headers: authHeaders(CUSTOMER, true),
    body: JSON.stringify({
      name: "Applicant Shop",
      slug: "applicant-shop",
      description: "Application details",
    }),
  });

  assert.equal(response.status, 409);
  assert.equal((await response.json()).code, "APPLICATION_ALREADY_PENDING");
  assert.equal(database.snapshot().applications.size, 0);
  assert.equal(JSON.stringify(events).includes("private application constraint details"), false);
  assert.deepEqual(
    events.find((event) => event.event === "persistence.failure_translated"),
    {
      event: "persistence.failure_translated",
      request_id: response.headers.get("x-request-id"),
      operation: "applyForShop",
      outcome: "conflict",
      failure_category: "application_conflict",
      resource_type: "shop_application",
      error_code: "APPLICATION_ALREADY_PENDING",
      database_error_code: "23505",
    },
  );
});

test("administrators review and decide applications with audited atomic outcomes", async () => {
  const database = createShopDatabase();
  const events = [];
  const baseUrl = await startServer(database, events);
  const applicationsUrl = `${baseUrl}/v1/seller/shop-applications`;

  const submit = async (userId, name, slug) =>
    fetch(applicationsUrl, {
      method: "POST",
      headers: authHeaders(userId, true),
      body: JSON.stringify({ name, slug, description: `${name} marketplace` }),
    });
  const firstSubmission = await submit(CUSTOMER, "Applicant One", "applicant-one");
  assert.equal(firstSubmission.status, 201);
  const firstApplication = await firstSubmission.json();

  for (const userId of [CUSTOMER, SELLER_A]) {
    const review = await fetch(
      `${baseUrl}/v1/admin/shop-applications/${firstApplication.id}`,
      { headers: authHeaders(userId) },
    );
    assert.equal(review.status, 403);
    assert.equal((await review.json()).code, "FORBIDDEN");
    const decision = await fetch(
      `${baseUrl}/v1/admin/shop-applications/${firstApplication.id}/decision`,
      {
        method: "POST",
        headers: authHeaders(userId, true),
        body: JSON.stringify({ decision: "approve", reason: "Not authorized" }),
      },
    );
    assert.equal(decision.status, 403);
    assert.equal((await decision.json()).code, "FORBIDDEN");
  }
  assert.equal(database.snapshot().audit.length, 0);

  const review = await fetch(
    `${baseUrl}/v1/admin/shop-applications/${firstApplication.id}`,
    { headers: authHeaders(ADMIN) },
  );
  assert.equal(review.status, 200);
  const reviewedApplication = await review.json();
  assert.equal(reviewedApplication.status, "pending");
  assert.equal(reviewedApplication.reviewedByUserId, ADMIN);
  assert.equal(reviewedApplication.reviewedAt, "2026-12-15T12:04:00.000Z");
  assert.deepEqual(database.snapshot().audit, [
    {
      id: database.snapshot().audit[0].id,
      applicationId: firstApplication.id,
      actorUserId: ADMIN,
      action: "review",
      reason: null,
      outcome: "succeeded",
      createdAt: new Date("2026-12-15T12:04:00.000Z"),
    },
  ]);

  const approveUrl = `${baseUrl}/v1/admin/shop-applications/${firstApplication.id}/decision`;
  const approved = await fetch(approveUrl, {
    method: "POST",
    headers: authHeaders(ADMIN, true),
    body: JSON.stringify({ decision: "approve", reason: "Application verified." }),
  });
  assert.equal(approved.status, 200);
  const approvedApplication = await approved.json();
  assert.equal(approvedApplication.status, "approved");
  assert.equal(approvedApplication.decision.value, "approve");
  assert.equal(approvedApplication.decision.reason, "Application verified.");
  assert.equal(approvedApplication.decision.decidedAt, "2026-12-15T12:05:00.000Z");
  assert.ok(approvedApplication.shopId);
  const approvedState = database.snapshot();
  assert.equal(approvedState.shops.get(approvedApplication.shopId).ownerUserId, CUSTOMER);
  assert.ok(approvedState.sellerRoles.has(CUSTOMER));
  assert.ok(approvedState.memberships.has(`${approvedApplication.shopId}:${CUSTOMER}`));
  assert.deepEqual(
    approvedState.audit.map(({ applicationId, actorUserId, action, reason, outcome }) => ({
      applicationId,
      actorUserId,
      action,
      reason,
      outcome,
    })),
    [
      {
        applicationId: firstApplication.id,
        actorUserId: ADMIN,
        action: "review",
        reason: null,
        outcome: "succeeded",
      },
      {
        applicationId: firstApplication.id,
        actorUserId: ADMIN,
        action: "approve",
        reason: "Application verified.",
        outcome: "succeeded",
      },
    ],
  );

  const replay = await fetch(approveUrl, {
    method: "POST",
    headers: authHeaders(ADMIN, true),
    body: JSON.stringify({ decision: "approve", reason: "A different retry reason." }),
  });
  assert.equal(replay.status, 200);
  assert.deepEqual(await replay.json(), approvedApplication);
  assert.equal(database.snapshot().shops.size, 1);
  assert.equal(database.snapshot().audit.length, 2);

  const conflictingDecision = await fetch(approveUrl, {
    method: "POST",
    headers: authHeaders(ADMIN, true),
    body: JSON.stringify({ decision: "reject", reason: "Conflicting outcome." }),
  });
  assert.equal(conflictingDecision.status, 409);
  assert.equal((await conflictingDecision.json()).code, "APPLICATION_ALREADY_DECIDED");
  assert.equal(database.snapshot().audit.length, 2);

  const secondSubmission = await submit(SELLER_B, "Applicant Two", "applicant-two");
  assert.equal(secondSubmission.status, 201);
  const secondApplication = await secondSubmission.json();
  const rejected = await fetch(
    `${baseUrl}/v1/admin/shop-applications/${secondApplication.id}/decision`,
    {
      method: "POST",
      headers: authHeaders(ADMIN, true),
      body: JSON.stringify({ decision: "reject", reason: "Details could not be verified." }),
    },
  );
  assert.equal(rejected.status, 200);
  const rejectedApplication = await rejected.json();
  assert.equal(rejectedApplication.status, "rejected");
  assert.equal(rejectedApplication.shopId, undefined);
  assert.equal(database.snapshot().sellerRoles.has(SELLER_B), false);
  assert.equal(database.snapshot().shops.size, 1);
  assert.equal(database.snapshot().audit[2].action, "reject");
  assert.equal(database.snapshot().audit[2].actorUserId, ADMIN);
  assert.equal(database.snapshot().audit[2].reason, "Details could not be verified.");
});

test("failed application approval rolls back role, shop, membership, decision, and audit", async () => {
  const database = createShopDatabase({ failMembershipOnce: true });
  const events = [];
  const baseUrl = await startServer(database, events);
  const submission = await fetch(`${baseUrl}/v1/seller/shop-applications`, {
    method: "POST",
    headers: authHeaders(CUSTOMER, true),
    body: JSON.stringify({
      name: "Rollback Applicant",
      slug: "rollback-applicant",
      description: "Application used to verify rollback.",
    }),
  });
  assert.equal(submission.status, 201);
  const application = await submission.json();

  const failedApproval = await fetch(
    `${baseUrl}/v1/admin/shop-applications/${application.id}/decision`,
    {
      method: "POST",
      headers: authHeaders(ADMIN, true),
      body: JSON.stringify({ decision: "approve", reason: "Verified before simulated failure." }),
    },
  );
  assert.equal(failedApproval.status, 500);
  assert.equal(
    failedApproval.headers.get("content-type"),
    "application/problem+json; charset=utf-8",
  );
  assert.deepEqual(await failedApproval.json(), {
    type: "about:blank",
    title: "Internal error",
    status: 500,
    code: "INTERNAL_ERROR",
  });
  const state = database.snapshot();
  assert.equal(state.applications.get(application.id).status, "pending");
  assert.equal(state.sellerRoles.has(CUSTOMER), false);
  assert.equal(state.shops.size, 0);
  assert.equal(state.memberships.size, 0);
  assert.equal(state.audit.length, 0);
});
