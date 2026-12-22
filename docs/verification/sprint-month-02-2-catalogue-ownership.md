# Month 2, Sprint 2: catalogue ownership verification

## Scope and fixture

This verification package covers the seller-owned Shops and Catalogue boundary: shop create/read/update, listing create/read/update/archive, validation, stable pagination, and denial of cross-seller access. It does not treat an authenticated seller role as proof of ownership; each resource operation is scoped to the verified owner and path shop.

The local development seed in `db/seeds/local_development.sql` provides two fictional sellers, separate shops, and five published listings for browsing and pagination. Seed identities have no passwords. For authenticated manual requests, register fresh local accounts, grant the seller role with `npm run db:grant-local-role`, and sign in through the identity API as described in the [operations runbook](../operations/identity-authorization-runbook.md). The PostgreSQL API fixture creates separate seller identities and shops and exercises listing lifecycle, conflicts, pagination, and foreign-owner access.

## Automated evidence

| Layer | Evidence |
| --- | --- |
| Unit/service tests | `test/shops.test.js` and `test/catalogue.test.js` cover valid and invalid shop/listing input, lifecycle and archive visibility, pagination controls, persistence error translation, ownership-scoped reads/writes, and safe failures. `test/authorization.test.js` covers role and seller ownership allow/deny decisions. |
| Database integration | `test/database.integration.test.js` verifies migrated relational constraints, listing-to-shop integrity, unique/value constraints, database-backed duplicate error responses, rollback on a failed multi-step shop write, and authenticated seller API behavior against PostgreSQL. |
| HTTP/API | Shop and catalogue tests exercise authenticated CRUD, filtering and cursor pagination, malformed input, duplicate/conflict responses, and cross-seller reads/mutations. `docs/api/openapi.yaml` is validated independently. |
| Operations | The [identity and seller catalogue runbook](../operations/identity-authorization-runbook.md) documents local migrations/seeding, obtaining seller credentials safely, representative API calls, request-ID tracing, safe log fields, and common ownership/constraint failures. |

## Source assertions and contract comparison

The complete current sources for the unit, shop API, authorization, and database
integration tests are tracked files. For review, the clean-HEAD package
described in the [contract matrix](./catalogue-contract-review.md) includes all
tracked files, including those unchanged test sources; submit the archive and
its matching hash manifest so the evidence is reviewable as a complete source
snapshot.

The following are existing executable assertions, not planned scenarios:

