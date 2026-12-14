# ADR 0005: Authenticate requests with external OpenID Connect

- **Status:** Superseded by [ADR 0007](0007-local-identity-api.md)
- **Date:** 2026-12-14
- **Review date:** 2027-06-14

## Context

Protected marketplace operations need a reliable actor identity, while the application is a modular monolith with an Identity module. Building a separate identity service or storing application-managed passwords would add infrastructure and credential risk without a demonstrated need.

## Decision

Use an external OpenID Connect (OIDC) provider to authenticate users. Clients send a signed access token as a bearer token over TLS. The HTTP boundary validates its signature against the provider's published keys, issuer, audience, expiry, and required subject, then resolves the issuer/subject pair through Identity to an active internal user and that user's platform role grants. Construct an immutable actor context from that trusted result; do not treat client-supplied actor IDs or unverified token role claims as authority.

Access tokens should expire within 5–15 minutes. Refresh and revocation are provider-managed; the API does not issue or persist refresh tokens. Store no passwords or token material in the marketplace database. Persist only the internal user record and the minimum provider subject/issuer mapping needed to resolve identity. Cache public signing keys according to provider cache guidance and fail closed if a token cannot be verified.

The HTTP adapter passes the immutable actor context to application services. Identity owns account status and platform role grants; each owning business module remains responsible for authorization of its operation and resources. Role changes are read from Identity rather than trusted from client input, and account suspension prevents protected requests even when a token has not yet expired.

## Alternatives considered

- **Application-managed passwords and sessions:** Rejected for the initial release because secure password storage, recovery, MFA, session rotation, and revocation would become application responsibilities.
- **Long-lived self-issued JWTs:** Rejected because extended token lifetime increases the impact of credential theft and makes revocation harder.
- **Separate identity microservice:** Rejected because no independent deployment or scaling need is established; use the Identity module boundary within the existing monolith.

## Consequences

- **Benefit:** Authentication relies on a standard provider while keeping account mapping and authorization contracts inside the monolith.
- **Cost:** Protected routes depend on OIDC configuration and key discovery/cache behavior. Provider availability and revocation behavior must be addressed before production rollout.
- Bearer tokens must never appear in URLs, logs, database records, or error responses. Local development and tests must use an explicitly configured test identity mechanism rather than a production bypass.

## Verification

Before enabling a protected route, test rejection of missing, malformed, expired, wrong-issuer, wrong-audience, and invalid-signature tokens; verify valid tokens produce an internal actor context, and confirm token values are absent from logs and responses. Check that the HTTP adapter passes that context rather than request-supplied identity fields.
