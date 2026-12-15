# Authorization and validation matrix

The identity, authentication, and authorization decisions are recorded in [ADR 0007](../adr/0007-local-identity-api.md), [ADR 0005](../adr/0005-authentication-and-identity.md) (superseded), and [ADR 0006](../adr/0006-authorization-and-ownership.md). This document expands those decisions into the `/v1` request and validation policy. The HTTP boundary validates bearer credentials and broad role capabilities; each owning service must still implement resource ownership checks before protected business data or mutations are enabled.

This is the implementation policy for the `/v1` contract in [the API specification](../api/openapi.yaml), consistent with the [modular domain boundaries](../../MARKETPLACE-DOMAIN.md) and [relational model](../data-model.md). Apply the rules on every request, not just when rendering the client UI. A valid login proves actor identity; it does not prove access to a particular shop, listing, inventory record, order, or notification.

## Authorization decision sequence

1. For protected routes, validate the locally issued HS256 access token (algorithm, signature, expected issuer and audience, issue/expiry times) using the configured signing secret, then resolve the token subject to an active user and current roles through Identity. Derive an immutable actor context. Never accept actor IDs or roles supplied in the request body, query, or headers other than the verified bearer token.
2. Deny suspended/closed accounts and roles that are not allowed for the action. Administrator access is a separate, explicitly granted role; seller/customer roles do not imply administrator access.
3. Load the target resource through its owning module and check the actor-to-resource relationship there before mutation or returning private data. For nested paths, verify every supplied parent ID matches the actual child relationship.
4. Only then validate domain state and execute the operation. Recheck mutable state (shop status, order status, stock) within the same transaction or conditional write that commits the change.
5. Return the same `404 NOT_FOUND` for a nonexistent resource and a resource hidden because the caller lacks ownership, to prevent resource enumeration. Use `401` for missing/invalid identity, `403` for an authenticated actor lacking the required role, `409` for a state/idempotency conflict, and `422` for well-formed values rejected by domain validation.

## Permission matrix

`Allow` is conditional on the identity and ownership checks below. `Deny` means there is no route/permission for that role. A `404` may replace `403` for an out-of-scope resource as described above.

| Resource / action | Customer | Seller | Administrator |
| --- | --- | --- | --- |
| Shops: read public profile and fulfilment options | Allow, active public shops only | Allow | Allow |
| Shops: submit/read own onboarding application | Allow own application | Allow own application | Deny; administrator review is a separate operation |
| Shops: review a seller application | Deny | Deny; may read only own application status | Allow via `GET /v1/admin/shop-applications/{applicationId}` when application exists; review is read-only and records reviewer and timestamp |
| Shops: approve or reject a seller application | Deny | Deny; applicant cannot decide own application | Allow via `POST /v1/admin/shop-applications/{applicationId}/decision` only while status is `pending`; require explicit `decision` (`approve` or `reject`) and non-empty reason (1–500 chars). Approve creates/activates the shop, records its owner, and grants the seller role through the owning Identity/Shops services; reject leaves no active shop and preserves the application and decision history. |
| Shops: read/manage seller shop | Deny private management | Allow only where `shop.owner_user_id = actor.id`; manage profile only while shop is active (a pending shop may only be read) | Allow for an explicit support/moderation action; record actor and reason |
| Listings: browse/read published listing | Allow published listings only | Allow public listings; drafts/details only for an owned shop | Allow; moderation uses Catalogue-owned operation |
| Listings: create, edit, publish, pause, remove | Deny | Allow only when listing's `shop_id` is the requested shop AND that shop's owner is actor; shop must be active to publish | Allow only via explicit moderation operation; do not impersonate seller ownership |
| Inventory: read exact on-hand/reserved values | Deny; public catalogue exposes availability only | Allow only when listing belongs to a shop owned by actor | Allow only via explicit audited support operation |
| Inventory: adjust on-hand | Deny | Allow only for a listing in actor-owned active shop; Inventory validates delta against current reservations | Allow only via explicit audited correction operation |
| Orders: submit | Allow for authenticated customer; server sets customer ID | Deny in customer role; seller may order only if separately acting with customer role | Deny in administrator role; no implicit customer access |
| Orders: list/read details | Allow only own orders, `customer_user_id = actor.id` | Allow orders only if order's shop is owned by actor; delivery data restricted to fulfilment need | Allow only for an explicit audited support operation |
| Orders: request fulfilment transition | Deny | Allow only if order's shop is owned by actor and transition is permitted from current status | Deny by default; separate documented admin intervention only |
| Notifications: read order delivery status | Allow only for own order | Allow only for an order in actor-owned shop; do not disclose customer destination in status | Allow only for audited operational/support role |
| Notifications: send, retry, alter delivery work | Deny | Deny | Deny through public/admin API; Notifications worker owns delivery/retry operations |

