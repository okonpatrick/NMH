import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { registerRoutes } from "../src/http/routes.js";

const serviceProxy = new Proxy({}, {
  get: (_target, property) => property,
});

const modules = {
  identity: serviceProxy,
  shops: serviceProxy,
  catalogue: serviceProxy,
  inventory: serviceProxy,
  orders: serviceProxy,
  notifications: serviceProxy,
};

function openApiOperations(document) {
  const operations = new Set();
  let path;
  for (const line of document.split(/\r?\n/)) {
    const pathMatch = /^  (\/[^:]+):\s*$/.exec(line);
    if (pathMatch) {
      path = pathMatch[1];
      continue;
    }
    const methodMatch = /^    (get|post|patch|delete|put):\s*$/.exec(line);
    if (path && methodMatch) operations.add(`${methodMatch[1].toUpperCase()} ${path}`);
  }
  return operations;
}

test("implemented HTTP routes are represented in the OpenAPI contract", async () => {
  const document = await readFile(new URL("../docs/api/openapi.yaml", import.meta.url), "utf8");
  const contractOperations = openApiOperations(document);
  const routes = registerRoutes(modules);
  const implemented = [
    ["POST", "/v1/identity/register", "register"],
    ["POST", "/v1/identity/sign-in", "signIn"],
    ["GET", "/v1/me", "getCurrentUser"],
    ["POST", "/v1/seller/shop-applications", "applyForShop"],
    ["GET", "/v1/seller/shops", "listMyShops"],
    ["POST", "/v1/seller/shops", "createShop"],
    ["GET", "/v1/seller/shops/{shopId}", "getMyShop"],
    ["PATCH", "/v1/seller/shops/{shopId}", "updateMyShop"],
    ["GET", "/v1/admin/shop-applications/{applicationId}", "reviewApplication"],
    ["POST", "/v1/admin/shop-applications/{applicationId}/decision", "decideApplication"],
    ["GET", "/v1/seller/shops/{shopId}/listings", "listSellerListings"],
    ["POST", "/v1/seller/shops/{shopId}/listings", "createListing"],
    ["GET", "/v1/seller/shops/{shopId}/listings/{listingId}", "getSellerListing"],
    ["PATCH", "/v1/seller/shops/{shopId}/listings/{listingId}", "updateListing"],
    ["DELETE", "/v1/seller/shops/{shopId}/listings/{listingId}", "archiveListing"],
    ["POST", "/v1/seller/shops/{shopId}/listings/{listingId}/publication", "setPublication"],
  ];

  for (const [method, path, operation] of implemented) {
    assert.ok(routes.some((route) => route.method === method && route.operation === operation),
      `registered route missing: ${method} ${operation}`);
    assert.ok(contractOperations.has(`${method} ${path}`),
      `OpenAPI operation missing: ${method} ${path}`);
  }

  assert.match(document, /\/v1\/seller\/shops\/\{shopId\}\/listings:\s*\n[\s\S]*?name: pageSize/);
  assert.match(document, /action:\s*\{type: string, enum: \[publish, pause\]\}/);
  assert.match(document, /SellerListingPage/);
  const titlePatterns = document.match(
    /title: \{type: string, minLength: 1, maxLength: 140, pattern: '[^']+', description:[^}]*Blank and control-character titles are rejected\.\}/g,
  ) ?? [];
  assert.equal(titlePatterns.length, 2);
  assert.equal(
    (document.match(/length is measured on the supplied string in Unicode code points/g) ?? []).length,
    2,
  );
  assert.equal(
    (document.match(/null and other rejected control characters are prohibited/g) ?? []).length,
    2,
  );
  assert.ok(document.includes("Blank and control-character titles are rejected"));
});
