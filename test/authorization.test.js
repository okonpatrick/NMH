import assert from "node:assert/strict";
import { test } from "node:test";
import { hasAnyRole } from "../src/http/authorization.js";
import { createCatalogueService } from "../src/modules/catalogue/index.js";
import { readProvisioningInput } from "../scripts/grant-local-role.js";

const customer = { roles: ["customer"] };
const seller = { roles: ["seller"] };
const administrator = { roles: ["administrator"] };

test("role capability policy permits only explicitly granted roles", () => {
  const cases = [
    [customer, ["customer"], true],
    [customer, ["seller"], false],
    [customer, ["administrator"], false],
    [seller, ["seller"], true],
    [seller, ["customer"], false],
    [seller, ["administrator"], false],
    [administrator, ["administrator"], true],
    [administrator, ["seller"], false],
    [administrator, ["customer"], false],
    [seller, ["customer", "seller"], true],
  ];
  for (const [actor, allowedRoles, expected] of cases) {
    assert.equal(hasAnyRole(actor, allowedRoles), expected);
  }
});

test("role policy defaults only public routes to allow", () => {
  assert.equal(hasAnyRole(customer, []), true);
  assert.equal(hasAnyRole(customer, undefined), false);
  assert.equal(hasAnyRole({ roles: [] }, ["seller"]), false);
});

test("listing ownership decision requires both seller role and matching shop scope", async () => {
  const shopId = "20000000-0000-4000-8000-000000000001";
  const listingId = "30000000-0000-4000-8000-000000000001";
  const owner = { userId: "10000000-0000-4000-8000-000000000001", roles: ["seller"] };
  const otherSeller = { userId: "10000000-0000-4000-8000-000000000002", roles: ["seller"] };
  const calls = [];
  const catalogue = createCatalogueService({
    database: {
      async query(_sql, values) {
        calls.push(values);
        return { rows: values[2] === owner.userId ? [{ id: listingId, shopId, title: "Owned listing" }] : [] };
      },
    },
  });
  assert.equal(
    (await catalogue.getSellerListing({ actor: owner, params: { shopId, listingId } })).id,
    listingId,
  );
  await assert.rejects(
    () => catalogue.getSellerListing({ actor: otherSeller, params: { shopId, listingId } }),
    { status: 404, code: "NOT_FOUND" },
  );
  for (const actor of [customer, administrator]) {
    await assert.rejects(
      () => catalogue.getSellerListing({ actor, params: { shopId, listingId } }),
      { status: 403, code: "FORBIDDEN" },
    );
  }
  assert.deepEqual(calls, [
    [listingId, shopId, owner.userId],
    [listingId, shopId, otherSeller.userId],
  ]);
});

test("local role provisioning accepts only explicit supported roles", () => {
  assert.deepEqual(
    readProvisioningInput({ LOCAL_ROLE_EMAIL: "Developer@Example.test ", LOCAL_ROLE: "seller" }),
    { email: "developer@example.test", role: "seller" },
  );
  assert.throws(() => readProvisioningInput({ LOCAL_ROLE_EMAIL: "developer@example.test", LOCAL_ROLE: "customer" }));
  assert.throws(() => readProvisioningInput({ LOCAL_ROLE: "administrator" }));
});
