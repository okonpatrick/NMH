# ADR 0006: Authorize by capability and resource ownership

- **Status:** Accepted
- **Date:** 2026-12-14
- **Review date:** 2027-06-14

## Context

Authentication establishes who is making a request; it does not grant access to every shop, listing, stock record, profile, or order. The marketplace needs explicit role capabilities and ownership checks while retaining the current modular-monolith boundaries.

## Decision

Require both an allowed role and, for private resources, an authoritative ownership or relationship check. The HTTP boundary authenticates the request and passes an immutable actor context. The owning application module enforces its role permission and resolves the resource relationship before returning private data or changing state. Shops owns seller-to-shop membership and `mayManageShop(actorId, shopId)`; Catalogue and Inventory call that Shops contract for seller operations. Orders uses Shops authorization for seller fulfilment. Never authorize from a client-supplied actor, owner, seller, shop, or parent ID.

### Capability matrix

| Area | Customer | Seller | Administrator |
| --- | --- | --- | --- |
| **User profiles** | Read and update own permitted profile fields; denied access to another user's private profile and all credential data. | Same own-profile access; no access to another user's private profile or credentials. | May perform explicitly named, audited account-support actions on minimum necessary profile fields; no password or token access and no unrestricted impersonation. |
| **Seller shops** | Read public active shop information and submit/read own seller application; cannot view private shop data or decide applications. | Read public shops; apply for a shop and manage only shops for which Shops confirms membership and active status. Cannot approve own application or access another seller's private shop. | Review, approve, reject, or moderate only through explicit audited administration operations; cannot bypass the Shops service or impersonate an owner. |
| **Catalogue listings** | Browse published listings and details intended for public display; cannot create or change listings. | Browse public listings and create, edit, publish, pause, or remove listings only within a shop Shops confirms they may manage. Cannot change another seller's listing. | May use explicit audited moderation operations; does not gain seller ownership or edit as the seller. |
| **Stock operations** | See coarse public availability only; cannot read exact quantities or adjust stock. | Read and request stock adjustments only for listings in a shop they may manage. Inventory validates adjustments against reservations; sellers cannot set reserved or available quantities directly. | May perform an explicitly audited correction with Inventory; cannot bypass Inventory invariants or alter another seller's records through a generic admin route. |

An unlisted role/action combination is denied by default. A customer who also sells must act with the applicable role, and role possession never replaces the resource ownership check.

### Seller association and enforcement

A user becomes a seller by submitting an application. An administrator approves or rejects it through Shops. Approval creates or activates the shop and its seller membership in Shops and requests the corresponding platform seller role grant from Identity. The applicant cannot grant that role or choose the authoritative shop owner in request data. Pending, rejected, suspended, or inactive shops do not permit seller mutations.

The administrator review operation is read-only with respect to application state but writes a protected review audit event. Approval or rejection locks the pending application and commits its decision, actor, reason, timestamp, audit event, and—on approval only—the seller role, active shop, and owner membership in one database transaction. A repeated identical decision returns the persisted result without a second audit/provisioning action; a conflicting decision returns a stable conflict. No general administrator bypass is added to seller-owned routes.

For every seller operation, resolve the resource through its owning module and verify its actual shop relationship and Shops membership. For nested routes, verify that the supplied parent ID matches the resolved child. In particular, a seller must not read or change another seller's protected shop, listing, stock, order, or fulfilment state, even when they know its identifier. Perform authorization and mutable-state checks in the transaction or conditional write that commits a mutation.

Seller shop creation uses the verified actor as the owner and creates the owner membership in the same transaction. Private shop reads filter by both shop ID and owner ID; profile updates include both identifiers and the active-state requirement in the same conditional `UPDATE`. A missing, foreign, or unavailable shop returns the same `404`. The seller shop routes are seller-only; administrator application review and decisions stay on separate named routes and do not grant an owner bypass.

## Alternatives considered

- **Role-only authorization:** Rejected because all sellers share the seller role; it would allow one seller to act on another seller's resources.
- **Trust resource/actor IDs supplied by clients:** Rejected because request fields are untrusted and cannot establish ownership.
- **One centralized authorization service or duplicated checks in routes:** Rejected for the initial monolith. The resource-owning module has authoritative relationships and rules; shared role/context contracts may be reused, but decisions remain at the owning boundary.

## Consequences

- **Benefit:** Role permissions and per-resource ownership are explicit, testable, and colocated with authoritative module data.
- **Cost:** Protected operations need relationship lookups and cross-module service contracts. Tests must cover both an allowed owner and a same-role non-owner.
- Administrative exceptions are named, least-privilege operations with actor, target, action, reason, timestamp, and outcome in an access-controlled audit record.

## Security-sensitive failures

Return `401 UNAUTHENTICATED` for missing or invalid authentication and `403 FORBIDDEN` when an authenticated actor lacks the required role. Return the same `404 NOT_FOUND` for a missing resource and a private resource outside the actor's scope to reduce enumeration. Use stable `409` codes for domain conflicts. Return generic `500 INTERNAL_ERROR` or `503 TEMPORARILY_UNAVAILABLE` for unexpected or dependency failures. Never include token claims, credential details, ownership explanations, SQL, database messages, or stack traces in client responses.

## Verification

For each protected operation, test an authorized actor, an authenticated wrong-role actor, and a same-role actor who does not own the resource. Assert that denied attempts make no state change; nested parent/child mismatches must also be denied. Check that hidden resources use the same `404` body as missing resources and that no response contains credential, database, or internal authorization details.
