# ADR 0002: Use relational persistence

- **Status:** Accepted
- **Date:** 2026-12-14
- **Review date:** 2027-06-14

## Context

The marketplace links users, seller shops, listings, stock, and orders. Their ownership and lifecycle rules must remain consistent when concurrent requests update the same data.

## Decision

Use PostgreSQL as the target relational database for persistent marketplace data. The Node application uses the `pg` driver, validates `DATABASE_URL` through the configuration boundary, and checks connectivity before accepting requests. The initial relational baseline is managed by append-only SQL migrations. Model module-owned records with explicit keys and use foreign keys, uniqueness, check constraints, and transactions for invariants that belong in the database as well as in domain logic.

## Alternatives considered

- **Document database:** Not selected for the initial system. Flexible documents do not remove the need to enforce relationships and concurrent stock/order invariants, and would make those constraints less direct for this domain.
- **SQLite as the production database:** Not selected. It is useful for lightweight local tools, but PostgreSQL better represents the expected concurrent order and stock writes in the target application.

## Consequences

- **Benefit:** Relational constraints help prevent dangling ownership and duplicate records; ACID transactions support consistent order and inventory changes.
- **Cost:** The application must manage schema migrations and relational schema evolution. Local development and tests need a supported PostgreSQL setup or a compatible test environment.
- Each module remains the authority for its data. A foreign key or transaction is an integrity mechanism, not permission for another module to query or mutate its tables directly.

## Verification

The PostgreSQL baseline and real-database checks are documented in [database setup and migrations](../database/migrations.md); verify them with `npm run db:migrate`, `npm run db:status`, and `TEST_DATABASE_URL=<dedicated-test-database> npm test`.
