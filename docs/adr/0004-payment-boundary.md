# ADR 0004: Keep payment outside the initial marketplace scope

- **Status:** Accepted
- **Date:** 2026-12-14
- **Review date:** 2027-06-14

## Context

Orders need a future way to relate an order lifecycle to payment, but the current project is focused on marketplace foundations and has no payment provider or payment requirements.

## Decision

Payment processing is not part of this project. Do not implement payment capture, authorization, refunds, payment-provider calls, or storage/handling of payment credentials. Treat any later payment capability as an external integration behind a dedicated adapter/service boundary. Orders may define a future payment-pending state or integration contract only when a separately reviewed requirement needs it; no provider-specific behavior belongs in the order domain.

## Alternatives considered

- **Capture payment as part of order submission now:** Rejected because it introduces external-provider, failure, reconciliation, and sensitive-data obligations outside this task's scope.
- **Store payment credentials in the marketplace database:** Rejected because it unnecessarily increases exposure of protected data and compliance responsibilities.
- **Couple Orders to a specific provider:** Rejected because there is no selected provider and this would make provider behavior part of the domain model.

## Consequences

- **Benefit:** The initial application does not collect or retain payment credentials and has no payment-provider runtime dependency.
- **Cost:** An order is not a paid transaction; a real checkout cannot be offered until payment requirements, provider integration, and failure/reconciliation behavior receive a separate decision.
- A future integration should use the provider's hosted/tokenized flow where appropriate, keep credentials at the provider, and exchange only the minimum non-sensitive references needed by the application.

## Verification

Search the initial implementation for payment capture/provider calls and payment credential persistence: none should exist. Any future change must first revise or supersede this ADR.