### Required ownership checks for seller mutations

- **Shop:** compare the authenticated actor to the authoritative `shops.owner_user_id` for the requested `shopId`. Do not trust a seller ID in the payload. Onboarding approval and account role are separate checks; an approved shop must still be active for normal mutations.
- **Listing:** resolve the listing and verify both `listing.shop_id = path.shopId` and `shops.owner_user_id = actor.id`. Do not authorize using only the supplied listing ID, a client-supplied shop ID, or a seller role claim.
- **Inventory:** resolve Inventory's listing, then verify the listing's shop and shop owner as above. Only Inventory may apply quantity changes; reject adjustment if resulting on-hand would be negative or below reserved quantity.
- **Fulfilment/order:** resolve the order's actual `shop_id`, verify its owner equals actor, then validate the requested transition against the current persisted status. Never trust a client-supplied `shopId`, order owner, previous status, or `fromStatus`; perform the check and state update atomically.
- **Nested IDs:** a valid UUID is not proof of access. If a listing/order ID does not belong to the parent ID in the route, return the hidden-resource response and make no state change.

Administrators bypass seller ownership only for specifically named administrative actions. Every administrative mutation requires an administrator role, a reason, an audit record (actor, target, action, timestamp, outcome), and least-privilege access. Sensitive administrative reads are also audit-logged with actor, target, action, timestamp, and outcome. A generic admin flag or seller role must not create an unaudited bypass.

### Seller application review and decision

- **Review:** `GET /v1/admin/shop-applications/{applicationId}` requires a verified administrator role. It returns the application and its current status only; it does not change the application. Applicants may use their own seller application read operation, but cannot access the administrator route or another applicant's application.
- **Approve:** `POST /v1/admin/shop-applications/{applicationId}/decision` with `{ "decision": "approve", "reason": "..." }` requires an administrator, an existing `pending` application, and a non-empty reason. In one Shops-owned operation, record the approval and actor, create/activate the shop for the application owner, and request the seller role grant from Identity. Do not trust a submitted owner ID. Commit the decision, shop, and role grant as one application-level operation; a failure must leave the application pending and must not leave a partial shop or role grant. The operation must be idempotent so retries cannot create duplicates.
- **Reject:** The same operation with `{ "decision": "reject", "reason": "..." }` requires an administrator, a `pending` application, and a non-empty reason. Preserve the application and rejection decision; do not activate a shop or grant the seller role.
- **Audit and conflicts:** Record administrator actor ID, application ID, decision, reason, timestamp, and outcome in an access-controlled audit record. Never rewrite a completed decision. A repeat with the same decision may return the recorded result; a conflicting or stale decision against an already decided application returns `409 APPLICATION_ALREADY_DECIDED`. Missing or inaccessible application IDs return `404`; an authenticated non-administrator receives `403` (or the configured hidden-resource `404`) and causes no state change.
- **Walk-through:** For a pending application, an administrator reviews it, then approves with a reason; the audit records the actor and outcome, the shop is created for the applicant, and the seller role is granted. Alternatively, rejection records the reason and history while creating no active shop and granting no seller role. If the applicant or another non-admin calls the decision route, authorization denies it before mutation; the application remains pending and no shop, role grant, or decision audit entry is created.

## Untrusted-input validation matrix

Reject malformed JSON/encoding with `400 INVALID_REQUEST`; reject a validly parsed value that violates a schema or domain rule with `422 VALIDATION_FAILED` (or the specific `409` conflict described below). Never silently coerce input, trust client-calculated prices/availability, or expose database/stack diagnostics.

