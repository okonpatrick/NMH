# ADR 0007: Implement local registration and sign-in

- **Status:** Accepted
- **Date:** 2026-12-14
- **Review date:** 2027-06-14
- **Supersedes:** The authentication-provider choice in [ADR 0005](0005-authentication-and-identity.md)

## Context

The public API needs registration and sign-in before protected marketplace endpoints are implemented. The accepted task requires local one-way password derivation. A separate identity service is not justified for this modular monolith, and the earlier OIDC-only decision does not provide the requested registration behavior.

## Decision

Identity owns local user credentials and public registration/sign-in operations. Registration accepts a display name, email, and password and always grants only the `customer` role; seller and administrator roles are never accepted from a public request. Seller role grants remain part of the Shops administrator-approval workflow. The database stores a per-user scrypt-derived hash in `user_credentials`, never a plaintext password. Use scrypt with `N=32768`, `r=8`, `p=1`, a random 16-byte salt, and a 64-byte derived key. Do not log, return, or otherwise persist submitted passwords.

Sign-in returns a locally signed HS256 bearer JWT with a 15-minute lifetime. The key comes from `AUTH_TOKEN_SECRET`, must be at least 32 bytes, and is supplied through local environment configuration or a deployment secret manager. Do not persist or log the signing key or issued tokens. Registration does not return a token. No refresh token is issued; the user signs in again when the access token expires.

The HTTP adapter validates and parses requests, calls Identity with the request body, and returns only a public identity or the sign-in token response. For protected routes, the HTTP boundary validates token algorithm, signature, issuer, audience, and time claims, then resolves the subject to an active user and current roles through Identity. It passes an immutable actor context to application services. A token's role claims do not replace current account-status/role checks or resource ownership checks in the owning modules.

Use the stable `application/problem+json` error contract. Malformed JSON and unsupported content have generic `400`/`415` responses; field errors use `422`; duplicate registration returns `409 ACCOUNT_UNAVAILABLE`; every unknown, suspended, or wrong-password sign-in returns the same `401 INVALID_CREDENTIALS`. These responses do not include submitted credentials, account lookup details, authorization internals, SQL, or database messages. Log failed identity operations with a correlation ID, outcome, and allowlisted failure category only.

## Alternatives considered

- **External OpenID Connect only:** Superseded because it does not implement the required public password registration and sign-in APIs.
- **Store plaintext or reversibly encrypted passwords:** Rejected because credentials must not be recoverable from the application database.
- **Long-lived tokens or refresh tokens:** Rejected for the initial release; a short access-token lifetime limits exposure while refresh/revocation requirements remain undefined.
- **Separate identity service:** Rejected because it adds deployment and network boundaries without an independent scaling or operational need.

## Consequences

- **Benefit:** Registration, credential storage, and sign-in stay behind the existing Identity module boundary and use no external identity dependency.
- **Cost:** The application now owns password verification, signing-key rotation, abuse protection, and account-recovery design. Rate limiting and recovery flows are prerequisites for production exposure; no production readiness is implied by implementing these endpoints.
- The database credential table is separate from profile data and enforces the stored scrypt format. API and log contracts must remain credential-free.
- Protected routes apply authentication and broad role guards before module dispatch; per-resource ownership verification remains with the owning service.

## Verification

Run `npm test` to cover registration and sign-in HTTP contracts, malformed and unsupported request content, role-field rejection, duplicate accounts, hash-only persistence, indistinguishable invalid credentials, token signature/claims/lifetime, and log redaction. With a dedicated `TEST_DATABASE_URL`, the PostgreSQL integration test verifies credential foreign-key and hash-format constraints.
