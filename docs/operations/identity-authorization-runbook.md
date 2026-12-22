# Identity, authorization, and seller catalogue runbook

## Local development flow

1. Run `npm ci`. Set `APP_ENV=development`, a loopback `DATABASE_URL` targeting `nmh_dev`, and a non-secret development `AUTH_TOKEN_SECRET` of at least 32 bytes. Run `npm run db:migrate` and `npm run db:seed`. The seed is deterministic and contains fictional customer, seller, and administrator records only; it does not provide passwords.
2. Obtain a development credential only through the supported API: register with `POST /v1/identity/register`, then sign in with `POST /v1/identity/sign-in`. Registration creates a customer. To grant that registered account a local-only seller or administrator role, run the guarded provisioning command from the same local `nmh_dev` configuration:

   ```powershell
   $env:LOCAL_ROLE_EMAIL = "developer@example.test"
   $env:LOCAL_ROLE = "seller" # or administrator
   npm run db:grant-local-role
   ```

   The command accepts only `seller` or `administrator`, requires explicit `APP_ENV=development`, and refuses non-loopback databases or a database other than `nmh_dev`. It updates only an existing active account and uses parameterized SQL. Sign in again afterward so Identity resolves the new role. Never add a role through a public request or forge a token.
3. Send the returned bearer token only in `Authorization: Bearer <token>`. Do not put tokens in source, query strings, logs, screenshots, or tickets.

## Exercising seller shops and catalogue

The local SQL seed provides two fictional sellers, their separate shops, and five published listings for inspection and pagination. Seed users intentionally have no passwords. For authenticated requests, register two fresh local accounts through `POST /v1/identity/register`, then grant each account the seller role using the guarded local-only command below. Repeat with the second email:

```powershell
$email = "seller.one@example.test"
$env:LOCAL_ROLE_EMAIL = $email
$env:LOCAL_ROLE = "seller"
npm run db:grant-local-role
Remove-Item Env:LOCAL_ROLE_EMAIL, Env:LOCAL_ROLE
```

Sign in through the API. The secure prompt avoids putting the password in the command history; keep the returned token in a variable and never print it:

```powershell
$baseUrl = "http://127.0.0.1:3000"
$securePassword = Read-Host "Local account password" -AsSecureString
$credential = [System.Net.NetworkCredential]::new("", $securePassword)
$signInBody = @{ email = $email; password = $credential.Password } | ConvertTo-Json
$session = Invoke-RestMethod -Method Post -Uri "$baseUrl/v1/identity/sign-in" `
  -ContentType "application/json" -Body $signInBody
$sellerToken = $session.accessToken
$sellerHeaders = @{ Authorization = "Bearer $sellerToken" }
Remove-Variable securePassword, credential, signInBody, session
```

Create a shop and several listings through the seller API. Repeat with the second seller's token and unique slugs to populate a separate ownership scope:

```powershell
$shop = Invoke-RestMethod -Method Post -Uri "$baseUrl/v1/seller/shops" `
  -Headers $sellerHeaders -ContentType "application/json" `
  -Body (@{ name = "Example Market"; slug = "example-market" } | ConvertTo-Json)
$listing = Invoke-RestMethod -Method Post `
  -Uri "$baseUrl/v1/seller/shops/$($shop.id)/listings" `
  -Headers $sellerHeaders -ContentType "application/json" `
  -Body (@{
    slug = "apple-crate"; title = "Apple Crate"; description = "Fresh apples"
    unitPrice = "12.50"; currency = "NGN"
  } | ConvertTo-Json)
$page = Invoke-RestMethod -Uri "$baseUrl/v1/seller/shops/$($shop.id)/listings?pageSize=1" `
  -Headers $sellerHeaders
if ($page.page.nextCursor) {
  $cursor = [uri]::EscapeDataString($page.page.nextCursor)
  $nextPage = Invoke-RestMethod `
    -Uri "$baseUrl/v1/seller/shops/$($shop.id)/listings?pageSize=1&cursor=$cursor" `
    -Headers $sellerHeaders
}
```

Repeat listing creation with at least two unique slugs to exercise cursor continuation. `GET` with no status omits removed listings; `?status=removed` shows archived rows. Update with `PATCH` and `application/merge-patch+json`, then archive with `DELETE`; archive is a soft removal and does not change stock. A seller attempting to read or mutate the other seller's shop/listings receives the same `404 NOT_FOUND` as a missing resource. Duplicate shop/listing slugs return their documented `409` codes; malformed query controls return `400 INVALID_REQUEST`; invalid listing fields return `422 VALIDATION_FAILED`.

Use the listing ID returned from creation to exercise update and archive:

```powershell
Invoke-RestMethod -Method Patch `
  -Uri "$baseUrl/v1/seller/shops/$($shop.id)/listings/$($listing.id)" `
  -Headers $sellerHeaders -ContentType "application/merge-patch+json" `
  -Body (@{ title = "Orchard Apple Crate" } | ConvertTo-Json)

Invoke-WebRequest -Method Delete `
  -Uri "$baseUrl/v1/seller/shops/$($shop.id)/listings/$($listing.id)" `
  -Headers $sellerHeaders

Invoke-RestMethod -Uri "$baseUrl/v1/seller/shops/$($shop.id)/listings?status=removed" `
  -Headers $sellerHeaders