| Input | Boundary validation | Domain/database invariant |
| --- | --- | --- |
| Path/query identifiers | Parse IDs as canonical UUIDs; reject malformed IDs. Allow only declared query parameters. For opaque cursors, enforce length and signature/format, bind them to the original filter/sort, and reject tampering. | Resolve through the owning module; nested IDs must describe the same actual parent/child relationship. |
| Listing create/update | Require `slug` (2–120 lowercase alphanumeric/hyphen characters, no leading/trailing or repeated hyphen), non-empty trimmed `title` (1–140), `description` (0–5000), non-negative decimal `unitPrice` with at most two fractional digits, and uppercase three-letter `currency`. Disallow unknown properties; update requires at least one editable field. | Enforce per-shop slug uniqueness and price/currency rules. Ignore/forbid client-supplied status, owner, shop, availability, timestamps, or inventory. Publishing requires an active shop and Catalogue moderation policy. |
| Inventory adjustment | Require integer non-zero `delta` in `[-1,000,000, 1,000,000]` and a trimmed reason of 1–240 characters. | Atomic conditional update; new on-hand must be at least reserved and non-negative. Never permit a seller to set reserved/available directly. A concurrent failed adjustment returns a conflict. |
| Order body | Require 1–50 lines; each line has a UUID `listingId` and integer `quantity` in `1..99`; listing IDs must be unique. Reject unknown fields and an empty body. Require one `fulfilment` variant: `collection` needs only its discriminator; `local_delivery` needs recipient, E.164 phone, and complete address with ISO alpha-2 country. | All listings must be currently published, available, and from one active shop. Derive price/currency and customer from trusted data; reserve all requested stock atomically. Enforce delivery option, service area, and address validation. Failure creates no partially accepted order or reservation. |
| Transition request | Require JSON object with exactly `toStatus` (one of `fulfilling`, `fulfilled`, `cancelled`) and optional reason up to 240 characters. Reject client-provided `fromStatus`, actor, shop, or order status fields. | Only `confirmed -> fulfilling/cancelled` and `fulfilling -> fulfilled/cancelled` are allowed. `fulfilled` and `cancelled` are terminal. Recheck and write state/history atomically; invalid current-state transition returns `409 ORDER_STATE_CONFLICT`. |
| Administrator application decision | Require canonical UUID `applicationId`; JSON object with exactly `decision` (`approve` or `reject`) and trimmed, non-empty `reason` of 1–500 characters. Reject client-supplied applicant/owner IDs, roles, shop status, or audit actor. | Only a verified administrator may decide an existing pending application. The owning Shops operation records the decision/audit and handles the Identity role grant on approval; repeat is idempotent, a conflicting/stale decision returns `409 APPLICATION_ALREADY_DECIDED`, and failures must not partially approve. |
| Idempotency key | Require `Idempotency-Key`; 16–255 printable ASCII characters from `[A-Za-z0-9._~-]`. Reject missing, empty, whitespace/control, or oversized values. Hash a canonicalized request including fulfilment data. | Scope unique key by verified customer and operation. Same key + same request hash replays original status/body; same key + different hash returns `409 IDEMPOTENCY_KEY_REUSED`. Persist accepted and deterministic business rejection outcomes for at least 30 days. |
| Content / size | Require `Content-Type: application/json` (or the documented merge-patch media type on listing patch); reject unsupported content types, malformed UTF-8/JSON, excessive nesting, and unknown properties. Cap request body at **64 KiB** before parsing; cap page size at 100. | Apply per-route schema and business limits; do not increase limits based solely on client-supplied headers. |
| Free text / headers | Trim where specified, enforce character limits, reject control characters in names/slugs/keys, and encode output for its presentation context. Treat descriptions, reasons, delivery instructions, and search terms as untrusted text, never executable markup or SQL. | Use parameterized queries; apply output encoding at UI boundary. Validate delivery address against shop service coverage server-side. |

## Credential, configuration, privacy, and abuse controls

