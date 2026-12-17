# Failure handling and verification plan

This plan turns the marketplace design in [ADR 0003](../adr/0003-order-inventory-transaction.md), the [relational model](../data-model.md), the [HTTP contract](../api/openapi.yaml), and the [authorization matrix](../security/authorization-validation.md) into implementable failure behavior and tests. Seller shops and catalogue management are implemented with unit/service, HTTP, and PostgreSQL integration tests; order, inventory, and notification scenarios below remain design guidance until those workflows are implemented. See the [Month 2 Sprint 2 catalogue verification notes](./sprint-month-02-2-catalogue-ownership.md) for the current evidence and remaining scope. Use isolated test data and never copy production credentials or personal data into test fixtures.

## Failure behavior matrix

| Failure / condition | What is committed | What is rejected | Safe retry | Operator evidence |
| --- | --- | --- | --- | --- |
| Malformed request, invalid field, unsupported fulfilment, or delivery address outside shop area | Nothing; no order, reservation, or decision is created. | Return the documented `400 INVALID_REQUEST` for malformed syntax or `422 VALIDATION_FAILED` / specific fulfilment code for parsed but invalid input. | Correct the input and submit as a new intent with a new idempotency key if the prior outcome was stored. Repeating the old key replays its rejection. | Structured request ID, stable error code, endpoint, and field pointer; redact body, address, phone, and credentials. |
| Missing/invalid token, wrong role, or seller does not own the referenced shop/listing/order | Nothing; no data or state change. | Return `401`, `403`, or the concealed `404` according to the API contract. Do not reveal whether another person's resource exists. | After authenticating or switching to an authorized actor, retry only if the action is still intended. Do not retry an unauthorized request automatically. | Security event with actor ID when verified, target ID when safe, decision, status, and request ID; never log bearer tokens or private resource contents. |
| Insufficient stock / concurrent stock update loses reservation race | Persist only the deterministic rejected idempotency outcome for the customer/key. Do not persist an accepted order, order items, stock reservation, or `OrderSubmitted` event. | Return `409 STOCK_UNAVAILABLE`; do not partially reserve a multi-line order. | Same key replays the rejection. After stock changes, a deliberate new attempt uses a new key. | Conflict counter and request ID; log listing IDs and requested quantities only if operationally justified, never customer delivery data. |
| Duplicate order submission (same idempotency key and canonical request) | No additional order, items, or reservation; return the original recorded outcome. | Nothing beyond duplicate work. | Safe to retry; return original status/body and mark `Idempotent-Replay: true`. | Replay counter keyed by route/outcome; do not log the raw key or request body. |
| Same idempotency key with a different canonical request | No new order or reservation; retain the original idempotency record. | Return `409 IDEMPOTENCY_KEY_REUSED`. | Do not retry with that key. Use a new key only for a genuinely new intended order. | Stable conflict code and request ID; never emit the conflicting payload or raw key to logs. |
| Database/write failure during confirmed order creation | Transaction rolls back order, items, state history, inventory reservation, outbox event, and uncommitted idempotency claim. | Return `503 TEMPORARILY_UNAVAILABLE` for transient dependency errors or safe `500 INTERNAL_ERROR` otherwise. Do not report order acceptance. | Retry with the same idempotency key; the transaction ensures there is no partial order to duplicate. | Database health/latency/error metrics, failed transaction counter, trace/request ID, and sanitized SQL error category; no SQL values or sensitive payload. |
| Seller is unauthorized to transition an order | Preserve order status, history, and stock unchanged. | Return concealed `404 NOT_FOUND` when the seller does not own the order's shop; do not reveal another seller's order. | Do not automatically retry; an authorized shop seller may perform the action if still intended. | Security event with verified actor, target order ID, decision, status, and request ID; no delivery address or contact details. |
| Order transition is stale or invalid for the current state | Preserve order status, history, and stock unchanged. | Return `409 ORDER_STATE_CONFLICT`. | Fetch the current order, then decide whether a new transition is still appropriate; do not blindly repeat a stale transition. | Transition conflict counter; actor, order ID, requested target state, current state, and request ID in access-controlled audit/logs. |
| Outbox publish or notification provider fails after order commit | Keep the committed order, stock reservation, and outbox event. Record delivery attempt and retry state; do not roll back or cancel the order because notification failed. | Reject no accepted order; notification status remains queued/delayed/failed as defined by the API mapping. | Retry delivery with exponential backoff and the same event/delivery identity. Deduplicate locally and use provider idempotency where supported; route exhausted attempts to a dead-letter queue. | Oldest outbox age, queued/retry/dead-letter counts, attempt count, provider latency/error category, event ID, and correlation ID. Redact recipient address, message body, and provider credentials. |
| Required database or identity configuration/dependency unavailable at startup or readiness | Do not accept business writes until dependencies/configuration are usable. Existing durable data remains unchanged. | Readiness returns unavailable and traffic is not routed; liveness remains healthy if the process is running. Requests that reach an unready instance receive safe `503`. | Client retries transient `503` with backoff; order submissions reuse their idempotency key. | Readiness probe and dependency status, configuration key name (never value), startup error category, and alert; do not expose connection strings, issuer secrets, or token claims. |
| Request exceeds body limit or rate limit | Nothing; reject before parsing/business work where possible. | Return `413 CONTENT_TOO_LARGE` or `429 RATE_LIMITED` with `Retry-After`. | For `413`, reduce payload before retrying. For `429`, retry after the supplied delay with jitter; mutations keep the same idempotency key. | Counters by route and limit class, request ID, body byte count (not body content), and source/actor bucket with privacy controls. |

## Test layers

### Unit tests: domain rules without infrastructure

