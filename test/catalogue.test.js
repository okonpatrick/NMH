import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { once } from "node:events";
import { test } from "node:test";
import { loadConfig } from "../src/config.js";
import { createApplication, createModuleServices } from "../src/server.js";
import { createCatalogueService } from "../src/modules/catalogue/index.js";

const SELLER_A = "10000000-0000-4000-8000-000000000002";
const SELLER_B = "10000000-0000-4000-8000-000000000003";
const SHOP_A = "20000000-0000-4000-8000-000000000001";
const SHOP_B = "20000000-0000-4000-8000-000000000002";
const SHOP_MISSING = "20000000-0000-4000-8000-000000000003";
const TOKEN_SECRET = "catalogue-http-test-secret-with-32-bytes";

function createToken(userId) {
  const nowSeconds = Math.floor(Date.now() / 1000);
  const header = Buffer.from(JSON.stringify({ alg: "HS256", typ: "JWT" })).toString("base64url");
  const payload = Buffer.from(JSON.stringify({
    iss: "neighbourhood-market-hub", aud: "neighbourhood-market-hub-api",
    sub: userId, iat: nowSeconds, exp: nowSeconds + 900,
  })).toString("base64url");
  const signingInput = `${header}.${payload}`;
  return `${signingInput}.${createHmac("sha256", TOKEN_SECRET).update(signingInput).digest("base64url")}`;
}

function createDatabase() {
  const shops = new Map([
    [SHOP_A, { id: SHOP_A, ownerUserId: SELLER_A, status: "active" }],
    [SHOP_B, { id: SHOP_B, ownerUserId: SELLER_B, status: "active" }],
  ]);
  const listings = new Map();
  const row = (listing) => ({ ...listing });
  return {
    async query(statement, values) {
      const sql = statement.replace(/\s+/g, " ").trim();
      if (sql.startsWith("INSERT INTO listings")) {
        const [id, slug, title, description, unitPrice, currency, shopId, actorId] = values;
        const shop = shops.get(shopId);
        if (!shop || shop.ownerUserId !== actorId || shop.status !== "active") return { rows: [] };
        if ([...listings.values()].some((listing) => listing.shopId === shopId && listing.slug === slug)) {
          const error = new Error("duplicate listing slug");
          error.code = "23505";
          error.constraint = "listings_shop_slug_uq";
          throw error;
        }
        const listing = { id, shopId, slug, title, description, unitPrice, currency, status: "draft", createdAt: "2026-12-16T12:00:00.000Z", updatedAt: "2026-12-16T12:00:00.000Z" };
        listings.set(id, listing);
        return { rows: [row(listing)] };
      }
      if (sql.includes('s.status AS "shopStatus"')) {
        const [listingId, shopId, actorId] = values;
        const listing = listings.get(listingId);
        const shop = shops.get(shopId);
        return {
          rows: listing?.shopId === shopId && shop?.ownerUserId === actorId
            ? [{ status: listing.status, shopStatus: shop.status }]
            : [],
        };
      }
      if (sql.startsWith("UPDATE listings AS l") && sql.includes("s.status = 'active'") && sql.includes("l.status IN ('draft', 'paused')")) {
        const [listingId, shopId, actorId, nextStatus] = values;
        const listing = listings.get(listingId);
        const shop = shops.get(shopId);
        if (!listing || listing.shopId !== shopId || shop?.ownerUserId !== actorId || shop.status !== "active") return { rows: [] };
        listing.status = nextStatus;
        listing.updatedAt = "2026-12-16T12:03:00.000Z";
        return { rows: [row(listing)] };
      }
      if (sql.includes("SET status = 'removed'")) {
        const [listingId, shopId, actorId] = values;
        const listing = listings.get(listingId);
        const shop = shops.get(shopId);
        if (!listing || listing.shopId !== shopId || shop?.ownerUserId !== actorId) return { rows: [] };
        if (listing.status !== "removed") {
          listing.updatedAt = "2026-12-16T12:02:00.000Z";
        }
        listing.status = "removed";
        return { rows: [{ id: listingId }] };
      }
      if (sql.startsWith("UPDATE listings AS l")) {
        const [listingId, shopId, actorId, slug, title, description, unitPrice, currency] = values;
        const listing = listings.get(listingId);
        const shop = shops.get(shopId);
        if (!listing || listing.shopId !== shopId || !shop || shop.ownerUserId !== actorId || shop.status !== "active") return { rows: [] };
        if (slug && [...listings.values()].some((other) => other.id !== listingId && other.shopId === shopId && other.slug === slug)) {
          const error = new Error("duplicate listing slug");
          error.code = "23505";
          error.constraint = "listings_shop_slug_uq";
          throw error;
        }
        Object.assign(listing, { slug: slug ?? listing.slug, title: title ?? listing.title, description: description ?? listing.description, unitPrice: unitPrice ?? listing.unitPrice, currency: currency ?? listing.currency, updatedAt: "2026-12-16T12:01:00.000Z" });
        return { rows: [row(listing)] };
      }
      if (sql.startsWith("SELECT") && sql.includes("l.id = $1")) {
        const [listingId, shopId, actorId] = values;
        const listing = listings.get(listingId);
        const shop = shops.get(shopId);
        return { rows: listing?.shopId === shopId && shop?.ownerUserId === actorId ? [row(listing)] : [] };
      }
      if (sql.startsWith("SELECT") && sql.includes("FROM shops AS s LEFT JOIN listings AS l")) {
        const [shopId, actorId, , , status] = values;
        const shop = shops.get(shopId);
        if (shop?.ownerUserId !== actorId) return { rows: [] };
        const data = [...listings.values()].filter((listing) =>
          listing.shopId === shopId &&
          (status ? listing.status === status : listing.status !== "removed"),
        );
        return { rows: data.length ? data.map(row) : [{ id: null }] };
      }
      throw new Error(`Unexpected SQL: ${sql}`);
    },
    listings,
  };
}