- **Environment configuration:** load `AUTH_TOKEN_SECRET`, database connection, and rate-limit settings from deployment environment or a secret manager. The signing secret must contain at least 32 bytes. Commit only non-secret examples/placeholders; `.env*` is ignored apart from approved example templates. Fail startup if required configuration is absent or invalid; never log secret values.
- **Credential handling:** Identity stores only per-user scrypt-derived password hashes; public registration grants only the customer role. Sign-in issues a 15-minute HS256 access token and no refresh token. Validate bearer tokens cryptographically on protected routes and never accept tokens in query strings or URLs. Do not log, persist, or echo access tokens, password hashes, passwords, signing keys, payment credentials, or authorization headers. Unknown and suspended accounts share the same sign-in failure response as incorrect passwords. Payment credentials/capture remain out of scope.
- **Log redaction:** use an allowlist of structured fields. Redact `Authorization`, cookies, tokens, idempotency keys, recipient phone, delivery address/instructions, email, and full request/response bodies. Log actor/resource IDs only where operationally needed, with access control and retention limits. Return opaque correlation IDs and stable problem codes, not SQL, stack traces, token claims, or provider errors.
- **Request size:** enforce the 64 KiB body limit at the HTTP edge and application parser; reject excess with `413 CONTENT_TOO_LARGE` using the standard problem body. Limit header length and JSON nesting; reject unsupported content encoding unless explicitly enabled.
- **Rate limits:** apply shared per-IP limits to anonymous catalogue reads and stricter per-actor limits to authentication-adjacent and write routes; enforce concurrency/attempt limits for order submission and inventory adjustments. Begin with configurable token buckets: anonymous reads 60 requests/minute/IP, authenticated reads 120/minute/actor, and mutations 30/minute/actor, with stricter limits for repeated failed attempts. Return `429 RATE_LIMITED` with `Retry-After`; do not rely on an in-memory per-process counter once multiple instances run. Tune using observed traffic and protect the backing store from distributed abuse.
- **Privacy/access:** expose only in-stock/out-of-stock publicly, not exact quantities. Return delivery personal data only to the order's customer and the seller who currently owns the order's shop, and only while needed for fulfilment. Notification status is recipient-scoped and excludes destination and provider details. Enforce TLS; define retention/deletion policy before production launch.

## Consistent outcomes

| HTTP status | Stable code | Use |
| --- | --- | --- |
| `400` | `INVALID_REQUEST` | Malformed JSON, invalid identifier syntax, unsupported content type, or missing required header. |
| `401` | `UNAUTHENTICATED` | Missing, invalid, expired, wrong-issuer, or wrong-audience token on a protected route; sign-in uses the separate stable `INVALID_CREDENTIALS` response. |
| `403` | `FORBIDDEN` | Authenticated actor lacks the required role for this action. |
| `404` | `NOT_FOUND` | Resource absent or intentionally hidden because it is outside actor scope. |
| `409` | Domain code | Idempotency key reused, stock race, uniqueness conflict, or state transition conflict. |
| `413` | `CONTENT_TOO_LARGE` | Request exceeds the configured body limit. |
| `422` | `VALIDATION_FAILED` | Parsed request violates a field or domain constraint. |
| `429` | `RATE_LIMITED` | Actor/IP limit exceeded; include `Retry-After`. |
| `500` | `INTERNAL_ERROR` | Unexpected server failure without internal detail. |
| `503` | `TEMPORARILY_UNAVAILABLE` | Temporary dependency failure; retry order with the same idempotency key. |

Use the API's `application/problem+json` shape: `type`, `title`, `status`, stable `code`, optional safe `detail`/`instance`, and field-level `errors` containing a JSON Pointer. Error bodies must not reveal whether a hidden resource belongs to another person.

## Verification checklist

For each mutation, test the allowed owner and same-role non-owner: the owner succeeds; the non-owner receives hidden `404` and database state remains unchanged. Also test wrong-role `403`, unauthenticated `401`, mismatched nested IDs, invalid/oversized input, each permitted and forbidden state transition, concurrent inventory underflow/oversell, idempotency replay versus changed payload, redaction of delivery information from logs, 413 body handling, and 429 `Retry-After`. When routes are implemented, encode these as authorization and request-validation tests at the API boundary and concurrency/invariant tests at the domain/database boundary.
