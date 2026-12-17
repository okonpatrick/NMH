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

## Expected outcomes and diagnostics

- An owner's empty shop returns an empty page; a missing or foreign shop returns the same `404 NOT_FOUND`.
- A seller cannot read, update, archive, or list another seller's resources by changing path identifiers.
- Valid returned cursors continue the same shop/filter/page-size query. Malformed or altered cursors return `400 INVALID_REQUEST` before the catalogue query.
- Duplicate slugs produce stable `409` problem codes; malformed input is rejected before persistence; translated known constraints do not expose SQL or schema names.
- Multi-step shop creation is atomic: a failed membership write leaves no shop or membership behind.
- Unexpected persistence faults return a generic `500 INTERNAL_ERROR`. Operators correlate with `X-Request-ID` and safe fields on `persistence.failure_translated` or `persistence.operation_failed` (`operation`, `resource_type`, `outcome`, `failure_category`, `error_code`, sanitized `database_error_code`); logs exclude SQL, bodies, credentials, and personal values.

In the current verification environment, `TEST_DATABASE_URL` was not configured, so the real PostgreSQL integration test is skipped by the full test run. The mock-database unit and HTTP tests and OpenAPI validation still run locally; configure the isolated database above to execute the database evidence.

## Remaining scope

Seller catalogue management and cursor browsing are implemented. Public shop/catalogue reads, listing publish/pause, inventory adjustment, order submission/fulfilment, and notification delivery remain unimplemented module behaviors and are not claimed by these tests. Shop-manager permissions are also not exposed; seller resource access currently requires the shop owner.
