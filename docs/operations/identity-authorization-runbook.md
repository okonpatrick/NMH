# Identity and authorization runbook

## Local development flow

1. Set `APP_ENV=development`, a loopback `DATABASE_URL` targeting `nmh_dev`, and a non-secret development `AUTH_TOKEN_SECRET` of at least 32 bytes. Run `npm run db:migrate` and `npm run db:seed`. The seed is deterministic and contains fictional customer, seller, and administrator records only; it does not provide passwords.
2. Obtain a development credential only through the supported API: register with `POST /v1/identity/register`, then sign in with `POST /v1/identity/sign-in`. Registration creates a customer. To grant that registered account a local-only seller or administrator role, run the guarded provisioning command from the same local `nmh_dev` configuration:

   ```powershell
   $env:LOCAL_ROLE_EMAIL = "developer@example.test"
   $env:LOCAL_ROLE = "seller" # or administrator
   npm run db:grant-local-role
   ```

   The command accepts only `seller` or `administrator`, requires explicit `APP_ENV=development`, and refuses non-loopback databases or a database other than `nmh_dev`. It updates only an existing active account and uses parameterized SQL. Sign in again afterward so Identity resolves the new role. Never add a role through a public request or forge a token.
3. Send the returned bearer token only in `Authorization: Bearer <token>`. Do not put tokens in source, query strings, logs, screenshots, or tickets.

## Investigating denials safely

Every response includes `X-Request-ID`. Preserve that value, route, status, and stable problem `code` when investigating. Search structured logs by `request_id`; safe fields include `event`, `route`, `status_code`, `failure_category`, `outcome`, and `resource_type`. Do not request or log passwords, tokens, authorization headers, `DATABASE_URL`, request bodies, or SQL errors.

- `401 UNAUTHENTICATED`: credential is absent, malformed, expired, invalid, or maps to an inactive account. Sign in again through the supported endpoint; verify `AUTH_TOKEN_SECRET`, issuer/audience, and account status without exposing values.
- `403 FORBIDDEN`: authentication succeeded but the current Identity role lacks the route capability. Confirm role assignments through the local seed/admin workflow; do not work around it with a client role claim.
- `404 NOT_FOUND` on a seller resource: it may be absent or intentionally hidden because the seller does not own the shop/listing. Confirm the authenticated actor and path parent/child IDs; do not disclose which condition occurred.
- `422 VALIDATION_FAILED`, including `INVALID_PAGE_CONTROL`: correct the field errors or request cursor and retry as a new request. No partial listing write should have occurred.
- `503 TEMPORARILY_UNAVAILABLE`: check database reachability and safe configuration names in startup/readiness logs. Do not print the connection string.

## Verification

Run `npm test` for role-policy, authentication, ownership, malformed-input, and HTTP-boundary tests. Set `TEST_DATABASE_URL` to an isolated PostgreSQL database whose name contains `test`, then rerun `npm test` to execute migration-backed constraint and full HTTP integration coverage. The test suite creates a temporary schema and removes it afterward.

## Known limitations and deferred decisions

- Seller management routes currently authorize against `shops.owner_user_id`. Although the schema supports `shop_memberships` managers, delegated manager capabilities are not implemented or exposed by seller routes.
- Account recovery, password reset, refresh tokens, MFA, external identity providers, and automated role-provisioning workflows are deferred. Do not treat them as available.
- Administrator access is restricted to named application-review operations. There is no general administrator bypass for seller-owned shops or listings.
