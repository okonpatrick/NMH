# ADR 0001: Start as a modular monolith

- **Status:** Accepted
- **Date:** 2026-12-14
- **Review date:** 2027-06-14

## Context

Neighbourhood Market Hub is establishing its first marketplace workflows. The team needs to keep development and deployment straightforward while ensuring identity, shops, catalogue, inventory, orders, and notifications have clear ownership boundaries.

## Decision

Build one deployable application with explicit internal modules, module-owned business rules and persistence, and one-directional dependencies through service interfaces and domain events. Modules must not directly access another module's tables. Keep the application independently runnable for local development; do not introduce service infrastructure before it is needed.

## Alternatives considered

- **Independently deployed services:** Rejected initially. Separate deployment, networking, observability, and distributed data consistency create operational and development costs before independent scaling or release needs are established.
- **Unstructured monolith:** Rejected. It is initially simple to deploy, but unrestricted cross-module calls and shared data ownership would make business rules difficult to find and change safely.

## Consequences

- **Benefit:** One application is simple to run, test, and deploy; local workflows can exercise module contracts without remote infrastructure.
- **Cost:** Modules share a release and runtime. Teams must enforce boundaries in code review and tests; a future extraction will require replacing in-process calls and coordinating data ownership.

## Review triggers

Reconsider this choice if a module repeatedly needs independent releases, or if sustained and measured load requires scaling one module independently and the operational cost is justified. These are evaluation triggers, not commitments to extract.

## Verification

Review the dependency map in `MARKETPLACE-DOMAIN.md`: interactions should use the named module interfaces or events, with no cross-module table access.
