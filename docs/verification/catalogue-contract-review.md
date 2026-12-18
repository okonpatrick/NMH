# Seller shops and catalogue contract review

This matrix is a source-level review of the implemented seller boundary. It
should be used with the complete Git snapshot, not excerpts or a receipt alone.

## Review snapshot

Create the review package only from a clean working tree and an exact committed
HEAD:

```powershell
npm run verification:package
```

The command creates
`docs/verification/nmh-verification-sources.zip` and records the HEAD commit
and archive SHA-256 in `nmh-verification-sources.sha256.txt`. Submit or attach
the archive and hash together, and identify the same commit as the branch HEAD.

## Lifecycle and API matrix

| Operation | Implementation | OpenAPI | Executable evidence |
| --- | --- | --- | --- |
| Create shop/listing | `src/modules/shops/index.js`, `src/modules/catalogue/index.js` | `docs/api/openapi.yaml` `/v1/seller/shops` and `/v1/seller/shops/{shopId}/listings` | `test/shops.test.js`, `test/catalogue.test.js`, `test/database.integration.test.js` |
| Read/update shop/listing | Seller routes and service implementations above | Corresponding seller paths | Unit, HTTP-boundary, and PostgreSQL integration tests |
| List seller listings | `Catalogue.listSellerListings` | Seller listing collection | Stable cursor, filtering, malformed-control, and owner/foreign-shop tests |
| Archive listing | `Catalogue.archiveListing` via `DELETE /v1/seller/shops/{shopId}/listings/{listingId}` | Listing item `delete` operation | Unit lifecycle/archive visibility, HTTP 204/repeated-delete, and PostgreSQL status assertions |
| Cross-seller denial | Ownership predicates in services and routes | 404 error category | Owner and foreign-seller allowed/denied tests |
| Malformed/conflict handling | Service validation and persistence translation | 400/409/422 problem responses | Unit, HTTP-boundary, and database integration tests |

The listing lifecycle implemented and covered by this task is:

1. Create a listing (normally `draft`).
2. Read/update it while it belongs to the verified shop owner.
3. Browse it according to status and stable cursor/page-size controls.
4. Archive it with seller `DELETE`; the row becomes `removed`.
5. Repeated archive remains idempotent (`204`) and removed listings are omitted
   from default collection results.
6. `?status=removed` is the explicit way to browse archived rows.

Publication/pause is implemented for draft/paused-to-published and
published-to-paused transitions. Removed listings and invalid transitions
return `LISTING_STATE_CONFLICT`.

## Contract comparison

For each implemented seller route, compare:

- path and HTTP method;
- authentication and seller role;
- request/merge-patch media type and fields;
- page-size, cursor, and status filters;
- success status and response shape;
- 400, 404, 409, 422, 500 problem categories that are actually returned.

The route and service sources are authoritative executable behavior.
`docs/api/openapi.yaml` is authoritative published contract. The relevant tests
assert representative observable behavior but do not replace source
inspection.
