import assert from "node:assert/strict";
import { test } from "node:test";
import { createCatalogueService } from "../src/modules/catalogue/index.js";

const SELLER_A = "10000000-0000-4000-8000-000000000002";
const SELLER_B = "10000000-0000-4000-8000-000000000003";
const SHOP_A = "20000000-0000-4000-8000-000000000001";
const SHOP_B = "20000000-0000-4000-8000-000000000002";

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
  const body = { slug: "bananas", title: "Bananas", description: "Ripe", unitPrice: "10", currency: "NGN" };
  await catalogue.createListing({ actor, params: { shopId: SHOP_A }, body });
  await assert.rejects(() => catalogue.createListing({ actor, params: { shopId: SHOP_A }, body }), { code: "LISTING_SLUG_UNAVAILABLE" });
});
