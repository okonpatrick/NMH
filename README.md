# Neighbourhood Market Hub

## Run locally

Requires Node.js 22.9 or newer and PostgreSQL for application startup.

```powershell
Copy-Item .env.example .env
# Set DATABASE_URL and generate AUTH_TOKEN_SECRET (at least 32 bytes):
node -e "console.log(require('node:crypto').randomBytes(32).toString('base64url'))"
createdb nmh_dev
npm run db:migrate
npm run db:seed
npm run db:status
npm start
npm test
```

`npm start` loads the ignored local `.env` using Node's built-in environment-file support; actual process environment variables override file values. The `createdb` command is provided by PostgreSQL's command-line tools. Do not put real credentials in `.env.example`.

## Runtime configuration

`src/config.js` is the single configuration boundary. `loadConfig()` reads and validates settings once at startup and returns a frozen object passed to the HTTP server. Errors name the setting and expected format without echoing configured values. Do not log or serialize the complete config object: `DATABASE_URL` is secret-bearing.

| Environment variable | Classification | Default / validation |
| --- | --- | --- |
| `APP_ENV` | Optional | `development`; allowed: `development`, `test`, `staging`, `production`. |
| `DATABASE_URL` | Required in development/staging/production; optional in test | No default. Must be a PostgreSQL URL. Startup verifies connectivity before listening. |
| `AUTH_TOKEN_SECRET` | Required in development/staging/production; optional in test | At least 32 bytes. Used to sign 15-minute HS256 access tokens; keep it in `.env` locally or a deployment secret manager. |
| `HOST` | Optional | `127.0.0.1`; valid IP address or hostname. Set an appropriate interface explicitly in deployment. |
| `PORT` | Optional | `3000`; base-10 integer from `0` to `65535` (`0` requests an ephemeral port). |
| `LOG_LEVEL` | Optional | `info`; one of `debug`, `info`, `warn`, `error`. |
| `MAX_REQUEST_BODY_BYTES` | Optional | `65536`; integer from `1024` to `1048576`. Enforced before routing, including streamed/chunked request bodies. |
| `NODE_ENV` | Development/test convention only | Not used for application behavior; use `APP_ENV` as the configuration source of truth. |

Use `.env` only for local development. Staging and production inject environment-specific settings through the deployment platform/secret manager; environment variables override `.env`. Never commit `.env`, credentials, tokens, or real connection strings. Invalid/missing production configuration stops startup with a safe actionable message.

The HTTP body-size cap is supported and enforced by the Node server. Rate limiting is not implemented in this skeleton; configure it at the shared ingress/API gateway when deployed rather than relying on a per-process memory counter.

The HTTP server listens on the validated `HOST` and `PORT`. `GET /health/live` checks only process liveness; `GET /health/ready` verifies PostgreSQL connectivity and returns `503` while unavailable; `GET /health/metrics` reports aggregate in-process counters. Keep all health and metrics endpoints on a private/internal interface. See the [health, readiness, and operations guide](docs/observability/health-readiness.md) for response semantics and operational checks. Marketplace route authentication and broad role guards run before service dispatch, but marketplace operations remain unimplemented and return `501 FEATURE_NOT_IMPLEMENTED` after authorization. Resource ownership checks are still required before enabling those operations as production APIs.

For local role seeding, supported sign-in, safe denied-request investigation, and known authorization limitations, see the [identity and authorization runbook](docs/operations/identity-authorization-runbook.md).

See [database setup and migrations](docs/database/migrations.md) for migration commands, reset safeguards, schema guarantees, and index access patterns.

## Application and module layout

`src/server.js` is the composition root and HTTP entry point. It creates each module service, passes those interfaces to `src/http/routes.js`, and starts one Node HTTP server. Route registration maps HTTP method/path to an operation on its owning module service; HTTP handlers contain no business rules or persistence access.

| Module | Responsibility | Public service boundary |
| --- | --- | --- |
| `identity` | Customer registration, sign-in, credentials, active-user resolution, and current role lookups | `register()`, `signIn()`, `getCurrentUser()`, `getAuthenticatedActor()` |
| `shops` | Seller applications, approval, shop status and ownership | `applyForShop()`, `listMyShops()`, `getMyShop()`, `getPublicShop()`, `reviewApplication()`, `decideApplication()` |
| `catalogue` | Listing details, publication and public browse | `browseListings()`, `getListing()`, `listSellerListings()`, `createListing()`, `updateListing()`, `setPublication()` |
| `inventory` | Stock adjustments and availability/reservation rules | `getInventory()`, `adjustInventory()` |
| `orders` | Submission/idempotency, order snapshots and fulfilment states | `submitOrder()`, `getOrder()`, `transitionOrder()` |
| `notifications` | Order event delivery and customer-facing delivery status | `getOrderNotificationStatus()` |

Identity registration and sign-in use the database credential store. Other module services expose intentional operation names and return a typed-by-convention `not_implemented` result until their feature work is implemented behind the owning service boundaries.

## Dependency direction

Routes may call a module's public application-service interface only. Modules must not import another module's internal implementation or read/write its persistence. Cross-module calls follow `MARKETPLACE-DOMAIN.md` and use the owning module's service contract; order lifecycle notifications are events. Shared HTTP/runtime code stays in `src/http` and the composition root; it does not become an owner of business rules.

Public identity endpoints are `POST /v1/identity/register` and `POST /v1/identity/sign-in`; their request and response contracts are in the [API specification](docs/api/openapi.yaml). Protected routes validate bearer tokens and enforce broad role capabilities before dispatching to their owning modules; resource ownership remains an application-service responsibility. Marketplace operations are not yet implemented and return `501 FEATURE_NOT_IMPLEMENTED` after route guards allow them. Unknown method/path combinations return a stable JSON `404 NOT_FOUND`. Unexpected handler errors return a generic `500 INTERNAL_ERROR`; internal exception messages are not returned to clients. HTTP requests accept a valid UUID in `X-Request-ID` or generate one, then return it in that header. Structured lifecycle events use route templates and omit raw URLs, bodies, credentials, tokens, and exception details; see the [logging policy](docs/observability/logging.md).

## Verification

`npm test` exercises configuration validation, secret-safe diagnostics, request-size enforcement, readiness behavior, and HTTP behavior using Node's built-in test runner. Real PostgreSQL migration and constraint checks run when `TEST_DATABASE_URL` points to a dedicated test database.
