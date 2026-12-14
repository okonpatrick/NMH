# Neighbourhood Market Hub

## Run locally

Requires Node.js 20 or newer. No runtime or development dependencies are required.

```sh
npm start
npm test
```

The HTTP server listens on `PORT`, defaulting to `3000`. `GET /health/live` and `GET /health/ready` return a minimal `200` response. Marketplace routes are registered but intentionally return `501 FEATURE_NOT_IMPLEMENTED` until their feature work and authentication are implemented. They do not read or change marketplace data; do not expose them as production business APIs yet.

## Application and module layout

`src/server.js` is the composition root and HTTP entry point. It creates each module service, passes those interfaces to `src/http/routes.js`, and starts one Node HTTP server. Route registration maps HTTP method/path to an operation on its owning module service; HTTP handlers contain no business rules or persistence access.

| Module | Responsibility | Public service boundary |
| --- | --- | --- |
| `identity` | Authenticated actor context and account/role lookups | `getCurrentUser()` |
| `shops` | Seller applications, approval, shop status and ownership | `applyForShop()`, `listMyShops()`, `getMyShop()`, `getPublicShop()`, `reviewApplication()`, `decideApplication()` |
| `catalogue` | Listing details, publication and public browse | `browseListings()`, `getListing()`, `listSellerListings()`, `createListing()`, `updateListing()`, `setPublication()` |
| `inventory` | Stock adjustments and availability/reservation rules | `getInventory()`, `adjustInventory()` |
| `orders` | Submission/idempotency, order snapshots and fulfilment states | `submitOrder()`, `getOrder()`, `transitionOrder()` |
| `notifications` | Order event delivery and customer-facing delivery status | `getOrderNotificationStatus()` |

Services currently expose intentional operation names and return a typed-by-convention `not_implemented` result. Persistence adapters and domain behavior will be added behind their owning service boundaries, not in routes.

## Dependency direction

Routes may call a module's public application-service interface only. Modules must not import another module's internal implementation or read/write its persistence. Cross-module calls follow `MARKETPLACE-DOMAIN.md` and use the owning module's service contract; order lifecycle notifications are events. Shared HTTP/runtime code stays in `src/http` and the composition root; it does not become an owner of business rules.

Unknown method/path combinations return a stable JSON `404 NOT_FOUND`. Unexpected handler errors return a generic `500 INTERNAL_ERROR`; internal exception messages are not returned to clients. Errors are logged with a generated request ID only, never raw request bodies or exception details.

## Verification

`npm test` exercises the HTTP entry, health routes, module delegation, unknown routes, and safe error handling using Node's built-in test runner.