Use fixed clocks, deterministic IDs, and fake ports. Unit tests should cover:

- Order accepts only unique, positive-quantity lines from one eligible shop; snapshots listing title/price and never trusts client price or customer ID.
- Collection requires only its selection; local delivery requires valid recipient/contact/address data and an allowed shop fulfilment option.
- Order state machine allows `confirmed -> fulfilling/cancelled` and `fulfilling -> fulfilled/cancelled`, rejects all other/terminal transitions, and applies the correct reservation release/commit intent.
- Authorization policies distinguish role from ownership for shop, listing, inventory, order fulfilment, notification status, and administrator onboarding review/decision.
- Idempotency canonicalization treats property ordering consistently, includes fulfilment data, replays the same request, and rejects a different payload under the same key.
- Validation bounds for IDs, listing fields, quantities, order-line count, transition reason, idempotency key, page size, body size, and text lengths.

### PostgreSQL integration tests: constraints and transaction behavior

Run against the supported PostgreSQL version with a clean schema/migration chain. Verify:

- Foreign keys and composite owner/shop relationships reject a listing assigned to another seller's shop and an order item assigned to a different order/shop/listing.
- Check/unique constraints reject negative or over-reserved quantities, duplicate public references, duplicate order lines, invalid idempotency result shape, and duplicate scoped idempotency keys.
- A confirmed order, item snapshots, inventory reservations, initial state history, idempotency outcome, and outbox event commit together. Inject a failure at each write boundary and assert all business writes roll back.
- Two concurrent requests for the last unit cannot oversell. A multi-line request that cannot reserve every line leaves no partial reservation.
- Repeated idempotency submissions create at most one order/reservation; a same-key changed payload is rejected. Expiry cleanup does not remove a record before its advertised retention window.
- Notification retry updates delivery/outbox state without changing the order, and unique event/recipient/channel constraints prevent duplicate delivery work.

### API contract tests: externally visible behavior

Validate the OpenAPI 3.1 file and resolve every `$ref`. Exercise the HTTP boundary with representative customer, owning seller, non-owning seller, administrator, and unauthenticated actors:

- **Complete order flow:** approve a seller application; create and publish a listing; set available stock; browse the published listing; submit a collection order and a separate local-delivery order; assert each response contains the correct fulfilment details and confirmed status; verify stock reservations and order retrieval; transition one order through fulfilment; observe the corresponding notification status. The customer and owning seller can read only the delivery data required for their roles.
- Seller application submit/review/approve/reject; pending-state conflicts, audit data, seller-role/shop provisioning, and non-administrator denial.
- Unauthorized seller fulfilment attempts and invalid/stale order transitions return the documented response with no order-state, history, or inventory mutation.
- Listing create/edit/publish and inventory adjustment enforce route-parent matching and seller ownership; public catalogue exposes only published listings and coarse availability.
- Customer submits both collection and local-delivery examples; the server rejects cross-shop orders, unavailable stock, unsupported delivery modes, and out-of-area addresses using stable error codes.
- Order retrieval and notification-status reads return only resources/data visible to that actor; delivery personal data is visible only to the customer and authorized shop seller.
- Same-key same-request replay, different-request key conflict, valid and invalid state transitions, malformed IDs/JSON, 413 body limit, 429 rate limit and `Retry-After`, and consistent problem response shape.
- Verify server failures do not expose stack traces, SQL, tokens, private addresses, or provider diagnostics. Check logs as well as HTTP responses for redaction.

## Health, readiness, and operations

Expose separate probes at `/health/live` and `/health/ready` on a private/internal interface:

- **Liveness** reports that the process/event loop is alive. It must not depend on database, identity provider, or notification provider availability; otherwise a transient dependency outage can cause restart loops.
- **Readiness** reports whether the instance can safely accept the routes it serves. Require valid startup configuration and the database for persistent marketplace work. If the identity verification dependency is unavailable and no valid cached key material permits verification, protected operations are not ready. Notification-provider outage should not make order APIs unready because committed events are queued for retry; notification worker readiness is reported separately.

Probe responses are minimal (`200`/`503` and optionally a stable component code) and never contain secrets, connection strings, user data, or detailed dependency errors.

Use the [structured logging and correlation policy](../observability/logging.md) for the HTTP field allowlist, severity levels, request ID validation, and redaction rules. Propagate `request_id` through the order transaction, outbox event, notification worker, and provider call where practical. Do not log request/response bodies, authorization headers, raw idempotency keys, delivery address/phone, message content, or secrets.

Start with these bounded-cardinality metrics: `orders_submitted_total{outcome}`, `order_transaction_rollbacks_total{reason}`, `inventory_stock_conflicts_total`, `idempotency_replays_total`, `idempotency_key_conflicts_total`, `notification_delivery_attempts_total{outcome}`, `notification_delivery_failures_total{reason}`, `outbox_oldest_unpublished_seconds`, and `notification_dead_letter_total`. Do not use customer, order, listing, or raw error text as metric labels. Alert on sustained readiness failure, rising rollback/stock-conflict rates, outbox age, and notification dead letters. An operator must be able to trace a safe request/correlation ID across API, transaction, outbox, and delivery logs without seeing customer credentials or delivery details.

## Local verification

The repository has a Node test runner and a PostgreSQL migration baseline. `node --test --test-concurrency=1` runs unit and HTTP tests; setting `TEST_DATABASE_URL` to a dedicated database whose name contains `test` enables real PostgreSQL migration, constraint, transaction, and authenticated API checks. `python -m openapi_spec_validator docs/api/openapi.yaml` validates the HTTP contract. Keep unit, database integration, API contract, and OpenAPI validation checks separate in CI so failures identify the layer that regressed.