test("catalogue operations scope listings to the verified shop owner", async () => {
  const database = createDatabase();
  const catalogue = createCatalogueService({ database });
  const owner = { userId: SELLER_A, roles: ["seller"] };
  const otherSeller = { userId: SELLER_B, roles: ["seller"] };
  const body = { slug: "apple-crate", title: "Apple Crate", description: "Fresh local apples", unitPrice: "12.50", currency: "NGN" };

  const listing = await catalogue.createListing({ actor: owner, params: { shopId: SHOP_A }, body });
  assert.equal(listing.shopId, SHOP_A);
  assert.equal(database.listings.get(listing.id).shopId, SHOP_A);
  assert.deepEqual(await catalogue.listSellerListings({ actor: owner, params: { shopId: SHOP_A } }), { data: [listing], page: { pageSize: 20 } });
  assert.deepEqual(await catalogue.getSellerListing({ actor: owner, params: { shopId: SHOP_A, listingId: listing.id } }), listing);
  assert.equal((await catalogue.updateListing({ actor: owner, params: { shopId: SHOP_A, listingId: listing.id }, body: { title: "Orchard Apple Crate" } })).title, "Orchard Apple Crate");

  for (const operation of [
    () => catalogue.createListing({ actor: otherSeller, params: { shopId: SHOP_A }, body: { ...body, slug: "stolen" } }),
    () => catalogue.getSellerListing({ actor: otherSeller, params: { shopId: SHOP_A, listingId: listing.id } }),
    () => catalogue.updateListing({ actor: otherSeller, params: { shopId: SHOP_A, listingId: listing.id }, body: { title: "Hijacked" } }),
    () => catalogue.updateListing({ actor: owner, params: { shopId: SHOP_B, listingId: listing.id }, body: { title: "Wrong route shop" } }),
    () => catalogue.archiveListing({ actor: otherSeller, params: { shopId: SHOP_A, listingId: listing.id } }),
    () => catalogue.archiveListing({ actor: owner, params: { shopId: SHOP_B, listingId: listing.id } }),
  ]) await assert.rejects(operation, { code: "NOT_FOUND" });
  assert.equal(database.listings.get(listing.id).title, "Orchard Apple Crate");

  await catalogue.archiveListing({ actor: owner, params: { shopId: SHOP_A, listingId: listing.id } });
  assert.equal(database.listings.get(listing.id).status, "removed");
  assert.deepEqual(await catalogue.listSellerListings({ actor: owner, params: { shopId: SHOP_A } }), {
    data: [],
    page: { pageSize: 20 },
  });
  assert.deepEqual(
    (await catalogue.listSellerListings({
      actor: owner,
      params: { shopId: SHOP_A },
      query: { status: "removed" },
    })).data.map(({ id }) => id),
    [listing.id],
  );
  await catalogue.archiveListing({ actor: owner, params: { shopId: SHOP_A, listingId: listing.id } });
  assert.equal(database.listings.get(listing.id).status, "removed");
});

