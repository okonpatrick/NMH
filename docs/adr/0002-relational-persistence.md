# ADR 0002: Use relational persistence

- **Status:** Accepted
- **Date:** 2026-12-14
- **Review date:** 2027-06-14

## Context

The marketplace links users, seller shops, listings, stock, and orders. Their ownership and lifecycle rules must remain consistent when concurrent requests update the same data.

## Decision

Use PostgreSQL as the target relational database for persistent marketplace data. This is a design choice; this ADR does not add a database server, driver, schema, or deployment configuration. Model module-owned records with explicit keys and use foreign keys, uniqueness, check constraints, and transactions for invariants that belong in the database as well as in domain logic.

## Alternatives considered

- **Document database:** Not selected for the initial system. Flexible documents do not remove the need to enforce relationships and concurrent stock/order invariants, and would make those constraints less direct for this domain.
- **SQLite as the production database:** Not selected. It is useful for lightweight local tools, but PostgreSQL better represents the expected concurrent order and stock writes in the target application.

## Consequences

- **Benefit:** Relational constraints help prevent dangling ownership and duplicate records; ACID transactions support consistent order and inventory changes.
- **Cost:** The application must manage schema migrations and relational schema evolution. Local development and tests need a supported PostgreSQL setup or a compatible test environment.
- Each module remains the authority for its data. A foreign key or transaction is an integrity mechanism, not permission for another module to query or mutate its tables directly.

## Verification

When persistence is implemented, verify ownership foreign keys and uniqueness constraints reject invalid references and duplicate idempotency keys; verify an order/inventory transaction rolls back as one unit.
