# PostgreSQL setup and migrations

The application uses PostgreSQL through the `pg` driver. `src/config.js` is the only environment configuration boundary; `DATABASE_URL` is required outside the `test` environment and is never logged. Startup checks the connection before opening the HTTP listener. `/health/live` does not depend on PostgreSQL; `/health/ready` runs a connection check and returns `503` if the database is unavailable.

## Local development

1. Install PostgreSQL and its command-line tools. Create a local database with `createdb nmh_dev`.
2. Copy `.env.example` to the ignored `.env`, then set `APP_ENV=development`, `DATABASE_URL` to the local `nmh_dev` database, and `AUTH_TOKEN_SECRET` to a locally generated secret of at least 32 bytes. Keep credentials in `.env` or a secret manager, never in the example file.
3. Run `npm run db:migrate` to apply pending migrations.
4. Run `npm run db:seed` to add or restore the local sample marketplace records.
5. Run `npm run db:status` to inspect applied/pending migration versions, then `npm start`. Startup exits with an actionable diagnostic if PostgreSQL cannot be reached.

To clear and recreate the schema in the local development database, run:

```powershell
npm run db:reset -- --confirm-reset
```

The reset command refuses unless `APP_ENV=development`, the database name is exactly `nmh_dev`, the host is loopback (`localhost`, `127.0.0.1`, or `::1`), the URL has no connection overrides, and the explicit confirmation flag is present. It drops and recreates only that database's `public` schema, then reapplies the migration chain. Never point it at shared or production data.

The migration runner serializes concurrent runs with a PostgreSQL advisory lock. Each migration and its tracking row are committed in one transaction. `schema_migrations` stores version, filename, and SHA-256 checksum; applied migrations are immutable. Add a new zero-padded migration file for later schema changes rather than editing a shared/applied migration.

## Local sample data

`npm run db:seed` is a local-only, deterministic upsert—not a database reset. It requires `APP_ENV=development` to be explicitly set and a loopback `DATABASE_URL` to the `nmh_dev` database, with no URL overrides. Re-running restores the seed-owned rows to their sample values without deleting unrelated local records. Run it after migrations; it does not run during application startup.

[`local_development.sql`](../../db/seeds/local_development.sql) creates four fictional `.test` users (customer, two sellers, and administrator), two separately owned shops, five listings and inventory balances, two sample order states, scoped idempotency outcomes, outbox records, and queued, delivered, and retryable notification deliveries. There are no passwords or real contact addresses. The retryable notification contains a simulated provider-timeout reason; no provider is contacted. The schema and samples do not represent payment processing.

Use the two seller identities and their separate shops/listings to verify that seller access checks scope records by authenticated owner. The out-of-stock listing and rejected idempotency outcome support later stock-conflict and replay tests. Check a successful seed by querying `shops`, `listings`, `inventory`, `orders`, and `notification_deliveries`; the PostgreSQL integration test applies the seed twice and asserts row counts and baseline stock stay stable.

## Baseline and constraints

[`001_initial_schema.sql`](../../db/migrations/001_initial_schema.sql) creates users, role assignments, shops, listings, inventory, orders and item snapshots, order state history, idempotency results, outbox events, and notification delivery records. [`002_shop_memberships.sql`](../../db/migrations/002_shop_memberships.sql) restricts role codes to the supported set, creates unique seller/shop membership records, enforces a matching owner membership for each shop, and removes the duplicated seller ID from listings so ownership is resolved through Shops. [`003_listings_shop_fk.sql`](../../db/migrations/003_listings_shop_fk.sql) preserves referential integrity by requiring every listing's shop to exist. The migrations also enforce valid states, positive order quantities, non-negative stock, reserved stock not exceeding on-hand stock, unique order references, and scoped idempotency.

[`004_user_credentials.sql`](../../db/migrations/004_user_credentials.sql) stores password-derived scrypt hashes separately from public user profile data, with a user foreign key and an accepted-format constraint. The raw password is never persisted. The constraints are a second line of defence, not a replacement for authorization or domain validation. In particular, foreign keys cannot establish that the current request is authorized to act as a seller or customer.

[`005_shop_applications.sql`](../../db/migrations/005_shop_applications.sql) persists seller applications and their pending/approved/rejected decisions, then stores administrator review and decision events in a separate audit table. Approval, seller-role grant, shop provisioning, owner membership, application decision, and audit event are committed together by Shops; a failed step rolls back the complete operation.

[`006_shop_listing_contract_checks.sql`](../../db/migrations/006_shop_listing_contract_checks.sql) applies the published shop and listing slug formats and field-length bounds as database constraints. Existing status, currency, and non-negative price checks remain in the initial schema; the shop-to-listing foreign key and ownership membership constraints remain unchanged.

## Shop and listing contract evidence

The API source of truth is [`openapi.yaml`](../api/openapi.yaml), under `CreateShopRequest`, `Shop`, `CreateListingRequest`, `UpdateListingRequest`, and `Listing`. The relational baseline and its protections map to that contract as follows:

| Requirement | Application/API rule | Database protection |
| --- | --- | --- |
| Shop identity and ownership | Shop owner is derived from the authenticated seller; clients cannot submit owner IDs. | `shops.id` is the primary key; `shops.owner_user_id` references a user. `shop_memberships` references a seller role, and its deferred constraint trigger requires the matching owner membership. |
| Listing identity and parent | Listing `id` and `shopId` are server-controlled; the path shop must be owned by the seller. | `listings.id` is the primary key; `shop_id` is non-null and `listings_shop_fk` references `shops.id` with `ON DELETE RESTRICT`. |
| Required listing fields | Create requires slug, title, description, unit price, and currency. Title must be non-empty; the application rejects invalid printable text. | These columns are `NOT NULL` (description defaults to an empty string); title has a non-empty check. |
| Slugs and text bounds | Shop slug is 2–80 characters; listing slug is 2–120; shop name is 1–120; listing title is 1–140; description is at most 5,000 characters. Application validation also checks slug format and printable text. | Migration `006` enforces lowercase hyphenated slug formats and the upper bounds; `001` supplies the non-empty shop-name/title checks. PostgreSQL `char_length` uses the same character-count basis as the application. |
| Price, currency, and lifecycle | Price has at most 10 integer digits and 2 fractional digits; currency is three uppercase letters. Listing status is server-controlled and is one of `draft`, `published`, `paused`, or `removed`; stock availability is separate. | `unit_price numeric(12,2)` with a non-negative check, uppercase currency check, and named status check. Inventory owns stock counts. |
| Change history | Shop response exposes `createdAt`; listing response exposes `createdAt` and `updatedAt`, all server-controlled. | Shops has a non-null defaulted `created_at`; listings has non-null defaulted `created_at` and `updated_at`. |
| Seller read paths | Seller reads first establish ownership through the shop. | `shops_owner_status_idx` supports owner-scoped shop reads; `listings_shop_management_idx(shop_id, status, created_at DESC)` supports shop-scoped listing reads; the unique shop/slug index prevents duplicate listing URLs. |

The local seed creates two sellers with separately owned shops and both in-stock and out-of-stock published listings. Verify the complete migration chain, constraints, index definitions, and repeatable seed with the PostgreSQL integration test below; without a dedicated `TEST_DATABASE_URL`, that test is skipped.

## Index access patterns

| Index | Named access pattern |
| --- | --- |
| `users_email_lower_uq` | Case-insensitive identity lookup and duplicate-email prevention. |
| `user_roles_by_role_idx` | Role-to-user administration; the primary key covers roles for one user. |
| `shops_slug_uq` | Public shop lookup; `shops_owner_status_idx` supports the seller dashboard. |
| `shop_memberships_one_owner_uq` | Enforce at most one owner membership per shop. |
| `shop_memberships_user_lookup_idx` | List shops a seller owns or manages; the `(shop_id, user_id)` primary key supports shop-scoped membership lookup. |
| `listings_shop_slug_uq` and `listings_id_shop_uq` | Shop-local listing URLs and the composite order-item foreign key. |
| `listings_shop_management_idx` | Seller-scoped listing management by shop, status, and recency after Shops authorizes the membership. |
| `listings_catalogue_recent_idx` | Recent published listings for catalogue browsing. |
| `orders_customer_history_idx` | Customer order history; `orders_shop_fulfilment_idx` supports the seller fulfilment queue. |
| `orders_public_reference_uq` | Exact public order reference lookup and uniqueness. |
| `order_items_order_listing_uq` | Order detail lookup and duplicate-line prevention. |
| `order_history_timeline_idx` | Chronological order-state history. |
| `order_idempotency_scope_uq` | Exact customer/operation/key lookup and duplicate-submit prevention; `order_idempotency_expiry_idx` supports cleanup. |
| `outbox_due_events_idx` | Claiming unpublished outbox events due for delivery; `outbox_order_events_idx` supports order event lookup. |
| `notification_delivery_dedup_uq` | Event/recipient/channel delivery deduplication. |
| `notification_due_deliveries_idx` | Claiming queued or retryable notification work. |
| `notification_recipient_status_idx` | Recipient notification status lookup. |
| `shop_applications_one_pending_per_applicant_uq` | Prevents a user from creating duplicate pending applications. |
| `shop_applications_status_submitted_idx` | Admin application queue ordered by status and submission time. |
| `shop_application_audit_target_idx` | Access-controlled application audit history. |

Indexes are scoped to these initial query patterns; add others only when a real access pattern requires them.

## Real PostgreSQL verification

The database integration test creates a random temporary schema and drops only that schema when complete. Point `TEST_DATABASE_URL` at a dedicated test database whose name contains `test`; do not use a production or shared database.

```powershell
$env:TEST_DATABASE_URL = "<dedicated-test-database-url>"
npm test
Remove-Item Env:TEST_DATABASE_URL
```

Verified on 2026-12-16 with PostgreSQL 17.12 against a fresh, isolated `nmh_test` database: `npm test -- --test-concurrency=1` passed all 45 tests (0 failures, 0 skips). The integration test applied migrations `001`–`006` in order and completed the schema, constraint, index, ownership, and repeatable-seed checks.

The test applies all migrations and verifies a customer can register and then sign in through the identity HTTP endpoints using PostgreSQL, including that the new user's database-default status is active and only a derived password hash is stored. It also exercises seller-shop creation and ownership, administrator review, approval/rejection audit records, seller-role and shop provisioning, decision replay, and rollback after a simulated membership-write failure. Other checks cover supported roles, case-insensitive email uniqueness, seller-role membership, duplicate seller/shop associations, the required matching shop-owner membership, valid and nonexistent listing-to-shop references, negative and over-reserved inventory, duplicate order references, cross-shop order items, and duplicate scoped idempotency keys. Without `TEST_DATABASE_URL`, these real-database checks are reported as skipped; other tests still run.