test("catalogue rejects impossible cursor dates before querying", async () => {
  const database = createDatabase();
  const catalogue = createCatalogueService({ database });
  const actor = { userId: SELLER_A, roles: ["seller"] };
  const listing = await catalogue.createListing({ actor, params: { shopId: SHOP_A }, body: { slug: "bananas", title: "Bananas", description: "Ripe", unitPrice: "10", currency: "NGN" } });
  for (const createdAt of ["2026-02-30T00:00:00.000000Z", "0000-01-01T00:00:00.000000Z"]) {
    const invalid = Buffer.from(JSON.stringify({ createdAt, id: listing.id })).toString("base64url");
    await assert.rejects(() => catalogue.listSellerListings({ actor, params: { shopId: SHOP_A }, query: { cursor: invalid } }), (error) => {
      assert.equal(error.status, 400);
      assert.equal(error.code, "INVALID_REQUEST");
      return true;
    });
  }
  const valid = Buffer.from(JSON.stringify({
    createdAt: "2026-12-16T00:00:00.000100Z",
    id: listing.id,
    shopId: SHOP_A,
    status: null,
    pageSize: 1,
  })).toString("base64url");
  const page = await catalogue.listSellerListings({ actor, params: { shopId: SHOP_A }, query: { pageSize: "1", cursor: valid } });
  assert.deepEqual(page.data.map((row) => row.id), [listing.id]);
  assert.equal(page.page.pageSize, 1);
  const mismatchedScope = Buffer.from(JSON.stringify({
    createdAt: "2026-12-16T00:00:00.000100Z",
    id: listing.id,
    shopId: SHOP_B,
    status: null,
    pageSize: 1,
  })).toString("base64url");
  await assert.rejects(
    () => catalogue.listSellerListings({
      actor,
      params: { shopId: SHOP_A },
      query: { pageSize: "1", cursor: mismatchedScope },
    }),
    { status: 400, code: "INVALID_REQUEST" },
  );
});

test("seller catalogue pages use bounded stable cursors scoped to shop and filters", async () => {
  const rows = [
    { id: "30000000-0000-4000-8000-000000000001", shopId: SHOP_A, title: "First", cursorCreatedAt: "2026-12-16T00:00:00.000001Z" },
    { id: "30000000-0000-4000-8000-000000000002", shopId: SHOP_A, title: "Second", cursorCreatedAt: "2026-12-16T00:00:00.000001Z" },
    { id: "30000000-0000-4000-8000-000000000003", shopId: SHOP_A, title: "Third", cursorCreatedAt: "2026-12-16T00:00:00.000002Z" },
  ];
  const queries = [];
  const database = {
    async query(statement, values) {
      queries.push({ statement, values });
      return { rows: queries.length === 1 ? rows.slice(0, 3) : rows.slice(2) };
    },
  };
  const catalogue = createCatalogueService({ database });
  const actor = { userId: SELLER_A, roles: ["seller"] };
  const firstPage = await catalogue.listSellerListings({
    actor,
    params: { shopId: SHOP_A },
    query: { pageSize: "2", status: "published" },
  });
  assert.deepEqual(firstPage.data.map(({ id }) => id), rows.slice(0, 2).map(({ id }) => id));
  assert.equal(firstPage.page.pageSize, 2);
  assert.ok(firstPage.page.nextCursor);
  const cursorData = JSON.parse(Buffer.from(firstPage.page.nextCursor, "base64url").toString("utf8"));
  assert.deepEqual(cursorData, {
    createdAt: rows[1].cursorCreatedAt,
    id: rows[1].id,
    shopId: SHOP_A,
    status: "published",
    pageSize: 2,
  });
  assert.match(queries[0].statement, /s\.owner_user_id = \$2/);
  assert.match(queries[0].statement, /ORDER BY l\.created_at, l\.id/);
  assert.deepEqual(queries[0].values, [SHOP_A, SELLER_A, null, null, "published", 3]);

  const secondPage = await catalogue.listSellerListings({
    actor,
    params: { shopId: SHOP_A },
    query: { pageSize: "2", status: "published", cursor: firstPage.page.nextCursor },
  });
  assert.deepEqual(secondPage.data.map(({ id }) => id), [rows[2].id]);
  assert.equal(secondPage.page.pageSize, 2);
  assert.equal(secondPage.page.nextCursor, undefined);
  assert.equal(queries[1].values[2], rows[1].cursorCreatedAt);
  assert.equal(queries[1].values[3], rows[1].id);

  for (const query of [
    { pageSize: "0" },
    { pageSize: "101" },
    { pageSize: "1.5" },
    { status: "not-a-status" },
    { shopId: SHOP_B },
  ]) {
    await assert.rejects(
      () => catalogue.listSellerListings({ actor, params: { shopId: SHOP_A }, query }),
      { status: 400, code: "INVALID_REQUEST" },
    );
  }
  await assert.rejects(
    () => catalogue.listSellerListings({
      actor,
      params: { shopId: SHOP_A },
      query: { pageSize: "1", status: "published", cursor: firstPage.page.nextCursor },
    }),
    { status: 400, code: "INVALID_REQUEST" },
  );
  assert.equal(queries.length, 2);
  await assert.rejects(
    () => catalogue.listSellerListings({
      actor,
      params: { shopId: SHOP_A },
      query: {
        pageSize: "2",
        status: "published",
        cursor: `${firstPage.page.nextCursor}!`,
      },
    }),
    { status: 400, code: "INVALID_REQUEST" },
  );
  assert.equal(queries.length, 2);
});

