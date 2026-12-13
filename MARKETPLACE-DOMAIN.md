# Neighbourhood Market Hub: domain map

Neighbourhood Market Hub starts as a **modular monolith**: one deployable application with six internal modules. Modules have explicit owners and interact only through the service contracts and events below. A module must not read or write another module's tables directly.

## Actors and capabilities

| Actor | Capabilities |
| --- | --- |
| Customer | Browse published listings, submit an order, and view order and fulfilment updates for their own orders. |
| Seller | Apply to open a shop; manage listings and stock for shops they operate; accept and fulfil orders for those shops. |
| Administrator | Review seller onboarding and shop status, moderate listings, and manage account access. Administrative actions use the owning module's service rather than bypassing its rules. |

## Module ownership

Each business rule has one owner. Other modules request a decision or operation from that owner; they do not reimplement it.

| Module | Owns | Exposes / does not own |
| --- | --- | --- |
| **Identity** | Accounts, authentication, account status, and platform-level customer, seller, and administrator role grants. | Authenticated actor context and identity/role checks. Does not own seller onboarding approval or shop membership. |
| **Shops** | Seller applications and approval, shop profile and status, seller-to-shop membership, and the rule for whether an actor may manage a particular shop. | `mayManageShop(actorId, shopId)` and shop eligibility checks. Does not own listings or stock. |
| **Catalogue** | Listing details, price offered, and listing moderation/publication state. | Published listing/price lookup and seller listing commands. Calls Shops to check shop eligibility and seller authority; does not decide shop ownership or stock availability. |
| **Inventory** | On-hand, reserved, and available quantities; stock adjustments; and atomic reservation, release, and commit rules. | Stock-adjustment and reservation services. Calls Shops to authorize seller stock changes; does not publish listings or create orders. |
| **Orders** | Order submission and idempotency, immutable purchase/price snapshots, order state, and fulfilment transitions. | Customer and seller order services; emits order lifecycle events. Calls Catalogue for a purchasable listing/price and Inventory to reserve or release stock. Does not own stock counts or notification delivery. |
| **Notifications** | Delivery preferences, message formatting, delivery attempts, and retry/dead-letter handling. | An event consumer for order lifecycle events. Does not change order state or make order success depend on delivery success. |

Identity and request handlers pass an authenticated actor context to commands. The owning module still checks its own authorization and business rules; possession of an actor ID is not authorization.

## Permitted dependency map

Arrows show permitted calls or event flow. No other module-to-module dependency is allowed; shared database access is not an integration mechanism.

```mermaid
flowchart LR
    Shops -->|identity and role checks| Identity
    Catalogue -->|shop eligibility and seller authorization| Shops
    Inventory -->|authorize seller stock changes| Shops
    Orders -->|customer identity and role checks| Identity
    Orders -->|published listing and price| Catalogue
    Orders -->|reserve, release, or commit stock| Inventory
    Orders -->|authorize seller fulfilment actions| Shops
    Orders -.->|OrderSubmitted, OrderFulfilled, OrderCancelled| Notifications
```

`Identity` has no dependency on another domain module. `Shops` may request identity checks, but seller approval and shop membership remain Shops rules. Catalogue, Inventory, and Orders use the Shops authorization contract rather than copying its ownership checks. Notifications consumes events and never calls Orders to mutate its state. Keep events versioned and small: include the event ID, order ID, event type, and only the delivery data needed by the consumer.

## Primary workflows

1. **Seller onboarding:** Identity authenticates the applicant; Shops records the application and an administrator approves or rejects it. On approval, Shops records the shop and membership, then asks Identity to grant the platform seller role. Shop-specific authorization remains a Shops decision.
2. **Listing publication:** The seller submits a listing through Catalogue. Catalogue asks Shops to verify the seller may publish for an eligible shop, then applies its own content and moderation rules before making the listing visible.
3. **Stock adjustment:** The seller requests an adjustment through Inventory. Inventory asks Shops to verify shop membership, then records the adjustment and resulting quantities.
4. **Customer order submission:** Orders validates the customer actor, asks Catalogue for the current published listing and price, and asks Inventory to reserve the requested quantity. Orders then records its price snapshot and initial state and emits `OrderSubmitted`. A failed reservation does not produce a confirmed order.
5. **Fulfilment update:** Orders authorizes the seller through Shops and applies the order-state transition. It emits the resulting lifecycle event after the state change.
6. **Order notification:** Notifications consumes lifecycle events, deduplicates delivery by event ID, and records attempts. A delivery problem is retried independently and cannot roll back an accepted order or fulfilment transition.

## Normal flow

An approved seller publishes a listing and adjusts its stock. A customer submits an order for an available quantity. Orders obtains the listing price from Catalogue, reserves stock through Inventory, stores the order and price snapshot, and emits `OrderSubmitted`. The seller fulfils the order through Orders, which emits `OrderFulfilled`; Notifications delivers the customer updates.

## Failure and misuse examples

- **Unavailable stock:** Inventory cannot reserve the requested quantity. Orders does not confirm the order; it returns an unavailable-stock outcome. No notification claiming order acceptance is emitted.
- **Unauthorized seller access:** A seller attempts to change another shop's listing, stock, or order. The relevant command asks Shops to check membership; Shops denies it, and the owning module makes no state change.
- **Duplicate order submission:** A client retries a submission with the same idempotency key. Orders returns the original outcome and does not create another order or reserve stock again. Reusing the key with a different request is rejected.
- **Notification failure:** A provider is unavailable after an order event is committed. Notifications records and retries the failed delivery (or dead-letters it for operations); the order remains accepted and the event can be replayed safely.

## Simple verification

From the repository root, confirm the document has all six module definitions and the required flow/failure sections:

```powershell
Select-String -Path .\MARKETPLACE-DOMAIN.md -Pattern '^## (Actors and capabilities|Module ownership|Permitted dependency map|Primary workflows|Normal flow|Failure and misuse examples|Simple verification)$'
```

Then check the Mermaid arrows against the dependency policy: Shops → Identity; Catalogue → Shops; Inventory → Shops; Orders → Identity, Catalogue, Inventory, and Shops; Orders events → Notifications. Walk the normal flow and each failure example to verify each decision is assigned to its owning module.