```

The first archive response is `204` with no body. Repeating it is also `204`;
the listing remains soft-removed and is omitted from default collection
results. Cross-seller archive attempts return `404 NOT_FOUND`.

## Investigating denials safely

Every response includes `X-Request-ID`. Preserve that value, route, status, and stable problem `code` when investigating. Search structured logs by `request_id`; persistence events include safe `operation`, `resource_type`, `outcome`, `failure_category`, `error_code`, and (for translated database failures) `database_error_code`. Do not request or log passwords, tokens, authorization headers, `DATABASE_URL`, request bodies, SQL, or database constraint names.

- `401 UNAUTHENTICATED`: credential is absent, malformed, expired, invalid, or maps to an inactive account. Sign in again through the supported endpoint; verify `AUTH_TOKEN_SECRET`, issuer/audience, and account status without exposing values.
- `403 FORBIDDEN`: authentication succeeded but the current Identity role lacks the route capability. Confirm role assignments through the local seed/admin workflow; do not work around it with a client role claim.
- `404 NOT_FOUND` on a seller resource: it may be absent or intentionally hidden because the seller does not own the shop/listing. Confirm the authenticated actor and path parent/child IDs; do not disclose which condition occurred.
- `400 INVALID_REQUEST`: correct malformed page size, filter, cursor, or request syntax.
- `422 VALIDATION_FAILED`: correct the field pointers; known database-constrained values use the same safe response. No partial listing write should have occurred.
- `409 SHOP_SLUG_UNAVAILABLE`, `LISTING_SLUG_UNAVAILABLE`, or `RESOURCE_CONFLICT`: resolve a duplicate slug or retry a concurrent operation only after checking the current resource state.
- `500 INTERNAL_ERROR`: use the request ID to find `persistence.operation_failed`; unknown persistence faults intentionally stay generic to clients. Check its sanitized error code and database health without logging SQL or request values.
- `503 TEMPORARILY_UNAVAILABLE`: check database reachability and safe configuration names in startup/readiness logs. Do not print the connection string.

## Verification

Run `node --test --test-concurrency=1` for role-policy, shop/listing validation, lifecycle, pagination, authenticated API, malformed-input, ownership, and safe persistence-error tests. Run `python -m openapi_spec_validator docs/api/openapi.yaml` to validate the contract. To run migration-backed relational constraints, duplicate translation, shop transaction rollback, and seller API integration checks using the isolated local PostgreSQL service, use the test-only connection below:

```powershell
npm run test:db:up
$secureTestPassword = Read-Host "POSTGRES_PASSWORD from compose.test.yaml" -AsSecureString
$testPassword = [System.Net.NetworkCredential]::new("", $secureTestPassword).Password
$env:TEST_DATABASE_URL = "postgres://postgres:$testPassword@127.0.0.1:55432/nmh_test"
Remove-Variable secureTestPassword, testPassword
npm run test:integration
Remove-Item Env:TEST_DATABASE_URL
npm run test:db:down
```

The prompt reads the disposable test-only password from `compose.test.yaml` without putting it in command history; the connection URL is kept only in the current process environment. The integration suite creates and removes a uniquely named temporary schema. Never set `TEST_DATABASE_URL` to a development or production database. If you use another dedicated PostgreSQL test instance, its database name must contain `test`.

For review submissions, commit and push the verified changes, ensure the tree is clean, then run `npm run verification:package`. Attach `docs/verification/nmh-verification-sources.zip` and its matching SHA-256 manifest. The archive is generated from the exact branch HEAD and contains complete tracked sources, including the shop, authorization, and PostgreSQL integration test files.

For a fresh complete-snapshot submission, commit the review changes, confirm
the working tree is clean, and run `npm run verification:package`. Submit the
generated archive together with
`docs/verification/nmh-verification-sources.sha256.txt` and the matching branch
HEAD commit. The contract matrix is
[catalogue-contract-review.md](../verification/catalogue-contract-review.md).

## Known limitations and deferred decisions

- Seller management routes currently authorize against `shops.owner_user_id`. Although the schema supports `shop_memberships` managers, delegated manager capabilities are not implemented or exposed by seller routes.
- Seller catalogue create/read/update/archive/publication actions and cursor browsing are implemented and covered. Public catalogue reads, inventory adjustment, order workflows, and notification delivery remain outside this verification runbook's implemented behavior.
- Account recovery, password reset, refresh tokens, MFA, external identity providers, and automated role-provisioning workflows are deferred. Do not treat them as available.
- Administrator access is restricted to named application-review operations. There is no general administrator bypass for seller-owned shops or listings.

See the [Month 2 Sprint 2 catalogue verification notes](../verification/sprint-month-02-2-catalogue-ownership.md) for the automated evidence and current test status.
