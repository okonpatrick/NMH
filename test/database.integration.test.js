import assert from "node:assert/strict";
import { createHmac, randomUUID } from "node:crypto";
import { once } from "node:events";
import pg from "pg";
import { test } from "node:test";
import { applyMigrations, getMigrationStatus } from "../scripts/database.js";
import { seedLocalMarketplace } from "../scripts/seed.js";
import { loadConfig } from "../src/config.js";
import { createApplication, createModuleServices } from "../src/server.js";

const { Pool } = pg;
const testDatabaseUrl = process.env.TEST_DATABASE_URL;

function createTestAccessToken(userId, tokenSecret) {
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
  const signature = createHmac("sha256", tokenSecret)
    .update(signingInput)
    .digest("base64url");
  return `${signingInput}.${signature}`;
}

async function assertConstraintViolation(client, constraint, operation) {
  await client.query("SAVEPOINT constraint_probe");
  let failure;
  try {
    await operation();
  } catch (error) {
    failure = error;
  }
  await client.query("ROLLBACK TO SAVEPOINT constraint_probe");
  await client.query("RELEASE SAVEPOINT constraint_probe");
  assert.ok(failure, `Expected ${constraint} to reject the write.`);
  const expectedConstraints = Array.isArray(constraint) ? constraint : [constraint];
  assert.ok(expectedConstraints.includes(failure.constraint), `Expected ${expectedConstraints.join(" or ")}, got ${failure.constraint}.`);
}