test("catalogue validates input before persistence and maps listing conflicts", async () => {
  const database = createDatabase();
  const catalogue = createCatalogueService({ database });
  const actor = { userId: SELLER_A, roles: ["seller"] };
  const requiredBody = { slug: "valid-slug", title: "Invalid", description: "x", unitPrice: "1", currency: "NGN" };
  for (const body of [
    { slug: "missing-title", description: "", unitPrice: "1", currency: "NGN" },
    { ...requiredBody, slug: "bad slug" },
    { ...requiredBody, title: "" },
    { ...requiredBody, title: "   " },
    { ...requiredBody, title: "Bad\u0000Title" },
    { ...requiredBody, title: "x".repeat(141) },
    { ...requiredBody, title: `${"x".repeat(140)} ` },
    { ...requiredBody, title: "\tValid title" },
    { ...requiredBody, title: "Valid\nTitle" },
    { ...requiredBody, description: "Bad\u0000Description" },
    { ...requiredBody, description: "Bad\u000bDescription" },
    { ...requiredBody, status: "published" },
    { ...requiredBody, unitPrice: "10000000000.00" },
    { ...requiredBody, currency: "ngn" },
    { ...requiredBody, shopId: SHOP_B },
  ]) {
    await assert.rejects(
      () => catalogue.createListing({ actor, params: { shopId: SHOP_A }, body }),
      { code: "VALIDATION_FAILED" },
    );
  }
  assert.equal(database.listings.size, 0);
  const unicodeDescription = "🍎".repeat(5000);
  await catalogue.createListing({
    actor,
    params: { shopId: SHOP_A },
    body: { slug: "whitespace-description", title: "  Trimmed title  ", description: "Line one\nLine\t two", unitPrice: "1", currency: "NGN" },
  });
  assert.equal(database.listings.get([...database.listings.keys()][0]).title, "Trimmed title");
  const maximumTitleListing = await catalogue.createListing({
    actor,
    params: { shopId: SHOP_A },
    body: { slug: "maximum-title", title: "🍎".repeat(140), description: "", unitPrice: "1", currency: "NGN" },
  });
  assert.equal([...maximumTitleListing.title].length, 140);
  const unicodeListing = await catalogue.createListing({ actor, params: { shopId: SHOP_A }, body: { slug: "unicode-apples", title: "Unicode apples", description: unicodeDescription, unitPrice: "1", currency: "NGN" } });
  assert.equal(unicodeListing.description, unicodeDescription);
  const maxPriceListing = await catalogue.createListing({ actor, params: { shopId: SHOP_A }, body: { slug: "maximum-price", title: "Maximum Price", description: "", unitPrice: "9999999999.99", currency: "NGN" } });
  assert.equal(maxPriceListing.unitPrice, "9999999999.99");
  await assert.rejects(() => catalogue.createListing({ actor, params: { shopId: SHOP_A }, body: { slug: "above-maximum-price", title: "Above Maximum", description: "", unitPrice: "10000000000.00", currency: "NGN" } }), { code: "VALIDATION_FAILED" });
  await assert.rejects(() => catalogue.createListing({ actor, params: { shopId: SHOP_A }, body: { slug: "too-long-description", title: "Too long", description: `${unicodeDescription}🍎`, unitPrice: "1", currency: "NGN" } }), { code: "VALIDATION_FAILED" });
  assert.equal(database.listings.size, 4);
  const body = { slug: "bananas", title: "Bananas", description: "Ripe", unitPrice: "10", currency: "NGN" };
  const listing = await catalogue.createListing({ actor, params: { shopId: SHOP_A }, body });
  await assert.rejects(
    () => catalogue.updateListing({
      actor,
      params: { shopId: SHOP_A, listingId: listing.id },
      body: { status: "removed" },
    }),
    { code: "VALIDATION_FAILED" },
  );
  await assert.rejects(
    () => catalogue.updateListing({
      actor,
      params: { shopId: SHOP_A, listingId: listing.id },
      body: { description: "Bad\u0000Description" },
    }),
    { code: "VALIDATION_FAILED" },
  );
  assert.equal(database.listings.get(listing.id).status, "draft");
  await assert.rejects(() => catalogue.createListing({ actor, params: { shopId: SHOP_A }, body }), { code: "LISTING_SLUG_UNAVAILABLE" });
});

