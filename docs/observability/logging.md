# Structured logging and request correlation

The HTTP service writes one JSON record per log event to stdout/stderr. Every record produced by the service logger contains `timestamp` (UTC ISO-8601), `level` (`info`, `warn`, or `error`), and `service` (`neighbourhood-market-hub`), followed by an event-specific `event` and approved fields. The logger allowlists event fields; arbitrary properties are discarded.

`LOG_LEVEL` is a minimum severity for ordinary events. The required `http.server_started` and `http.request_completed` events are always emitted at their assigned severity, even when it is below that threshold; choosing `warn` or `error` therefore does not hide startup confirmation or completed-request records.

## Request correlation

`X-Request-ID` accepts a UUID in the standard 8-4-4-4-12 hexadecimal form. Valid inbound IDs are normalized to lowercase. Missing or invalid values are replaced with a generated UUID. The active value is returned in `X-Request-ID` on HTTP responses and is logged as `request_id`; treat it only as a correlation token, never as identity or authorization.

Every completed response emits `http.request_completed` with `request_id`, `http_method`, a route template (for example `/v1/orders/{id}`), `status_code`, and `duration_ms`. It never logs the raw path, query string, or request body. Responses below 400 log at `info`, 4xx responses at `warn`, and 5xx responses at `error`, except a `503` from `/health/ready`, which is `warn` to avoid repeated error-level probe logs. The separate `database.readiness_failed` error event is emitted on transition to not-ready, and `database.readiness_recovered` marks recovery.

## Events and allowed fields

| Event | Level | Additional approved fields |
| --- | --- | --- |
| `http.server_started` | `info` | `environment`, `host`, `port` |
| `config.validation_failed` | `error` | `config_key`, safe validation `reason` |
| `database.startup_failed`, `database.readiness_failed`, `database.idle_client_error` | `error` | `request_id` when available, `dependency`, sanitized `error_code` |
| `database.readiness_recovered` | `info` | `request_id`, `dependency`, `outcome` |
| `http.unhandled_error` | `error` | `request_id`, sanitized `error_code` |
| `http.request_completed` | status-based | `request_id`, `http_method`, route template, `status_code`, `duration_ms` |
| `identity.registration_failed`, `identity.sign_in_failed` | `warn` | `request_id`, `outcome`, safe `failure_category` |
| `identity.request_failed` | `error` | `request_id`, `outcome`, safe `failure_category`, sanitized dependency `error_code` when available |

The allowlist also reserves `outcome`, `dependency`, `order_reference`, `stock_conflict_id`, and `notification_work_id` for future events. Only add bounded, business-safe identifiers after reviewing their source and privacy implications. Do not log full order IDs when a public reference suffices.

## Redaction policy

Never log passwords, password hashes, `AUTH_TOKEN_SECRET`, issued tokens, `DATABASE_URL`, authorization/cookie headers, raw exception messages or stacks, SQL text/parameters, request/response bodies, idempotency keys, email/phone/address data, or order-line details. Identity failure categories are bounded values (for example `validation`, `invalid_credentials`, `account_unavailable`, or `dependency_failure`); they never include submitted values. Use sanitized error codes and stable event names instead of exception text. Client correlation IDs are accepted only in the UUID format and must not be used to carry other data. Keep log access and retention appropriate to operational metadata.

## Verification

Run `npm test`. The HTTP tests check accepted/generated correlation IDs, response headers, templated routes, status-based severity, completion fields, and filtering of unapproved log properties. Startup/configuration and database failure paths are checked for event types and secret-safe diagnostics.