async function assertIdentityRegistrationSignIn(client) {
  const authTokenSecret = "postgres-integration-test-signing-secret";
  const config = loadConfig({ APP_ENV: "test", AUTH_TOKEN_SECRET: authTokenSecret });
  const database = {
    connect: async () => ({
      query: (sql, values) => client.query(sql, values),
      release() {},
    }),
    query: (sql, values) => client.query(sql, values),
  };
  const events = [];
  const server = createApplication({
    config,
    database,
    modules: createModuleServices({ database, authTokenSecret }),
    logger: { info() {}, warn(event) { events.push(event); }, error() {} },
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");

  const email = `identity-${randomUUID()}@example.test`;
  const password = "postgres integration customer password";
  const endpoint = `http://127.0.0.1:${server.address().port}/v1/identity`;
  try {
    const registration = await fetch(`${endpoint}/register`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ displayName: "Integration Customer", email, password }),
    });
    assert.equal(registration.status, 201);
    const registrationBody = await registration.json();
    assert.deepEqual(registrationBody.user, {
      id: registrationBody.user.id,
      email,
      displayName: "Integration Customer",
      roles: ["customer"],
    });
    assert.equal(JSON.stringify(registrationBody).includes(password), false);

    const storedUser = await client.query(
      `SELECT users.status, credentials.password_hash
       FROM users
       JOIN user_credentials AS credentials ON credentials.user_id = users.id
       WHERE users.id = $1`,
      [registrationBody.user.id],
    );
    assert.equal(storedUser.rows[0].status, "active");
    assert.match(storedUser.rows[0].password_hash, /^scrypt\$32768\$8\$1\$/);
    assert.notEqual(storedUser.rows[0].password_hash, password);

    const signIn = await fetch(`${endpoint}/sign-in`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ email, password }),
    });
    assert.equal(signIn.status, 200);
    const signInBody = await signIn.json();
    assert.equal(signInBody.tokenType, "Bearer");
    assert.equal(signInBody.expiresIn, 900);
    assert.deepEqual(signInBody.user, registrationBody.user);
    assert.equal(typeof signInBody.accessToken, "string");
    assert.equal(JSON.stringify(signInBody).includes(password), false);

    const currentUser = await fetch(
      `http://127.0.0.1:${server.address().port}/v1/me`,
      { headers: { authorization: `Bearer ${signInBody.accessToken}` } },
    );
    assert.equal(currentUser.status, 200);
    assert.deepEqual(await currentUser.json(), {
      id: registrationBody.user.id,
      roles: ["customer"],
    });

    await client.query(
      "INSERT INTO user_roles (user_id, role_code) VALUES ($1, 'seller')",
      [registrationBody.user.id],
    );
    const sellerToken = signInBody.accessToken;
    const shopsEndpoint = `http://127.0.0.1:${server.address().port}/v1/seller/shops`;
    const shopSlug = `integration-${randomUUID()}`;
    const createShop = await fetch(shopsEndpoint, {
      method: "POST",
      headers: {
        authorization: `Bearer ${sellerToken}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({ name: "Integration Shop", slug: shopSlug }),
    });
    assert.equal(createShop.status, 201);
    const shop = await createShop.json();
    assert.equal(shop.name, "Integration Shop");
    assert.equal(shop.status, "active");
    const persistedOwner = await client.query(
      `SELECT shop.owner_user_id AS "ownerUserId", membership.user_id AS "memberUserId",
              membership.membership_type AS "membershipType"
       FROM shops AS shop
       JOIN shop_memberships AS membership ON membership.shop_id = shop.id
       WHERE shop.id = $1`,
      [shop.id],
    );
    assert.deepEqual(persistedOwner.rows, [{
      ownerUserId: registrationBody.user.id,
      memberUserId: registrationBody.user.id,
      membershipType: "owner",
    }]);

    const duplicateCreate = await fetch(shopsEndpoint, {
      method: "POST",
      headers: {
        authorization: `Bearer ${sellerToken}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({ name: "Duplicate Integration Shop", slug: shopSlug }),
    });
    assert.equal(duplicateCreate.status, 409);
    assert.equal(
      duplicateCreate.headers.get("content-type"),
      "application/problem+json; charset=utf-8",
    );
    assert.deepEqual(await duplicateCreate.json(), {
      type: "about:blank",
      title: "Shop slug unavailable",
      status: 409,
      code: "SHOP_SLUG_UNAVAILABLE",
    });
    const retainedDuplicateSlug = await client.query(
      "SELECT count(*)::int AS count FROM shops WHERE slug = $1",
      [shopSlug],
    );
    assert.equal(retainedDuplicateSlug.rows[0].count, 1);

    const secondShopSlug = `integration-second-${randomUUID()}`;
    const createSecondShop = await fetch(shopsEndpoint, {
      method: "POST",
      headers: {
        authorization: `Bearer ${sellerToken}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({ name: "Second Integration Shop", slug: secondShopSlug }),
    });
    assert.equal(createSecondShop.status, 201);
    const secondShop = await createSecondShop.json();
    const duplicateUpdate = await fetch(`${shopsEndpoint}/${secondShop.id}`, {
      method: "PATCH",
      headers: {
        authorization: `Bearer ${sellerToken}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({ slug: shopSlug }),
    });
    assert.equal(duplicateUpdate.status, 409);
    assert.equal(
      duplicateUpdate.headers.get("content-type"),
      "application/problem+json; charset=utf-8",
    );
    assert.deepEqual(await duplicateUpdate.json(), {
      type: "about:blank",
      title: "Shop slug unavailable",
      status: 409,
      code: "SHOP_SLUG_UNAVAILABLE",
    });
    const unchangedSecondShop = await client.query(
      "SELECT slug FROM shops WHERE id = $1",
      [secondShop.id],
    );
    assert.equal(unchangedSecondShop.rows[0].slug, secondShopSlug);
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
      assert.equal(JSON.stringify(event).includes(shopSlug), false);
      assert.equal(JSON.stringify(event).includes(registrationBody.user.id), false);
    }

    const readShop = await fetch(`${shopsEndpoint}/${shop.id}`, {
      headers: { authorization: `Bearer ${sellerToken}` },
    });
    assert.equal(readShop.status, 200);
    assert.deepEqual(await readShop.json(), shop);

    const updateShop = await fetch(`${shopsEndpoint}/${shop.id}`, {
      method: "PATCH",
      headers: {
        authorization: `Bearer ${sellerToken}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({ name: "Updated Integration Shop" }),
    });
    assert.equal(updateShop.status, 200);
    assert.equal((await updateShop.json()).name, "Updated Integration Shop");

    const adminId = randomUUID();
    await client.query(
      `INSERT INTO users (id, email, display_name) VALUES ($1, $2, 'Integration Admin')`,
      [adminId, `admin-${adminId}@example.test`],
    );
    await client.query(
      "INSERT INTO user_roles (user_id, role_code) VALUES ($1, 'administrator')",
      [adminId],
    );
    const adminToken = createTestAccessToken(adminId, authTokenSecret);
    const applicationEndpoint =
      `http://127.0.0.1:${server.address().port}/v1/seller/shop-applications`;
    const applicationResponse = await fetch(applicationEndpoint, {
      method: "POST",
      headers: {
        authorization: `Bearer ${sellerToken}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({
        name: "Approved Integration Shop",
        slug: `approved-${randomUUID()}`,
        description: "Submitted through the seller application API.",
      }),
    });
    assert.equal(applicationResponse.status, 201);
    const application = await applicationResponse.json();
    const adminApplicationUrl =
      `http://127.0.0.1:${server.address().port}/v1/admin/shop-applications/${application.id}`;

    const sellerReview = await fetch(adminApplicationUrl, {
      headers: { authorization: `Bearer ${sellerToken}` },
    });
    assert.equal(sellerReview.status, 403);
    const adminReview = await fetch(adminApplicationUrl, {
      headers: { authorization: `Bearer ${adminToken}` },
    });
    assert.equal(adminReview.status, 200);
    const reviewed = await adminReview.json();
    assert.equal(reviewed.reviewedByUserId, adminId);
    assert.equal(reviewed.status, "pending");

    const decisionUrl = `${adminApplicationUrl}/decision`;
    const sellerDecision = await fetch(decisionUrl, {
      method: "POST",
      headers: {
        authorization: `Bearer ${sellerToken}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({ decision: "approve", reason: "Seller cannot approve." }),
    });
    assert.equal(sellerDecision.status, 403);
    const approval = await fetch(decisionUrl, {
      method: "POST",
      headers: {
        authorization: `Bearer ${adminToken}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({ decision: "approve", reason: "Verified integration applicant." }),
    });
    assert.equal(approval.status, 200);
    const approvedApplication = await approval.json();
    assert.equal(approvedApplication.status, "approved");
    assert.ok(approvedApplication.shopId);
    assert.deepEqual(
      (await client.query(
        `SELECT actor_user_id AS "actorUserId", action, reason, outcome
         FROM shop_application_audit
         WHERE application_id = $1
         ORDER BY created_at, id`,
        [application.id],
      )).rows,
      [
        {
          actorUserId: adminId,
          action: "review",
          reason: null,
          outcome: "succeeded",
        },
        {
          actorUserId: adminId,
          action: "approve",
          reason: "Verified integration applicant.",
          outcome: "succeeded",
        },
      ],
    );
    const replayApproval = await fetch(decisionUrl, {
      method: "POST",
      headers: {
        authorization: `Bearer ${adminToken}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({ decision: "approve", reason: "A retry cannot replace the audit reason." }),
    });
    assert.equal(replayApproval.status, 200);
    assert.equal(
      (await client.query(
        "SELECT count(*)::int AS count FROM shop_application_audit WHERE application_id = $1",
        [application.id],
      )).rows[0].count,
      2,
    );

    const rejectionSubmission = await fetch(applicationEndpoint, {
      method: "POST",
      headers: {
        authorization: `Bearer ${sellerToken}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({
        name: "Rejected Integration Shop",
        slug: `rejected-${randomUUID()}`,
        description: "Will be rejected without provisioning.",
      }),
    });
    assert.equal(rejectionSubmission.status, 201);
    const rejectedInput = await rejectionSubmission.json();
    const rejection = await fetch(
      `http://127.0.0.1:${server.address().port}/v1/admin/shop-applications/${rejectedInput.id}/decision`,
      {
        method: "POST",
        headers: {
          authorization: `Bearer ${adminToken}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({ decision: "reject", reason: "Required details were missing." }),
      },
    );
    assert.equal(rejection.status, 200);
    assert.equal((await rejection.json()).status, "rejected");
    assert.equal(
      (await client.query(
        "SELECT count(*)::int AS count FROM shops WHERE slug = $1",
        [rejectedInput.slug],
      )).rows[0].count,
      0,
    );

    const failedApplicantId = randomUUID();
    await client.query(
      `INSERT INTO users (id, email, display_name) VALUES ($1, $2, 'Rollback Applicant')`,
      [failedApplicantId, `rollback-${failedApplicantId}@example.test`],
    );
    await client.query(
      "INSERT INTO user_roles (user_id, role_code) VALUES ($1, 'customer')",
      [failedApplicantId],
    );
    const failedApplicantToken = createTestAccessToken(failedApplicantId, authTokenSecret);
    const failedSubmission = await fetch(applicationEndpoint, {
      method: "POST",
      headers: {
        authorization: `Bearer ${failedApplicantToken}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({
        name: "Rollback Integration Shop",
        slug: `rollback-${randomUUID()}`,
        description: "Approval rollback fixture.",
      }),
    });
    assert.equal(failedSubmission.status, 201);
    const failedInput = await failedSubmission.json();
    await client.query(`
      CREATE FUNCTION fail_shop_membership_insert() RETURNS trigger
      LANGUAGE plpgsql AS $$
      BEGIN
        RAISE EXCEPTION 'simulated membership failure';
      END;
      $$
    `);
    await client.query(`
      CREATE TRIGGER fail_shop_membership_insert
      BEFORE INSERT ON shop_memberships
      FOR EACH ROW EXECUTE FUNCTION fail_shop_membership_insert()
    `);
    const failedApproval = await fetch(
      `http://127.0.0.1:${server.address().port}/v1/admin/shop-applications/${failedInput.id}/decision`,
      {
        method: "POST",
        headers: {
          authorization: `Bearer ${adminToken}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({ decision: "approve", reason: "Trigger rollback test." }),
      },
    );
    assert.equal(failedApproval.status, 500);
    await client.query("DROP TRIGGER fail_shop_membership_insert ON shop_memberships");
    await client.query("DROP FUNCTION fail_shop_membership_insert()");
    const rollbackState = await client.query(
      `SELECT application.status,
              (SELECT count(*)::int FROM user_roles WHERE user_id = application.applicant_user_id AND role_code = 'seller') AS seller_roles,
              (SELECT count(*)::int FROM shops WHERE slug = application.slug) AS shops,
              (SELECT count(*)::int FROM shop_application_audit WHERE application_id = application.id) AS audit_events
       FROM shop_applications AS application
       WHERE application.id = $1`,
      [failedInput.id],
    );
    assert.deepEqual(rollbackState.rows[0], {
      status: "pending",
      seller_roles: 0,
      shops: 0,
      audit_events: 0,
    });

    const otherSellerId = randomUUID();
    await client.query(
      "INSERT INTO users (id, email, display_name) VALUES ($1, $2, 'Other Seller')",
      [otherSellerId, `other-${otherSellerId}@example.test`],
    );
    await client.query(
      "INSERT INTO user_roles (user_id, role_code) VALUES ($1, 'seller')",
      [otherSellerId],
    );
    const otherSellerToken = createTestAccessToken(otherSellerId, authTokenSecret);
    const foreignRead = await fetch(`${shopsEndpoint}/${shop.id}`, {
      headers: { authorization: `Bearer ${otherSellerToken}` },
    });
    assert.equal(foreignRead.status, 404);
    assert.equal((await foreignRead.json()).code, "NOT_FOUND");
    const foreignUpdate = await fetch(`${shopsEndpoint}/${shop.id}`, {
      method: "PATCH",
      headers: {
        authorization: `Bearer ${otherSellerToken}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({ name: "Unauthorized Change" }),
    });
    assert.equal(foreignUpdate.status, 404);
    assert.equal((await foreignUpdate.json()).code, "NOT_FOUND");
    const unchangedShop = await fetch(`${shopsEndpoint}/${shop.id}`, {
      headers: { authorization: `Bearer ${sellerToken}` },
    });
    assert.equal((await unchangedShop.json()).name, "Updated Integration Shop");
    assert.equal(
      events.filter((event) => event.event === "shops.ownership_denied").length,
      2,
    );
  } finally {
    await new Promise((resolve, reject) =>
      server.close((error) => (error ? reject(error) : resolve())),
    );
  }
}

async function assertCatalogueOwnershipHttp(client) {
  const authTokenSecret = "postgres-catalogue-integration-signing-secret";
  const database = { connect: async () => ({ query: (sql, values) => client.query(sql, values), release() {} }), query: (sql, values) => client.query(sql, values) };
  const server = createApplication({ config: loadConfig({ APP_ENV: "test", AUTH_TOKEN_SECRET: authTokenSecret }), database, modules: createModuleServices({ database, authTokenSecret }), logger: { info() {}, warn() {}, error() {} } });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const sellerA = randomUUID();
  const sellerB = randomUUID();
  const shopA = randomUUID();
  const shopB = randomUUID();
  const baseUrl = `http://127.0.0.1:${server.address().port}`;
  const headersFor = (userId, contentType = "application/json") => ({ authorization: `Bearer ${createTestAccessToken(userId, authTokenSecret)}`, "content-type": contentType });
  try {
    await client.query(`INSERT INTO users (id, email, display_name) VALUES ($1, $2, 'Catalogue Seller A'), ($3, $4, 'Catalogue Seller B')`, [sellerA, `catalogue-a-${sellerA}@example.test`, sellerB, `catalogue-b-${sellerB}@example.test`]);
    await client.query("INSERT INTO user_roles (user_id, role_code) VALUES ($1, 'seller'), ($2, 'seller')", [sellerA, sellerB]);
    await client.query(
      `WITH new_shops AS (
         INSERT INTO shops (id, owner_user_id, slug, name, status)
         VALUES ($1, $2, $3, 'Catalogue Shop A', 'active'),
                ($4, $5, $6, 'Catalogue Shop B', 'active')
         RETURNING id, owner_user_id
       )
       INSERT INTO shop_memberships (shop_id, user_id, membership_type)
       SELECT id, owner_user_id, 'owner' FROM new_shops`,
      [shopA, sellerA, `catalogue-a-${shopA}`, shopB, sellerB, `catalogue-b-${shopB}`],
    );
    const listingsUrl = `${baseUrl}/v1/seller/shops/${shopA}/listings`;
    const create = async (body) => fetch(listingsUrl, { method: "POST", headers: headersFor(sellerA), body: JSON.stringify(body) });
    const firstInput = { slug: "apple-crate", title: "Apple Crate", description: "Fresh apples", unitPrice: "12.50", currency: "NGN" };
    const first = await create(firstInput);
    assert.equal(first.status, 201);
    const firstListing = await first.json();
    assert.equal(firstListing.shopId, shopA);
    assert.deepEqual((await client.query(`SELECT listings.shop_id AS "shopId", shops.owner_user_id AS "ownerUserId" FROM listings JOIN shops ON shops.id = listings.shop_id WHERE listings.id = $1`, [firstListing.id])).rows[0], { shopId: shopA, ownerUserId: sellerA });
    const second = await create({ ...firstInput, slug: "pear-crate", title: "Pear Crate" });
    assert.equal(second.status, 201);
    const secondListing = await second.json();
    const third = await create({ ...firstInput, slug: "plum-crate", title: "Plum Crate" });
    assert.equal(third.status, 201);
    const thirdListing = await third.json();
    await client.query(
      `UPDATE listings AS l SET created_at = timestamps.created_at
       FROM (VALUES ($1::uuid, '2026-12-16T00:00:00.000100Z'::timestamptz),
                    ($2::uuid, '2026-12-16T00:00:00.000200Z'::timestamptz),
                    ($3::uuid, '2026-12-16T00:00:00.000300Z'::timestamptz))
         AS timestamps(id, created_at)
       WHERE l.id = timestamps.id`,
      [firstListing.id, secondListing.id, thirdListing.id],
    );
    const sellerList = await fetch(`${listingsUrl}?pageSize=1`, { headers: headersFor(sellerA) });
    assert.equal(sellerList.status, 200);
    const firstPage = await sellerList.json();
    assert.deepEqual(firstPage.data.map((listing) => listing.id), [firstListing.id]);
    assert.equal(firstPage.page.pageSize, 1);
    assert.ok(firstPage.page.nextCursor);
    const secondPage = await fetch(`${listingsUrl}?pageSize=1&cursor=${encodeURIComponent(firstPage.page.nextCursor)}`, { headers: headersFor(sellerA) });
    assert.equal(secondPage.status, 200);
    const secondPageBody = await secondPage.json();
    assert.deepEqual(secondPageBody.data.map((listing) => listing.id), [secondListing.id]);
    const thirdPage = await fetch(`${listingsUrl}?pageSize=1&cursor=${encodeURIComponent(secondPageBody.page.nextCursor)}`, { headers: headersFor(sellerA) });
    assert.equal(thirdPage.status, 200);
    assert.deepEqual((await thirdPage.json()).data.map((listing) => listing.id), [thirdListing.id]);
    for (const createdAt of ["2026-02-30T00:00:00.000000Z", "0000-01-01T00:00:00.000000Z"]) {
      const invalidCursorToken = Buffer.from(JSON.stringify({ createdAt, id: thirdListing.id })).toString("base64url");
      const invalidCursor = await fetch(`${listingsUrl}?pageSize=1&cursor=${encodeURIComponent(invalidCursorToken)}`, { headers: headersFor(sellerA) });
      assert.equal(invalidCursor.status, 400);
      assert.equal(invalidCursor.headers.get("content-type"), "application/problem+json; charset=utf-8");
      const cursorProblem = await invalidCursor.json();
      assert.equal(cursorProblem.type, "about:blank");
      assert.equal(cursorProblem.title, "Invalid request");
      assert.equal(cursorProblem.status, 400);
      assert.equal(cursorProblem.code, "INVALID_REQUEST");
    }
    const detailUrl = `${listingsUrl}/${firstListing.id}`;
    assert.equal((await (await fetch(detailUrl, { headers: headersFor(sellerA) })).json()).id, firstListing.id);
    const update = await fetch(detailUrl, { method: "PATCH", headers: headersFor(sellerA, "application/merge-patch+json"), body: JSON.stringify({ title: "Orchard Apple Crate" }) });
    assert.equal(update.status, 200);
    assert.equal((await update.json()).title, "Orchard Apple Crate");
    for (const request of [
      () => fetch(`${baseUrl}/v1/seller/shops/${shopB}/listings`, { method: "POST", headers: headersFor(sellerA), body: JSON.stringify({ ...firstInput, slug: "stolen-listing" }) }),
      () => fetch(detailUrl, { headers: headersFor(sellerB) }),
      () => fetch(detailUrl, { method: "PATCH", headers: headersFor(sellerB, "application/merge-patch+json"), body: JSON.stringify({ title: "Hijacked" }) }),
      () => fetch(detailUrl, { method: "DELETE", headers: headersFor(sellerB) }),
    ]) {
      const response = await request();
      assert.equal(response.status, 404);
      assert.deepEqual(await response.json(), { type: "about:blank", title: "Not found", status: 404, code: "NOT_FOUND" });
    }
    assert.equal((await client.query("SELECT title FROM listings WHERE id = $1", [firstListing.id])).rows[0].title, "Orchard Apple Crate");
    const invalid = await create({ ...firstInput, slug: "bad slug", unitPrice: "-1", currency: "ngn" });
    assert.equal(invalid.status, 422);
    assert.equal(invalid.headers.get("content-type"), "application/problem+json; charset=utf-8");
    const invalidBody = await invalid.json();
    assert.equal(invalidBody.code, "VALIDATION_FAILED");
    assert.equal(invalidBody.status, 422);
    assert.equal(invalidBody.title, "Validation failed");
    assert.ok(Array.isArray(invalidBody.errors));
    assert.equal((await client.query("SELECT count(*)::int AS count FROM listings WHERE shop_id = $1", [shopA])).rows[0].count, 3);
    const duplicate = await create(firstInput);
    assert.equal(duplicate.status, 409);
    assert.deepEqual(await duplicate.json(), { type: "about:blank", title: "Listing slug unavailable", status: 409, code: "LISTING_SLUG_UNAVAILABLE" });
    const archive = await fetch(`${listingsUrl}/${thirdListing.id}`, {
      method: "DELETE",
      headers: headersFor(sellerA),
    });
    assert.equal(archive.status, 204);
    assert.equal(await archive.text(), "");
    assert.equal(
      (await client.query("SELECT status FROM listings WHERE id = $1", [thirdListing.id])).rows[0].status,
      "removed",
    );
    const activeSellerListings = await fetch(`${listingsUrl}?pageSize=100`, {
      headers: headersFor(sellerA),
    });
    assert.deepEqual(
      (await activeSellerListings.json()).data.map(({ id }) => id),
      [firstListing.id, secondListing.id],
    );
    const removedSellerListings = await fetch(`${listingsUrl}?status=removed`, {
      headers: headersFor(sellerA),
    });
    assert.deepEqual(
      (await removedSellerListings.json()).data.map(({ id }) => id),
      [thirdListing.id],
    );
    const repeatedArchive = await fetch(`${listingsUrl}/${thirdListing.id}`, {
      method: "DELETE",
      headers: headersFor(sellerA),
    });
    assert.equal(repeatedArchive.status, 204);
  } finally {
    await new Promise((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
  }
}

test(
  "PostgreSQL baseline applies and enforces marketplace constraints",
  { skip: testDatabaseUrl ? false : "Set TEST_DATABASE_URL to run real PostgreSQL integration checks." },
  async () => {
    const databaseUrl = new URL(testDatabaseUrl);
    const databaseName = decodeURIComponent(databaseUrl.pathname.slice(1));
    assert.ok(
      databaseName.toLowerCase().includes("test"),
      "TEST_DATABASE_URL must target a database whose name contains 'test'.",
    );

    const pool = new Pool({ connectionString: testDatabaseUrl });
    const client = await pool.connect();
    const schema = `nmh_test_${randomUUID().replace(/-/g, "")}`;
    let transactionStarted = false;
    try {
      await client.query(`CREATE SCHEMA "${schema}"`);
      await client.query(`SET search_path TO "${schema}"`);
      await applyMigrations(client);
      assert.deepEqual(
        (await getMigrationStatus(client)).map(({ version, status }) => [version, status]),
        [
          ["001", "applied"],
          ["002", "applied"],
          ["003", "applied"],
          ["004", "applied"],
          ["005", "applied"],
          ["006", "applied"],
        ],
      );
      const { rows: shopListingColumns } = await client.query(
        `SELECT table_name, column_name, data_type, is_nullable, column_default
         FROM information_schema.columns
         WHERE table_schema = current_schema()
           AND table_name IN ('shops', 'listings')`,
      );
      const column = (table, name) =>
        shopListingColumns.find((row) => row.table_name === table && row.column_name === name);
      assert.equal(column("shops", "id").data_type, "uuid");
      assert.equal(column("shops", "owner_user_id").is_nullable, "NO");
      assert.equal(column("shops", "created_at").is_nullable, "NO");
      assert.match(column("shops", "created_at").column_default, /now\(\)/);
      assert.equal(column("listings", "id").data_type, "uuid");
      assert.equal(column("listings", "shop_id").is_nullable, "NO");
      assert.equal(column("listings", "created_at").is_nullable, "NO");
      assert.equal(column("listings", "updated_at").is_nullable, "NO");
      assert.match(column("listings", "created_at").column_default, /now\(\)/);
      assert.match(column("listings", "updated_at").column_default, /now\(\)/);
      const { rows: shopListingConstraints } = await client.query(
        `SELECT constraint_row.conname, constraint_row.contype, constraint_row.confdeltype,
                pg_get_constraintdef(constraint_row.oid) AS definition
         FROM pg_constraint AS constraint_row
         JOIN pg_class AS relation ON relation.oid = constraint_row.conrelid
         JOIN pg_namespace AS namespace ON namespace.oid = relation.relnamespace
         WHERE namespace.nspname = current_schema()
           AND relation.relname IN ('shops', 'listings')`,
      );
      const constraint = (name) => shopListingConstraints.find((row) => row.conname === name);
      assert.equal(constraint("shops_pkey").contype, "p");
      assert.equal(constraint("shops_owner_fk").contype, "f");
      assert.equal(constraint("shops_owner_fk").confdeltype, "r");
      assert.equal(constraint("shops_slug_uq").contype, "u");
      assert.match(constraint("shops_slug_uq").definition, /UNIQUE \(slug\)/);
      assert.match(constraint("shops_name_length").definition, /char_length\(name\) <= 120/);
      assert.match(constraint("shops_slug_valid").definition, /char_length\(slug\).*>= 2/);
      assert.match(constraint("shops_slug_valid").definition, /char_length\(slug\).*<= 80/);
      assert.match(constraint("shops_slug_valid").definition, /\[a-z0-9\]/);
      assert.equal(constraint("listings_pkey").contype, "p");
      assert.equal(constraint("listings_shop_fk").contype, "f");
      assert.equal(constraint("listings_shop_fk").confdeltype, "r");
      assert.match(constraint("listings_unit_price_nonnegative").definition, /unit_price\s*>=\s*\(?0/);
      assert.match(constraint("listings_status_valid").definition, /draft.*published.*paused.*removed/);
      const { rows: listingIndexes } = await client.query(
        `SELECT indexname, indexdef
         FROM pg_indexes
         WHERE schemaname = current_schema()
           AND indexname IN ('shops_owner_status_idx', 'listings_shop_management_idx')`,
      );
      assert.deepEqual(
        listingIndexes.map(({ indexname }) => indexname).sort(),
        ["listings_shop_management_idx", "shops_owner_status_idx"],
      );
      assert.match(
        listingIndexes.find(({ indexname }) => indexname === "listings_shop_management_idx").indexdef,
        /\(shop_id, status, created_at DESC\)/,
      );

      await client.query("BEGIN");
      transactionStarted = true;
      await seedLocalMarketplace(client);
      const expectedSeedCounts = {
        users: 4,
        userRoles: 4,
        shops: 2,
        shopMemberships: 2,
        listings: 5,
        inventory: 5,
        orders: 2,
        orderItems: 2,
        idempotency: 2,
        outbox: 2,
        notifications: 3,
      };
      const countQuery = `
        SELECT
          (SELECT count(*)::int FROM users) AS users,
          (SELECT count(*)::int FROM user_roles) AS "userRoles",
          (SELECT count(*)::int FROM shops) AS shops,
          (SELECT count(*)::int FROM shop_memberships) AS "shopMemberships",
          (SELECT count(*)::int FROM listings) AS listings,
          (SELECT count(*)::int FROM inventory) AS inventory,
          (SELECT count(*)::int FROM orders) AS orders,
          (SELECT count(*)::int FROM order_items) AS "orderItems",
          (SELECT count(*)::int FROM order_idempotency) AS idempotency,
          (SELECT count(*)::int FROM outbox_events) AS outbox,
          (SELECT count(*)::int FROM notification_deliveries) AS notifications
      `;
      const firstSeedCounts = (await client.query(countQuery)).rows[0];
      assert.deepEqual(firstSeedCounts, expectedSeedCounts);
      const ownerMemberships = await client.query(`
        SELECT count(*)::int AS count
        FROM shops
        JOIN shop_memberships
          ON shop_memberships.shop_id = shops.id
         AND shop_memberships.user_id = shops.owner_user_id
         AND shop_memberships.membership_type = 'owner'
      `);
      assert.equal(ownerMemberships.rows[0].count, 2);
      const emptyAvailability = await client.query(`
        SELECT listings.title
        FROM listings JOIN inventory ON inventory.listing_id = listings.id
        WHERE inventory.on_hand_qty - inventory.reserved_qty = 0
      `);
      assert.deepEqual(emptyAvailability.rows, [{ title: "Wildflower honey" }]);
      const sellerCount = await client.query(
        `SELECT count(DISTINCT membership.user_id)::int AS count
         FROM shop_memberships AS membership
         JOIN listings ON listings.shop_id = membership.shop_id
         WHERE membership.membership_type = 'owner'`,
      );
      assert.equal(sellerCount.rows[0].count, 2);
      const sampleStatuses = await client.query(`
        SELECT
          (SELECT array_agg(DISTINCT status::text ORDER BY status::text) FROM orders) AS orders,
          (SELECT array_agg(DISTINCT outcome_state ORDER BY outcome_state)
             FROM order_idempotency) AS idempotency,
          (SELECT array_agg(DISTINCT status ORDER BY status)
             FROM notification_deliveries) AS notifications
      `);
      assert.deepEqual(sampleStatuses.rows[0], {
        orders: ["confirmed", "fulfilling"],
        idempotency: ["completed", "rejected"],
        notifications: ["delivered", "queued", "retryable"],
      });
      await client.query(
        "UPDATE inventory SET on_hand_qty = 99 WHERE listing_id = '30000000-0000-4000-8000-000000000001'",
      );
      await seedLocalMarketplace(client);
      assert.deepEqual((await client.query(countQuery)).rows[0], firstSeedCounts);
      const restoredStock = await client.query(
        "SELECT on_hand_qty, reserved_qty FROM inventory WHERE listing_id = '30000000-0000-4000-8000-000000000001'",
      );
      assert.deepEqual(restoredStock.rows, [{ on_hand_qty: 12, reserved_qty: 2 }]);

      const userA = randomUUID();
      const userB = randomUUID();
      const shopA = randomUUID();
      const shopB = randomUUID();
      const listingA = randomUUID();
      const listingB = randomUUID();
      const orderA = randomUUID();
      const orderB = randomUUID();
      const now = new Date();
      await client.query(
        `INSERT INTO users (id, email, display_name) VALUES
         ($1, 'seller-a@example.test', 'Seller A'),
         ($2, 'seller-b@example.test', 'Seller B')`,
        [userA, userB],
      );
      await client.query(
        `INSERT INTO user_roles (user_id, role_code) VALUES ($1, 'seller'), ($2, 'seller')`,
        [userA, userB],
      );
      await assertConstraintViolation(client, "roles_code_valid", () =>
        client.query("INSERT INTO roles (code) VALUES ('superuser')"),
      );
      await assertConstraintViolation(client, "users_email_lower_uq", () =>
        client.query(
          "INSERT INTO users (id, email, display_name) VALUES ($1, 'SELLER-A@example.test', 'Duplicate')",
          [randomUUID()],
        ),
      );
      await assertConstraintViolation(client, "user_credentials_user_fk", () =>
        client.query(
          "INSERT INTO user_credentials (user_id, password_hash) VALUES ($1, $2)",
          [randomUUID(), `scrypt$32768$8$1$${Buffer.alloc(16).toString("base64url")}$${Buffer.alloc(64).toString("base64url")}`],
        ),
      );
      await assertConstraintViolation(client, "user_credentials_scrypt_format", () =>
        client.query(
          "INSERT INTO user_credentials (user_id, password_hash) VALUES ($1, 'plaintext')",
          [userA],
        ),
      );
      await client.query(
        "INSERT INTO user_credentials (user_id, password_hash) VALUES ($1, $2)",
        [
          userA,
          `scrypt$32768$8$1$${Buffer.alloc(16).toString("base64url")}$${Buffer.alloc(64).toString("base64url")}`,
        ],
      );
      await client.query(
        `INSERT INTO shops (id, owner_user_id, slug, name, status) VALUES
         ($1, $2, 'seller-a', 'Seller A Shop', 'active'),
         ($3, $4, 'seller-b', 'Seller B Shop', 'active')`,
        [shopA, userA, shopB, userB],
      );
      await client.query(
        `INSERT INTO shop_memberships (shop_id, user_id, membership_type) VALUES
         ($1, $2, 'owner'), ($3, $4, 'owner'), ($1, $4, 'manager')`,
        [shopA, userA, shopB, userB],
      );
      assert.deepEqual(
        (await client.query(
          `SELECT shops.id AS "shopId", shop_memberships.user_id AS "ownerUserId"
           FROM shops JOIN shop_memberships
             ON shop_memberships.shop_id = shops.id
            AND shop_memberships.user_id = shops.owner_user_id
            AND shop_memberships.membership_type = 'owner'
           WHERE shops.id = ANY($1::uuid[]) ORDER BY shops.id`,
          [[shopA, shopB]],
        )).rows,
        [{ shopId: shopA, ownerUserId: userA }, { shopId: shopB, ownerUserId: userB }].sort((a, b) => a.shopId.localeCompare(b.shopId)),
      );
      await assertConstraintViolation(client, "shop_memberships_pk", () =>
        client.query(
          `INSERT INTO shop_memberships (shop_id, user_id, membership_type)
           VALUES ($1, $2, 'manager')`,
          [shopA, userA],
        ),
      );
      await assertConstraintViolation(client, "shop_memberships_type_valid", () =>
        client.query(
          `INSERT INTO shop_memberships (shop_id, user_id, membership_type)
           VALUES ($1, $2, 'viewer')`,
          [shopA, userB],
        ),
      );
      await assertConstraintViolation(client, "shop_memberships_seller_role_fk", () =>
        client.query(
          `INSERT INTO shop_memberships (shop_id, user_id, membership_type)
           VALUES ($1, '10000000-0000-4000-8000-000000000001', 'manager')`,
          [shopA],
        ),
      );
      await assertConstraintViolation(client, "shop_memberships_one_owner_uq", () =>
        client.query(
          `UPDATE shop_memberships
           SET membership_type = 'owner'
           WHERE shop_id = $1 AND user_id = $2`,
          [shopA, userB],
        ),
      );
      await assertConstraintViolation(client, "shops_owner_membership_required", async () => {
        await client.query("SET CONSTRAINTS shops_owner_membership_required IMMEDIATE");
        await client.query(
          `INSERT INTO shops (id, owner_user_id, slug, name)
           VALUES ($1, $2, 'ownerless-shop', 'Ownerless Shop')`,
          [randomUUID(), userA],
        );
      });
      await assertConstraintViolation(client, "shops_owner_membership_required", async () => {
        const mismatchedShop = randomUUID();
        await client.query(
          `INSERT INTO shops (id, owner_user_id, slug, name)
           VALUES ($1, $2, 'mismatched-owner-shop', 'Mismatched Owner Shop')`,
          [mismatchedShop, userA],
        );
        await client.query(
          `INSERT INTO shop_memberships (shop_id, user_id, membership_type)
           VALUES ($1, $2, 'owner')`,
          [mismatchedShop, userB],
        );
        await client.query("SET CONSTRAINTS shops_owner_membership_required IMMEDIATE");
      });
      await client.query(
        `INSERT INTO listings
         (id, shop_id, slug, title, unit_price, currency, status)
         VALUES ($1, $2, 'item-a', 'Item A', 1.00, 'USD', 'published'),
                ($3, $4, 'item-b', 'Item B', 2.00, 'USD', 'published')`,
        [listingA, shopA, listingB, shopB],
      );

      await assertConstraintViolation(client, "shops_name_length", () =>
        client.query("UPDATE shops SET name = repeat('x', 121) WHERE id = $1", [shopA]),
      );
      await assertConstraintViolation(client, "shops_slug_valid", () =>
        client.query("UPDATE shops SET slug = 'Invalid Shop Slug' WHERE id = $1", [shopA]),
      );
      await assertConstraintViolation(client, "listings_slug_valid", () =>
        client.query("UPDATE listings SET slug = 'Invalid Listing Slug' WHERE id = $1", [listingA]),
      );
      await assertConstraintViolation(client, "listings_title_length", () =>
        client.query("UPDATE listings SET title = repeat('x', 141) WHERE id = $1", [listingA]),
      );
      await assertConstraintViolation(client, "listings_title_length", () =>
        client.query("UPDATE listings SET title = $2 WHERE id = $1", [
          listingA,
          `${"x".repeat(140)} `,
        ]),
      );
      await client.query(
        "UPDATE listings SET description = repeat('🍎', 5000) WHERE id = $1",
        [listingA],
      );
      await assertConstraintViolation(client, "listings_description_length", () =>
        client.query("UPDATE listings SET description = repeat('🍎', 5001) WHERE id = $1", [listingA]),
      );
      await assertConstraintViolation(client, "listings_status_valid", () =>
        client.query("UPDATE listings SET status = 'available' WHERE id = $1", [listingA]),
      );
      await assertConstraintViolation(client, "listings_unit_price_nonnegative", () =>
        client.query("UPDATE listings SET unit_price = -1 WHERE id = $1", [listingA]),
      );
      await assertConstraintViolation(client, "listings_shop_fk", () =>
        client.query(
          `INSERT INTO listings
           (id, shop_id, slug, title, unit_price, currency)
           VALUES ($1, $2, 'missing-shop', 'Missing Shop', 1.00, 'USD')`,
          [randomUUID(), randomUUID()],
        ),
      );
      await assertConstraintViolation(client, "listings_shop_fk", () =>
        client.query("UPDATE listings SET shop_id = $2 WHERE id = $1", [listingA, randomUUID()]),
      );
      await assertConstraintViolation(client, ["listings_shop_fk", "shop_memberships_shop_fk", "orders_shop_fk"], () =>
        client.query("DELETE FROM shops WHERE id = $1", [shopA]),
      );
      await assertConstraintViolation(client, "inventory_on_hand_nonnegative", () =>
        client.query(
          "INSERT INTO inventory (listing_id, on_hand_qty) VALUES ($1, -1)",
          [listingA],
        ),
      );
      await client.query(
        "INSERT INTO inventory (listing_id, on_hand_qty, reserved_qty) VALUES ($1, 2, 1)",
        [listingA],
      );
      await assertConstraintViolation(client, "inventory_reserved_within_on_hand", () =>
        client.query(
          "UPDATE inventory SET reserved_qty = 3 WHERE listing_id = $1",
          [listingA],
        ),
      );

      await client.query(
        `INSERT INTO orders
         (id, public_reference, customer_user_id, shop_id, status, currency)
         VALUES ($1, 'NMH-TEST-REFERENCE', $2, $3, 'confirmed', 'USD')`,
        [orderA, userB, shopA],
      );
      await assertConstraintViolation(client, "orders_public_reference_uq", () =>
        client.query(
          `INSERT INTO orders
           (id, public_reference, customer_user_id, shop_id, status, currency)
           VALUES ($1, 'NMH-TEST-REFERENCE', $2, $3, 'confirmed', 'USD')`,
          [orderB, userB, shopA],
        ),
      );
      await assertConstraintViolation(client, "order_items_listing_shop_fk", () =>
        client.query(
          `INSERT INTO order_items
           (id, order_id, shop_id, listing_id, listing_title_snapshot,
            quantity, unit_price_snapshot)
           VALUES ($1, $2, $3, $4, 'Item B', 1, 2.00)`,
          [randomUUID(), orderA, shopA, listingB],
        ),
      );
      await assertConstraintViolation(client, "order_history_transition_allowed", () =>
        client.query(
          `INSERT INTO order_state_history
           (id, order_id, from_status, to_status)
           VALUES ($1, $2, 'confirmed', 'fulfilled')`,
          [randomUUID(), orderA],
        ),
      );
      await client.query(
        `INSERT INTO order_idempotency
         (id, customer_user_id, idempotency_key, request_hash, outcome_state,
          created_at, expires_at)
         VALUES ($1, $2, 'same-key', decode('01', 'hex'), 'processing', $3, $3::timestamptz + interval '30 days')`,
        [randomUUID(), userB, now],
      );
      await assertConstraintViolation(client, "order_idempotency_scope_uq", () =>
        client.query(
          `INSERT INTO order_idempotency
           (id, customer_user_id, idempotency_key, request_hash, outcome_state,
            created_at, expires_at)
           VALUES ($1, $2, 'same-key', decode('02', 'hex'), 'processing', $3, $3::timestamptz + interval '30 days')`,
          [randomUUID(), userB, now],
        ),
      );
      await client.query("ROLLBACK");
      transactionStarted = false;
      await assertIdentityRegistrationSignIn(client);
      await assertCatalogueOwnershipHttp(client);
    } finally {
      if (transactionStarted) {
        await client.query("ROLLBACK");
      }
      await client.query("RESET search_path");
      await client.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
      client.release();
      await pool.end();
    }
  },
);