test("catalogue translates known database constraint and concurrency failures", async () => {
  const actor = { userId: SELLER_A, roles: ["seller"] };
  const body = { slug: "valid-slug", title: "Valid title", description: "", unitPrice: "1", currency: "NGN" };
  const failures = [
    {
      code: "23514",
      constraint: "listings_title_length",
      status: 422,
      responseCode: "VALIDATION_FAILED",
      fieldCode: "INVALID_TITLE",
      fieldPointer: "/title",
    },
    {
      code: "22003",
      table: "listings",
      column: "unit_price",
      status: 422,
      responseCode: "VALIDATION_FAILED",
      fieldCode: "INVALID_UNIT_PRICE",
      fieldPointer: "/unitPrice",
    },
    {
      code: "22001",
      table: "listings",
      column: "description",
      status: 422,
      responseCode: "VALIDATION_FAILED",
      fieldCode: "INVALID_DESCRIPTION",
      fieldPointer: "/description",
    },
    {
      code: "23503",
      constraint: "listings_shop_fk",
      status: 404,
      responseCode: "NOT_FOUND",
    },
    {
      code: "40P01",
      constraint: undefined,
      status: 409,
      responseCode: "RESOURCE_CONFLICT",
    },
  ];

  for (const failure of failures) {
    const databaseError = new Error("private SQL and constraint details");
    databaseError.code = failure.code;
    if (failure.constraint) databaseError.constraint = failure.constraint;
    if (failure.table) databaseError.table = failure.table;
    if (failure.column) databaseError.column = failure.column;
    const catalogue = createCatalogueService({
      database: { async query() { throw databaseError; } },
    });
    await assert.rejects(
      () => catalogue.createListing({ actor, params: { shopId: SHOP_A }, body }),
      (error) => {
        assert.equal(error.status, failure.status);
        assert.equal(error.code, failure.responseCode);
        assert.equal(error.databaseErrorCode, failure.code);
        assert.equal(error.message.includes("private SQL"), false);
        assert.equal(error.constraint, undefined);
        if (failure.fieldCode) {
          assert.equal(error.errors[0].code, failure.fieldCode);
          assert.equal(error.errors[0].pointer, failure.fieldPointer);
        }
        return true;
      },
    );
  }
});

