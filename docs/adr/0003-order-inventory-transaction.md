# ADR 0003: Make order confirmation and stock reservation atomic

- **Status:** Accepted
- **Date:** 2026-12-14
- **Review date:** 2027-06-14

## Context

An accepted order must not exist without its requested stock being reserved, and concurrent submissions must not reserve more stock than is available. The application starts as a modular monolith using relational persistence.

## Decision

For order submission, the Orders use case coordinates one database transaction that covers:

1. Claiming the customer's idempotency key and recording the order and immutable listing/price snapshot.
2. Asking Inventory, through its reservation service, to conditionally reserve the requested quantities.
3. Recording an outbox event for publication after commit.

Inventory alone owns stock quantities and applies an atomic availability check and reservation update (for example, a conditional update or row lock). A reservation failure, constraint failure, or order write failure rolls back the transaction, including the reservation and outbox row. A repeated idempotency key returns its original outcome without reserving twice; a conflicting payload for that key is rejected. Publish notifications/events only after commit, using the outbox so a process failure cannot silently lose a committed event. Delivery failure does not roll back an order.

## Alternatives considered

- **Create the order and decrement stock in separate transactions:** Rejected because failures between writes can leave an accepted order without reserved stock or decrement stock without an order.
- **Reserve stock asynchronously after accepting the order:** Rejected for the initial flow because it makes order acceptance provisional and requires compensating behavior when stock runs out.
- **Hold a distributed transaction across separately deployed services:** Rejected while the modules share one relational transaction boundary; distributed coordination adds complexity without a current service deployment need.

## Consequences

- **Benefit:** Order acceptance and stock reservation are all-or-nothing, while inventory rules remain owned by Inventory.
- **Cost:** The participating module services must join the use case's transaction and database. Keep the transaction short; perform external calls, including notification delivery, outside it.
- If modules are later deployed independently, replace this atomic boundary with an explicit reservation/confirmation workflow and compensations; do not pretend a local ACID transaction spans services.

## Verification

Add integration tests showing that insufficient stock creates no accepted order, two concurrent requests cannot oversell, a failed order write releases the reservation through rollback, and a duplicate idempotency key reserves stock only once.
