# Health, readiness, and operational counters

Keep the probe and metrics endpoints on a private/internal interface. They return only stable status or aggregate counters; they do not expose credentials, connection details, stack traces, or user data.

## Endpoints

| Endpoint | Meaning | Response |
| --- | --- | --- |
| `GET /health/live` | The process can answer HTTP requests. It does not check PostgreSQL or other optional dependencies. | `200 {"status":"live"}` |
| `GET /health/ready` | The service can accept work requiring PostgreSQL. The connection check is bounded to one second. | `200 {"status":"ready"}` or `503 {"status":"not_ready","dependency":"database"}` |
| `GET /health/metrics` | Snapshot of low-cardinality counters held by this process. | `200` with aggregate JSON counters |

Health and readiness responses include the `X-Request-ID` correlation header. Use that value to find the corresponding `http.request_completed` record. Database failure and recovery logs use the same request ID, a safe `dependency` category, and a sanitized error code. A continuous outage emits `database.readiness_failed` once on transition to not-ready, then once again only after recovery and a subsequent failure; counters still advance for every failed check.

## Counters

`/health/metrics` returns `requests_total`, `request_outcomes` (`success`, `client_error`, `server_error`, and `other`), and `readiness` (`state`, `checks_total`, `ready_total`, `not_ready_total`, and `database_failures_total`). `state` is `unknown` before the first readiness check. A metrics response is a snapshot taken before that request completes, so its own request is included in the next snapshot.

These counters are in-memory and per process: they reset on restart and are not aggregated across instances. Keep the endpoint private and aggregate or scrape each instance through the deployment's internal monitoring path. Do not use customer, order, listing, request, or raw error values as metric labels.

## Operator checks

- If the process does not respond, check process/container and network health. If it failed before listening, inspect structured startup logs: `config.validation_failed` points to invalid configuration; `database.startup_failed` points to initial PostgreSQL connectivity.
- If liveness is `200` but readiness is `503`, the process is alive but PostgreSQL is unavailable or the readiness query timed out. Use the safe failure log and `database_failures_total`; the response identifies only the `database` dependency.
- When readiness returns to `200`, `database.readiness_recovered` and `readiness.state: "ready"` show recovery. Compare readiness counters and request outcomes over time rather than interpreting one snapshot in isolation.

When marketplace behavior is implemented, extend the same bounded-cardinality approach with counters such as `orders_submitted_total{outcome}`, `inventory_stock_conflicts_total`, and `notification_delivery_failures_total{reason}`. Use fixed outcome/reason categories only, never resource IDs or personal data.

## Verification

Run `npm test`. HTTP tests cover live/readiness behavior with an unavailable database, a stalled readiness check, correlation IDs, safe response bodies and logs, transition logging, and request/readiness counters.