test("catalogue HTTP boundary authenticates, validates, and hides foreign seller listings", async () => {
  const database = createDatabase();
  const defaults = createModuleServices({ database, authTokenSecret: TOKEN_SECRET });
  const actors = new Map([
    [SELLER_A, { userId: SELLER_A, roles: ["seller"] }],
    [SELLER_B, { userId: SELLER_B, roles: ["seller"] }],
    ["10000000-0000-4000-8000-000000000001", { userId: "10000000-0000-4000-8000-000000000001", roles: ["customer"] }],
  ]);
  const server = createApplication({
    config: loadConfig({ APP_ENV: "test", AUTH_TOKEN_SECRET: TOKEN_SECRET }),
    modules: { ...defaults, identity: { ...defaults.identity, async getAuthenticatedActor({ userId }) { return actors.get(userId) ?? null; } } },
    logger: { info() {}, warn() {}, error() {} },
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const baseUrl = `http://127.0.0.1:${server.address().port}`;
  const listingsUrl = `${baseUrl}/v1/seller/shops/${SHOP_A}/listings`;
  const headers = (actor, contentType = "application/json") => ({ authorization: `Bearer ${createToken(actor)}`, "content-type": contentType });
  try {
    assert.equal((await fetch(listingsUrl)).status, 401);
    const ownedEmptyShop = await fetch(listingsUrl, { headers: headers(SELLER_A) });
    assert.equal(ownedEmptyShop.status, 200);
    assert.deepEqual((await ownedEmptyShop.json()).data, []);
    const foreignShopPage = await fetch(`${baseUrl}/v1/seller/shops/${SHOP_B}/listings`, { headers: headers(SELLER_A) });
    const missingShopPage = await fetch(`${baseUrl}/v1/seller/shops/${SHOP_MISSING}/listings`, { headers: headers(SELLER_A) });
    assert.equal(foreignShopPage.status, 404);
    assert.equal(missingShopPage.status, 404);
    const foreignProblem = await foreignShopPage.json();
    assert.equal(foreignProblem.code, "NOT_FOUND");
    assert.deepEqual(await missingShopPage.json(), foreignProblem);
    assert.equal((await fetch(listingsUrl, { method: "POST", headers: headers("10000000-0000-4000-8000-000000000001"), body: JSON.stringify({}) })).status, 403);
    const malformed = await fetch(listingsUrl, { method: "POST", headers: headers(SELLER_A), body: "{" });
    assert.equal(malformed.status, 400);
    assert.equal((await malformed.json()).code, "INVALID_REQUEST");
    const wrongShop = await fetch(`${baseUrl}/v1/seller/shops/${SHOP_B}/listings`, {
      method: "POST",
      headers: headers(SELLER_A),
      body: JSON.stringify({ slug: "wrong-shop", title: "Wrong Shop", description: "", unitPrice: "1", currency: "NGN" }),
    });
    assert.equal(wrongShop.status, 404);
    const forgedShop = await fetch(listingsUrl, {
      method: "POST",
      headers: headers(SELLER_A),
      body: JSON.stringify({ slug: "forged-shop", title: "Forged Shop", description: "", unitPrice: "1", currency: "NGN", shopId: SHOP_B }),
    });
    assert.equal(forgedShop.status, 422);
    for (const body of [
      { slug: "missing-title", description: "", unitPrice: "1", currency: "NGN" },
      { slug: "bad slug", title: "Invalid", description: "", unitPrice: "1", currency: "NGN" },
      { slug: "title-over-limit-after-trim", title: `${"x".repeat(140)} `, description: "", unitPrice: "1", currency: "NGN" },
      { slug: "title-control-character", title: "\tValid title", description: "", unitPrice: "1", currency: "NGN" },
      { slug: "unsupported-status", title: "Invalid", description: "", unitPrice: "1", currency: "NGN", status: "published" },
      { slug: "high-price", title: "Invalid", description: "", unitPrice: "10000000000.00", currency: "NGN" },
    ]) {
      const invalid = await fetch(listingsUrl, {
        method: "POST",
        headers: headers(SELLER_A),
        body: JSON.stringify(body),
      });
      assert.equal(invalid.status, 422);
      assert.equal((await invalid.json()).code, "VALIDATION_FAILED");
    }
    assert.equal(database.listings.size, 0);
    const created = await fetch(`${listingsUrl}?shopId=${SHOP_B}`, {
      method: "POST", headers: headers(SELLER_A),
      body: JSON.stringify({ slug: "http-apples", title: "HTTP Apples", description: "Fresh", unitPrice: "12.50", currency: "NGN" }),
    });
    assert.equal(created.status, 201);
    const listing = await created.json();
    assert.equal(listing.shopId, SHOP_A);
    const publicationUrl = `${listingsUrl}/${listing.id}/publication`;
    const publish = await fetch(publicationUrl, {
      method: "POST",
      headers: headers(SELLER_A),
      body: JSON.stringify({ action: "publish" }),
    });
    assert.equal(publish.status, 200);
    assert.equal((await publish.json()).status, "published");
    const pause = await fetch(publicationUrl, {
      method: "POST",
      headers: headers(SELLER_A),
      body: JSON.stringify({ action: "pause" }),
    });
    assert.equal(pause.status, 200);
    assert.equal((await pause.json()).status, "paused");
    const invalidPublication = await fetch(publicationUrl, {
      method: "POST",
      headers: headers(SELLER_A),
      body: JSON.stringify({ action: "pause" }),
    });
    assert.equal(invalidPublication.status, 409);
    assert.equal((await invalidPublication.json()).code, "LISTING_STATE_CONFLICT");
    const duplicateCreate = await fetch(listingsUrl, {
      method: "POST",
      headers: headers(SELLER_A),
      body: JSON.stringify({ slug: "http-apples", title: "Duplicate apples", description: "", unitPrice: "12.50", currency: "NGN" }),
    });
    assert.equal(duplicateCreate.status, 409);
    assert.deepEqual(await duplicateCreate.json(), {
      type: "about:blank",
      title: "Listing slug unavailable",
      status: 409,
      code: "LISTING_SLUG_UNAVAILABLE",
    });
    const secondCreate = await fetch(listingsUrl, {
      method: "POST",
      headers: headers(SELLER_A),
      body: JSON.stringify({ slug: "http-bananas", title: "HTTP Bananas", description: "", unitPrice: "8", currency: "NGN" }),
    });
    assert.equal(secondCreate.status, 201);
    const secondListing = await secondCreate.json();
    const duplicateUpdate = await fetch(`${listingsUrl}/${listing.id}`, {
      method: "PATCH",
      headers: headers(SELLER_A, "application/merge-patch+json"),
      body: JSON.stringify({ slug: secondListing.slug }),
    });
    assert.equal(duplicateUpdate.status, 409);
    assert.equal((await duplicateUpdate.json()).code, "LISTING_SLUG_UNAVAILABLE");
    const foreignListingResponse = await fetch(`${baseUrl}/v1/seller/shops/${SHOP_B}/listings`, {
      method: "POST",
      headers: headers(SELLER_B),
      body: JSON.stringify({ slug: "foreign-apples", title: "Foreign Apples", description: "", unitPrice: "2", currency: "NGN" }),
    });
    assert.equal(foreignListingResponse.status, 201);
    const foreignListing = await foreignListingResponse.json();
    const foreignShopWithListings = await fetch(`${baseUrl}/v1/seller/shops/${SHOP_B}/listings`, { headers: headers(SELLER_A) });
    assert.equal(foreignShopWithListings.status, 404);
    assert.deepEqual(await foreignShopWithListings.json(), foreignProblem);
    const foreignShopQuery = await fetch(`${listingsUrl}?shopId=${SHOP_B}`, { headers: headers(SELLER_A) });
    assert.equal(foreignShopQuery.status, 400);
    assert.equal((await foreignShopQuery.json()).code, "INVALID_REQUEST");
    const duplicatePageSize = await fetch(`${listingsUrl}?pageSize=1&pageSize=2`, { headers: headers(SELLER_A) });
    assert.equal(duplicatePageSize.status, 400);
    assert.equal((await duplicatePageSize.json()).code, "INVALID_REQUEST");
    assert.equal(database.listings.get(foreignListing.id).shopId, SHOP_B);
    assert.equal((await fetch(`${listingsUrl}/${listing.id}`, { headers: headers(SELLER_A) })).status, 200);
    const updated = await fetch(`${listingsUrl}/${listing.id}`, {
      method: "PATCH",
      headers: headers(SELLER_A, "application/merge-patch+json"),
      body: JSON.stringify({ title: "Updated HTTP Apples" }),
    });
    assert.equal(updated.status, 200);
    assert.equal((await updated.json()).title, "Updated HTTP Apples");
    const invalidUpdate = await fetch(`${listingsUrl}/${listing.id}`, {
      method: "PATCH",
      headers: headers(SELLER_A, "application/merge-patch+json"),
      body: JSON.stringify({ status: "removed" }),
    });
    assert.equal(invalidUpdate.status, 422);
    assert.equal((await invalidUpdate.json()).code, "VALIDATION_FAILED");
    assert.equal(database.listings.get(listing.id).title, "Updated HTTP Apples");
    assert.equal(database.listings.get(listing.id).status, "paused");
    for (const request of [
      () => fetch(`${listingsUrl}/${listing.id}`, { headers: headers(SELLER_B) }),
      () => fetch(`${listingsUrl}/${listing.id}`, { method: "PATCH", headers: headers(SELLER_B, "application/merge-patch+json"), body: JSON.stringify({ title: "Hijacked" }) }),
      () => fetch(`${listingsUrl}/${listing.id}`, { method: "DELETE", headers: headers(SELLER_B) }),
    ]) {
      const response = await request();
      assert.equal(response.status, 404);
      assert.equal((await response.json()).code, "NOT_FOUND");
    }
    assert.equal(database.listings.get(listing.id).title, "Updated HTTP Apples");
    const archived = await fetch(`${listingsUrl}/${listing.id}`, {
      method: "DELETE",
      headers: headers(SELLER_A),
    });
    assert.equal(archived.status, 204);
    assert.equal(await archived.text(), "");
    assert.equal(database.listings.get(listing.id).status, "removed");
    assert.deepEqual(
      (await (await fetch(listingsUrl, { headers: headers(SELLER_A) })).json()).data.map(({ id }) => id),
      [secondListing.id],
    );
    const removedListings = await fetch(`${listingsUrl}?status=removed`, {
      headers: headers(SELLER_A),
    });
    assert.deepEqual(
      (await removedListings.json()).data.map(({ id }) => id),
      [listing.id],
    );
    const repeatedArchive = await fetch(`${listingsUrl}/${listing.id}`, {
      method: "DELETE",
      headers: headers(SELLER_A),
    });
    assert.equal(repeatedArchive.status, 204);
    const invalidStatus = await fetch(`${listingsUrl}?status=invalid`, {
      headers: headers(SELLER_A),
    });
    assert.equal(invalidStatus.status, 400);
    assert.equal((await invalidStatus.json()).code, "INVALID_REQUEST");
  } finally {
    await new Promise((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
  }
});

test("listing publication actions enforce lifecycle transitions", async () => {
  const database = createDatabase();
  const catalogue = createCatalogueService({ database });
  const actor = { userId: SELLER_A, roles: ["seller"] };
  const listing = await catalogue.createListing({
    actor,
    params: { shopId: SHOP_A },
    body: { slug: "publication-listing", title: "Publication listing", description: "", unitPrice: "5", currency: "NGN" },
  });

  await assert.rejects(
    () => catalogue.setPublication({
      actor,
      params: { shopId: SHOP_A, listingId: listing.id },
      body: { action: "pause" },
    }),
    { code: "LISTING_STATE_CONFLICT" },
  );
  const published = await catalogue.setPublication({
    actor,
    params: { shopId: SHOP_A, listingId: listing.id },
    body: { action: "publish" },
  });
  assert.equal(published.status, "published");
  const paused = await catalogue.setPublication({
    actor,
    params: { shopId: SHOP_A, listingId: listing.id },
    body: { action: "pause" },
  });
  assert.equal(paused.status, "paused");
  await assert.rejects(
    () => catalogue.setPublication({
      actor,
      params: { shopId: SHOP_A, listingId: listing.id },
      body: { action: "pause" },
    }),
    { code: "LISTING_STATE_CONFLICT" },
  );
  await assert.rejects(
    () => catalogue.setPublication({
      actor,
      params: { shopId: SHOP_A, listingId: listing.id },
      body: { action: "publish", unexpected: true },
    }),
    { code: "VALIDATION_FAILED" },
  );
});
