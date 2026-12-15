# HTTP API contract

The initial client contract is [OpenAPI 3.1](openapi.yaml), rooted at `/v1`. It covers seller shop applications and access, listings and inventory, public catalogue browsing, collection and local-delivery orders, seller fulfilment, and customer-facing notification delivery status.

## Identity and authorization

- `POST /v1/identity/register` creates a customer account from a display name, email, and password; public requests cannot select a role. `POST /v1/identity/sign-in` verifies credentials and returns a 15-minute HS256 bearer token. Passwords are stored only as scrypt-derived hashes. Registration does not return a token.
- `AUTH_TOKEN_SECRET` must be at least 32 bytes and must be provided through local environment configuration or a deployment secret manager. Never commit or log it. Protected marketplace routes are not enabled until the HTTP boundary verifies token signature, issuer, audience, and expiry and resolves the actor through Identity.
- Public listing reads are anonymous. Shop applications require an authenticated user; approved seller-shop, listing, inventory, and fulfilment routes require an authenticated seller and verify ownership of the specific shop/order on every request. Customer order routes require an authenticated customer and scope results to that customer. Missing or inaccessible resources return the same `404` to avoid disclosing another seller's or customer's records. `403` indicates the caller lacks the required role for the route.
- Seller onboarding is administered only through `GET /v1/admin/shop-applications/{applicationId}` and `POST /v1/admin/shop-applications/{applicationId}/decision`. Both require the administrator role; decisions apply only to pending applications, require a reason, and are audited. Approval provisions the shop and seller role for the applicant; rejection does neither.
- No payment capture or payment credentials are part of this contract. Notification status exposes only delivery state, never destination addresses or provider error details.

## Validation and compatibility

All JSON requests use `application/json` and an absent or `identity` `Content-Encoding`; errors use the documented `application/problem+json` shape. Registration accepts only `displayName`, `email`, and `password`, requires a 12–128 character password, and grants the customer role. Sign-in accepts only `email` and `password`. Duplicate registration returns `409 ACCOUNT_UNAVAILABLE`; invalid credentials return the same `401 INVALID_CREDENTIALS` whether the account is unknown, suspended, or has a wrong password. Neither response reveals account existence or internal diagnostics. Identity endpoints reject malformed JSON, unsupported content types or encodings, oversized requests, and unknown properties. Unsupported content types and encodings return `415 UNSUPPORTED_MEDIA_TYPE`. The OpenAPI schemas define the request and response contracts. Marketplace ownership, stock, order, and idempotency rules remain future protected-route requirements.

Error status/code mapping includes `400 INVALID_REQUEST`, `401 INVALID_CREDENTIALS` for sign-in, `403 FORBIDDEN`, `404 NOT_FOUND`, `409` domain conflict codes, `413 CONTENT_TOO_LARGE`, `415 UNSUPPORTED_MEDIA_TYPE`, `422 VALIDATION_FAILED`, `500 INTERNAL_ERROR`, and `503 TEMPORARILY_UNAVAILABLE`.

`/v1` is the compatibility boundary. Within v1, optional response fields and new optional request properties may be added; clients should ignore unknown response properties. Do not remove or rename fields, change existing field meaning, make an optional request field required, change an existing status or error meaning, or silently change allowed state transitions. Treat adding a new enum value as potentially breaking for exhaustive clients. A breaking change requires a new major path such as `/v2`, with a documented migration and deprecation window for the old version.

## Idempotency and order lifecycle

`POST /v1/orders` requires an `Idempotency-Key` with 16–255 characters. The server scopes the key to the authenticated customer and operation and retains the outcome for at least 30 days. It hashes a normalized request (the same listing IDs and quantities, independent of JSON object-property order). Repeating that key and request replays the original status and response body with `Idempotent-Replay: true`. Reusing the key for a different request returns `409 IDEMPOTENCY_KEY_REUSED`. A stock rejection is also replayed for the same key; to intentionally retry after conditions change, submit a new attempt with a new key.

An accepted order begins `confirmed`, then may transition to `fulfilling` and `fulfilled`; `confirmed` or `fulfilling` may instead transition to `cancelled`. `fulfilled` and `cancelled` are terminal. Sellers may perform only transitions the current state permits. Send the desired next state to the transition resource; clients cannot directly patch an order's status.

## Collection and local delivery

Every order request includes `fulfilment`. Use `{ "type": "collection" }` to collect; the order response returns the shop's public `collectionPoint` (address, opening hours, and instructions). `GET /v1/shops/{shopId}` lets a client see a shop's supported options and collection point before checkout.

For local delivery, set `type` to `local_delivery` and provide `recipientName`, an E.164 `contactPhone`, and `deliveryAddress` (`addressLine1`, optional `addressLine2`/`region`, `locality`, `postalCode`, and ISO 3166-1 alpha-2 `countryCode`). `deliveryInstructions` is optional and limited to 300 characters. The server accepts delivery only when the shop supports it and the destination is inside its service area; it rejects unsupported fulfilment or addresses with `422`. A single order cannot mix listings from different shops.

The order response repeats the selected fulfilment type and relevant details: collection orders include the configured pickup point; delivery orders include the recipient and delivery address needed to complete fulfilment. Delivery contact/address data is personal information: return it only to the customer who placed the order and the seller authorized for that order's shop. Never include it in public catalogue responses, notification status, logs, or error details. Collection-point information is public only when the shop has configured collection.

## Verification

Run `python -m openapi_spec_validator docs/api/openapi.yaml` (with the validator installed) and confirm all `$ref` values resolve. The collection and `localDelivery` request and response examples are schema-validated. For a live implementation, contract tests should cover missing/invalid bearer tokens, foreign-shop access, catalogue cursor/filter validation, stock-conflict behavior, same-key replay, changed-payload key reuse, delivery-area rejection, and each allowed/blocked order transition.
