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
      if (sql.startsWith("SELECT") && sql.includes("l.shop_id = $1")) {
        const [shopId, actorId] = values;
        return { rows: shops.get(shopId)?.ownerUserId === actorId ? [...listings.values()].filter((listing) => listing.shopId === shopId).map(row) : [] };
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
  ]) await assert.rejects(operation, { code: "NOT_FOUND" });
  assert.equal(database.listings.get(listing.id).title, "Orchard Apple Crate");
});

test("catalogue rejects impossible cursor dates before querying", async () => {
  const database = createDatabase();
  const catalogue = createCatalogueService({ database });
  const actor = { userId: SELLER_A, roles: ["seller"] };
  const listing = await catalogue.createListing({ actor, params: { shopId: SHOP_A }, body: { slug: "bananas", title: "Bananas", description: "Ripe", unitPrice: "10", currency: "NGN" } });
  for (const createdAt of ["2026-02-30T00:00:00.000000Z", "0000-01-01T00:00:00.000000Z"]) {
    const invalid = Buffer.from(JSON.stringify({ createdAt, id: listing.id })).toString("base64url");
    await assert.rejects(() => catalogue.listSellerListings({ actor, params: { shopId: SHOP_A }, query: { cursor: invalid } }), (error) => {
      assert.equal(error.status, 422);
      assert.equal(error.code, "VALIDATION_FAILED");
      assert.deepEqual(error.errors, [{ code: "INVALID_PAGE_CONTROL", message: "Cursor is invalid.", pointer: "/query/cursor" }]);
      return true;
    });
  }
  const valid = Buffer.from(JSON.stringify({ createdAt: "2026-12-16T00:00:00.000100Z", id: listing.id })).toString("base64url");
  const page = await catalogue.listSellerListings({ actor, params: { shopId: SHOP_A }, query: { pageSize: "1", cursor: valid } });
  assert.deepEqual(page.data.map((row) => row.id), [listing.id]);
  assert.equal(page.page.pageSize, 1);
});

test("catalogue validates input before persistence and maps listing conflicts", async () => {
  const database = createDatabase();
  const catalogue = createCatalogueService({ database });
  const actor = { userId: SELLER_A, roles: ["seller"] };
  await assert.rejects(() => catalogue.createListing({ actor, params: { shopId: SHOP_A }, body: { slug: "Bad Slug", title: "", description: "x", unitPrice: "-1", currency: "ngn", shopId: SHOP_B } }), { code: "VALIDATION_FAILED" });
  assert.equal(database.listings.size, 0);
  const unicodeDescription = "🍎".repeat(5000);
  const unicodeListing = await catalogue.createListing({ actor, params: { shopId: SHOP_A }, body: { slug: "unicode-apples", title: "Unicode apples", description: unicodeDescription, unitPrice: "1", currency: "NGN" } });
  assert.equal(unicodeListing.description, unicodeDescription);
  const maxPriceListing = await catalogue.createListing({ actor, params: { shopId: SHOP_A }, body: { slug: "maximum-price", title: "Maximum Price", description: "", unitPrice: "9999999999.99", currency: "NGN" } });
  assert.equal(maxPriceListing.unitPrice, "9999999999.99");
  await assert.rejects(() => catalogue.createListing({ actor, params: { shopId: SHOP_A }, body: { slug: "above-maximum-price", title: "Above Maximum", description: "", unitPrice: "10000000000.00", currency: "NGN" } }), { code: "VALIDATION_FAILED" });
  await assert.rejects(() => catalogue.createListing({ actor, params: { shopId: SHOP_A }, body: { slug: "too-long-description", title: "Too long", description: `${unicodeDescription}🍎`, unitPrice: "1", currency: "NGN" } }), { code: "VALIDATION_FAILED" });
  assert.equal(database.listings.size, 2);
  const body = { slug: "bananas", title: "Bananas", description: "Ripe", unitPrice: "10", currency: "NGN" };
  await catalogue.createListing({ actor, params: { shopId: SHOP_A }, body });
  await assert.rejects(() => catalogue.createListing({ actor, params: { shopId: SHOP_A }, body }), { code: "LISTING_SLUG_UNAVAILABLE" });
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
    assert.equal((await fetch(listingsUrl, { method: "POST", headers: headers("10000000-0000-4000-8000-000000000001"), body: JSON.stringify({}) })).status, 403);
    const malformed = await fetch(listingsUrl, { method: "POST", headers: headers(SELLER_A), body: "{" });
    assert.equal(malformed.status, 400);
    assert.equal((await malformed.json()).code, "INVALID_REQUEST");
    const created = await fetch(listingsUrl, {
      method: "POST", headers: headers(SELLER_A),
      body: JSON.stringify({ slug: "http-apples", title: "HTTP Apples", description: "Fresh", unitPrice: "12.50", currency: "NGN" }),
    });
    assert.equal(created.status, 201);
    const listing = await created.json();
    assert.equal((await fetch(`${listingsUrl}/${listing.id}`, { headers: headers(SELLER_A) })).status, 200);
    for (const request of [
      () => fetch(`${listingsUrl}/${listing.id}`, { headers: headers(SELLER_B) }),
      () => fetch(`${listingsUrl}/${listing.id}`, { method: "PATCH", headers: headers(SELLER_B, "application/merge-patch+json"), body: JSON.stringify({ title: "Hijacked" }) }),
    ]) {
      const response = await request();
      assert.equal(response.status, 404);
      assert.equal((await response.json()).code, "NOT_FOUND");
    }
    assert.equal(database.listings.get(listing.id).title, "HTTP Apples");
  } finally {
    await new Promise((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
  }
});