- [Shop unit and HTTP tests](../../test/shops.test.js#L331): `shop creation, reads, and updates are scoped to the verified seller` checks `201` creation, owner membership, own `200` reads/updates, non-seller `403`, foreign/missing `404` equivalence, unchanged data after denial, and redacted ownership logs. The test at [line 448](../../test/shops.test.js#L448) checks invalid/missing fields and forged owner input return `422`, duplicate create/update returns `409 SHOP_SLUG_UNAVAILABLE`, and validation does not write a shop. [Persistence tests](../../test/shops.test.js#L567) check generic `500` rollback and known `23514` translation.
- [Catalogue service tests](../../test/catalogue.test.js#L98) check owner create/list/read/update, reject other-owner and wrong-parent create/read/update/archive with `NOT_FOUND`, and confirm archived listings are hidden by default but returned by `status=removed`. [Validation and pagination tests](../../test/catalogue.test.js#L180) check stable order, cursor scope to shop/status/page size, page boundaries, invalid controls, and that malformed cursors do not issue another query. The [validation test](../../test/catalogue.test.js#L281) checks invalid listing fields are rejected before writes and duplicate slugs map to a conflict.
- [Catalogue HTTP test](../../test/catalogue.test.js#L422) checks unauthenticated and non-seller denial, an owned empty page, missing/foreign shop equivalence, malformed JSON/query/body, create/read/update/archive responses, duplicate/status filtering, and foreign seller read/update/archive attempts returning `404` without mutation.
- [Authorization policy tests](../../test/authorization.test.js#L11) enumerate allowed and denied role capabilities. The ownership test at [line 35](../../test/authorization.test.js#L35) allows the matching seller/shop, rejects a different seller with `404`, rejects customer/administrator with `403`, and verifies no ownership query is made for those role denials.
- [PostgreSQL API fixture](../../test/database.integration.test.js#L493) creates two sellers with separately owned shops, creates three listings, verifies persisted shop ownership and stable three-page cursor traversal, malformed cursor `400`, duplicate listing `409 LISTING_SLUG_UNAVAILABLE`, cross-seller detail/update/archive `404`, and soft-archive filtering. The database test at [line 628](../../test/database.integration.test.js#L628) applies migrations and directly asserts listing foreign-key, slug/value, status, and non-negative price constraints. The integration rollback assertion at [line 446](../../test/database.integration.test.js#L446) verifies a failed transactional approval leaves the application pending and creates no seller role, shop, or audit row.

Contract comparison against [`src/http/routes.js`](../../src/http/routes.js) and the service implementations in [`src/modules/shops/index.js`](../../src/modules/shops/index.js) and [`src/modules/catalogue/index.js`](../../src/modules/catalogue/index.js) confirms the implemented seller paths, methods, body media types, and success shapes: shop `POST`/`PATCH` return `201`/`200`; listing `POST`/`GET`/`PATCH`/`DELETE` return `201`/`200`/`200`/`204`; listing publication `POST` returns `200` for valid publish/pause transitions; seller collection returns `{data, page}` with default size 20, optional `nextCursor`, and stable `createdAt, id` ordering. The HTTP tests assert representative `400`, `403`, `404`, `409`, `422`, and `500` responses. OpenAPI now omits `503` from implemented shop/catalogue routes (unexpected persistence failures are `500` here), omits an archive `409` (repeated archive is `204`), and documents `501 FEATURE_NOT_IMPLEMENTED` for registered but stubbed public and inventory operations.

Listing titles are length-checked on the supplied string in Unicode code points
before trimming for storage, matching both request schemas' `maxLength: 140`
and control-character pattern. Service and HTTP tests cover exactly 140
multibyte code points, a 141-character string whose extra character is trailing
whitespace, and control characters at the start and inside a title.

### Source excerpts

The route registration in `src/http/routes.js` binds the seller collection to the Catalogue service and keeps PATCH on the merge-patch media type:

```js
route("GET", /^\/v1\/seller\/shops\/([^/]+)\/listings$/, modules.catalogue,
  "listSellerListings", { roles: ["seller"], pathParamNames: ["shopId"] }),
route("PATCH", /^\/v1\/seller\/shops\/([^/]+)\/listings\/([^/]+)$/,
  modules.catalogue, "updateListing", {
    requiresJsonBody: true,
    jsonContentTypes: ["application/merge-patch+json"],
    roles: ["seller"],
    pathParamNames: ["shopId", "listingId"],
  }),
```

In `src/modules/catalogue/index.js`, the collection query preserves the owner predicate and stable keyset order; the response emits a cursor only when another page exists:

```js
WHERE s.id = $1
  AND s.owner_user_id = $2
ORDER BY l.created_at, l.id
return {
  data,
  page: {
    pageSize,
    ...(hasNextPage
      ? { nextCursor: encodeCursor(pageRows.at(-1), shopId, status, pageSize) }
      : {}),
  },
};
```

The matching tests contain these observable assertions:

```js
await assert.rejects(
  () => catalogue.getSellerListing({ actor: otherSeller, params: { shopId, listingId } }),
  { status: 404, code: "NOT_FOUND" },
);
assert.equal(database.listings.get(listing.id).status, "removed");
assert.deepEqual(await catalogue.listSellerListings({ actor: owner, params: { shopId: SHOP_A } }), {
  data: [],
  page: { pageSize: 20 },
});
```

The real-PostgreSQL fixture additionally asserts stable duplicate translation and rollback state:

```js
assert.equal(duplicate.status, 409);
assert.deepEqual(await duplicate.json(), {
  type: "about:blank",
  title: "Listing slug unavailable",
  status: 409,
  code: "LISTING_SLUG_UNAVAILABLE",
});
assert.deepEqual(rollbackState.rows[0], {
  status: "pending",
  seller_roles: 0,
  shops: 0,
  audit_events: 0,
});
```

## Verification commands

From the repository root:

```powershell
node --test --test-concurrency=1
python -m openapi_spec_validator docs/api/openapi.yaml
```

For real PostgreSQL integration, set `TEST_DATABASE_URL` only in the local process to a dedicated database whose name contains `test`, then run:

```powershell
node --test --test-concurrency=1 test/database.integration.test.js
```

The integration test applies the migration chain inside a uniquely named temporary schema and drops that schema afterward. Never point it at a development or production database.

Latest local verification in this checkout:

- `node --test --test-concurrency=1 test/catalogue.test.js test/authorization.test.js test/openapi-contract.test.js test/database.integration.test.js`: 12 passed, 0 failed, 1 skipped. The skip is the PostgreSQL-only integration test because `TEST_DATABASE_URL` is unset.
- `npm test`: TAP reports 51 passed, 0 failed, 1 skipped; the process nevertheless exits with status 1. Each of the 10 discovered test files passes when run separately (the PostgreSQL test is skipped). This aggregate exit-status discrepancy remains unresolved.
- `python -m openapi_spec_validator docs/api/openapi.yaml`: `OK`.
- `git diff --check`: passed.

The PostgreSQL integration test has not been run against a live database in this checkout. `npm run test:db:up` could not start the documented disposable service because Docker is unavailable, and no PostgreSQL listener or `TEST_DATABASE_URL` is present. Do not treat the skipped test as database integration evidence. The test source still contains the migration, constraint, persistence-translation, rollback, and authenticated API assertions and must be run using the dedicated test database described in the runbook.

An independent [test receipt](./catalogue-ownership-test-results.md) records the commands, environment, pass/skip counts, and complete source manifest for review.

## Expected outcomes and diagnostics

- An owner's empty shop returns an empty page; a missing or foreign shop returns the same `404 NOT_FOUND`.
- A seller cannot read, update, archive, or list another seller's resources by changing path identifiers.
- Valid returned cursors continue the same shop/filter/page-size query. Malformed or altered cursors return `400 INVALID_REQUEST` before the catalogue query.
- Duplicate slugs produce stable `409` problem codes; malformed input is rejected before persistence; translated known constraints do not expose SQL or schema names.
- Multi-step shop creation is atomic: a failed membership write leaves no shop or membership behind.
- Unexpected persistence faults return a generic `500 INTERNAL_ERROR`. Operators correlate with `X-Request-ID` and safe fields on `persistence.failure_translated` or `persistence.operation_failed` (`operation`, `resource_type`, `outcome`, `failure_category`, `error_code`, sanitized `database_error_code`); logs exclude SQL, bodies, credentials, and personal values.

The real PostgreSQL assertions described above require a dedicated database containing `test`. The current checkout has not produced live PostgreSQL results; use the runbook's disposable test database setup and update the receipt after a successful integration run.

## Remaining scope

Seller catalogue management, publication actions, and cursor browsing are implemented. Public shop/catalogue reads, inventory adjustment, order submission/fulfilment, and notification delivery remain unimplemented module behaviors and are not claimed by these tests. Shop-manager permissions are also not exposed; seller resource access currently requires the shop owner.
