import assert from "node:assert/strict";
import { test } from "node:test";
import { hasAnyRole } from "../src/http/authorization.js";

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
