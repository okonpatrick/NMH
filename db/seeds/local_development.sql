INSERT INTO roles (code) VALUES ('customer'), ('seller'), ('administrator')
ON CONFLICT (code) DO NOTHING;

INSERT INTO users (id, email, display_name, status, created_at) VALUES
    ('10000000-0000-4000-8000-000000000001', 'customer.one@example.test', 'Casey Customer', 'active', '2026-12-10 09:00:00+00'),
    ('10000000-0000-4000-8000-000000000002', 'seller.produce@example.test', 'Riley Orchard', 'active', '2026-12-10 09:00:00+00'),
    ('10000000-0000-4000-8000-000000000003', 'seller.crafts@example.test', 'Jordan Clay', 'active', '2026-12-10 09:00:00+00'),
    ('10000000-0000-4000-8000-000000000004', 'admin@example.test', 'Morgan Moderator', 'active', '2026-12-10 09:00:00+00')
ON CONFLICT (id) DO UPDATE SET
    email = EXCLUDED.email,
    display_name = EXCLUDED.display_name,
    status = EXCLUDED.status,
    created_at = EXCLUDED.created_at;

INSERT INTO user_roles (user_id, role_code, granted_at) VALUES
    ('10000000-0000-4000-8000-000000000001', 'customer', '2026-12-10 09:00:00+00'),
    ('10000000-0000-4000-8000-000000000002', 'seller', '2026-12-10 09:00:00+00'),
    ('10000000-0000-4000-8000-000000000003', 'seller', '2026-12-10 09:00:00+00'),
    ('10000000-0000-4000-8000-000000000004', 'administrator', '2026-12-10 09:00:00+00')
ON CONFLICT (user_id, role_code) DO UPDATE SET granted_at = EXCLUDED.granted_at;

INSERT INTO shops (id, owner_user_id, slug, name, status, created_at) VALUES
    ('20000000-0000-4000-8000-000000000001', '10000000-0000-4000-8000-000000000002', 'rileys-orchard', 'Rileys Orchard', 'active', '2026-12-10 09:00:00+00'),
    ('20000000-0000-4000-8000-000000000002', '10000000-0000-4000-8000-000000000003', 'jordans-clay', 'Jordans Clay Studio', 'active', '2026-12-10 09:00:00+00')
ON CONFLICT (id) DO UPDATE SET
    owner_user_id = EXCLUDED.owner_user_id,
    slug = EXCLUDED.slug,
    name = EXCLUDED.name,
    status = EXCLUDED.status,
    created_at = EXCLUDED.created_at;

INSERT INTO shop_memberships (shop_id, user_id, membership_type, created_at) VALUES
    ('20000000-0000-4000-8000-000000000001', '10000000-0000-4000-8000-000000000002', 'owner', '2026-12-10 09:00:00+00'),
    ('20000000-0000-4000-8000-000000000002', '10000000-0000-4000-8000-000000000003', 'owner', '2026-12-10 09:00:00+00')
ON CONFLICT (shop_id, user_id) DO UPDATE SET
    membership_type = EXCLUDED.membership_type,
    created_at = EXCLUDED.created_at;

INSERT INTO listings
    (id, shop_id, slug, title, description, unit_price, currency, status, created_at, updated_at)
VALUES
    ('30000000-0000-4000-8000-000000000001', '20000000-0000-4000-8000-000000000001', 'orchard-apples', 'Orchard apples', 'A small basket of crisp local apples.', 3.50, 'USD', 'published', '2026-12-10 09:00:00+00', '2026-12-10 09:00:00+00'),
    ('30000000-0000-4000-8000-000000000002', '20000000-0000-4000-8000-000000000001', 'wildflower-honey', 'Wildflower honey', 'Small-batch honey; currently out of stock.', 8.00, 'USD', 'published', '2026-12-10 09:00:00+00', '2026-12-10 09:00:00+00'),
    ('30000000-0000-4000-8000-000000000003', '20000000-0000-4000-8000-000000000001', 'country-loaf', 'Country loaf', 'A seeded loaf with limited stock.', 4.25, 'USD', 'published', '2026-12-10 09:00:00+00', '2026-12-10 09:00:00+00'),
    ('30000000-0000-4000-8000-000000000004', '20000000-0000-4000-8000-000000000002', 'stoneware-mug', 'Stoneware mug', 'Hand-thrown blue stoneware mug.', 18.00, 'USD', 'published', '2026-12-10 09:00:00+00', '2026-12-10 09:00:00+00'),
    ('30000000-0000-4000-8000-000000000005', '20000000-0000-4000-8000-000000000002', 'woven-market-bag', 'Woven market bag', 'Reusable hand-woven market bag.', 22.00, 'USD', 'published', '2026-12-10 09:00:00+00', '2026-12-10 09:00:00+00')
ON CONFLICT (id) DO UPDATE SET
    shop_id = EXCLUDED.shop_id,
    slug = EXCLUDED.slug,
    title = EXCLUDED.title,
    description = EXCLUDED.description,
    unit_price = EXCLUDED.unit_price,
    currency = EXCLUDED.currency,
    status = EXCLUDED.status,
    created_at = EXCLUDED.created_at,
    updated_at = EXCLUDED.updated_at;

INSERT INTO inventory (listing_id, on_hand_qty, reserved_qty, updated_at) VALUES
    ('30000000-0000-4000-8000-000000000001', 12, 2, '2026-12-10 09:00:00+00'),
    ('30000000-0000-4000-8000-000000000002', 0, 0, '2026-12-10 09:00:00+00'),
    ('30000000-0000-4000-8000-000000000003', 3, 2, '2026-12-10 09:00:00+00'),
    ('30000000-0000-4000-8000-000000000004', 6, 1, '2026-12-10 09:00:00+00'),
    ('30000000-0000-4000-8000-000000000005', 5, 0, '2026-12-10 09:00:00+00')
ON CONFLICT (listing_id) DO UPDATE SET
    on_hand_qty = EXCLUDED.on_hand_qty,
    reserved_qty = EXCLUDED.reserved_qty,
    updated_at = EXCLUDED.updated_at;

INSERT INTO orders
    (id, public_reference, customer_user_id, shop_id, status, currency, created_at, updated_at)
VALUES
    ('40000000-0000-4000-8000-000000000001', 'NMH-DEMO-1001', '10000000-0000-4000-8000-000000000001', '20000000-0000-4000-8000-000000000001', 'confirmed', 'USD', '2026-12-10 10:00:00+00', '2026-12-10 10:00:00+00'),
    ('40000000-0000-4000-8000-000000000002', 'NMH-DEMO-1002', '10000000-0000-4000-8000-000000000001', '20000000-0000-4000-8000-000000000002', 'fulfilling', 'USD', '2026-12-11 11:00:00+00', '2026-12-11 12:00:00+00')
ON CONFLICT (id) DO UPDATE SET
    public_reference = EXCLUDED.public_reference,
    customer_user_id = EXCLUDED.customer_user_id,
    shop_id = EXCLUDED.shop_id,
    status = EXCLUDED.status,
    currency = EXCLUDED.currency,
    created_at = EXCLUDED.created_at,
    updated_at = EXCLUDED.updated_at;

INSERT INTO order_items
    (id, order_id, shop_id, listing_id, listing_title_snapshot, quantity, unit_price_snapshot)
VALUES
    ('50000000-0000-4000-8000-000000000001', '40000000-0000-4000-8000-000000000001', '20000000-0000-4000-8000-000000000001', '30000000-0000-4000-8000-000000000001', 'Orchard apples', 2, 3.50),
    ('50000000-0000-4000-8000-000000000002', '40000000-0000-4000-8000-000000000002', '20000000-0000-4000-8000-000000000002', '30000000-0000-4000-8000-000000000004', 'Stoneware mug', 1, 18.00)
ON CONFLICT (id) DO UPDATE SET
    order_id = EXCLUDED.order_id,
    shop_id = EXCLUDED.shop_id,
    listing_id = EXCLUDED.listing_id,
    listing_title_snapshot = EXCLUDED.listing_title_snapshot,
    quantity = EXCLUDED.quantity,
    unit_price_snapshot = EXCLUDED.unit_price_snapshot;

INSERT INTO order_state_history
    (id, order_id, from_status, to_status, changed_by_user_id, reason, changed_at)
VALUES
    ('60000000-0000-4000-8000-000000000001', '40000000-0000-4000-8000-000000000001', NULL, 'confirmed', '10000000-0000-4000-8000-000000000001', 'Seeded customer order', '2026-12-10 10:00:00+00'),
    ('60000000-0000-4000-8000-000000000002', '40000000-0000-4000-8000-000000000002', NULL, 'confirmed', '10000000-0000-4000-8000-000000000001', 'Seeded customer order', '2026-12-11 11:00:00+00'),
    ('60000000-0000-4000-8000-000000000003', '40000000-0000-4000-8000-000000000002', 'confirmed', 'fulfilling', '10000000-0000-4000-8000-000000000003', 'Seeded seller fulfilment update', '2026-12-11 12:00:00+00')
ON CONFLICT (id) DO UPDATE SET
    order_id = EXCLUDED.order_id,
    from_status = EXCLUDED.from_status,
    to_status = EXCLUDED.to_status,
    changed_by_user_id = EXCLUDED.changed_by_user_id,
    reason = EXCLUDED.reason,
    changed_at = EXCLUDED.changed_at;

INSERT INTO order_idempotency
    (id, customer_user_id, operation, idempotency_key, request_hash, outcome_state, order_id, response_status, response_payload, created_at, expires_at)
VALUES
    ('70000000-0000-4000-8000-000000000001', '10000000-0000-4000-8000-000000000001', 'submit_order', 'demo-order-customer-apples-v1', decode('216c1ec6cd468ff16e5ffabc13359adfcf9c9baa6f6a025f8eda74285bca0b76', 'hex'), 'completed', '40000000-0000-4000-8000-000000000001', 201, '{"orderId":"40000000-0000-4000-8000-000000000001","publicReference":"NMH-DEMO-1001"}', '2026-12-10 10:00:00+00', '2027-12-10 10:00:00+00'),
    ('70000000-0000-4000-8000-000000000002', '10000000-0000-4000-8000-000000000001', 'submit_order', 'demo-order-customer-out-of-stock-v1', decode('c03bf1e6bc30a6c457cb61417751a349ea0a9c30b1fa43ac16049331d0a96e93', 'hex'), 'rejected', NULL, 409, '{"code":"INSUFFICIENT_STOCK","listingId":"30000000-0000-4000-8000-000000000002"}', '2026-12-10 10:05:00+00', '2027-12-10 10:05:00+00')
ON CONFLICT (customer_user_id, operation, idempotency_key) DO UPDATE SET
    id = EXCLUDED.id,
    request_hash = EXCLUDED.request_hash,
    outcome_state = EXCLUDED.outcome_state,
    order_id = EXCLUDED.order_id,
    response_status = EXCLUDED.response_status,
    response_payload = EXCLUDED.response_payload,
    created_at = EXCLUDED.created_at,
    expires_at = EXCLUDED.expires_at;

INSERT INTO outbox_events
    (id, order_id, event_type, payload, occurred_at, published_at, attempts, next_attempt_at, last_error)
VALUES
    ('80000000-0000-4000-8000-000000000001', '40000000-0000-4000-8000-000000000001', 'order.confirmed', '{"orderId":"40000000-0000-4000-8000-000000000001"}', '2026-12-10 10:00:00+00', '2026-12-10 10:00:01+00', 1, '2026-12-10 10:00:00+00', NULL),
    ('80000000-0000-4000-8000-000000000002', '40000000-0000-4000-8000-000000000002', 'order.confirmed', '{"orderId":"40000000-0000-4000-8000-000000000002"}', '2026-12-11 11:00:00+00', '2026-12-11 11:00:01+00', 1, '2026-12-11 11:00:00+00', NULL)
ON CONFLICT (id) DO UPDATE SET
    order_id = EXCLUDED.order_id,
    event_type = EXCLUDED.event_type,
    payload = EXCLUDED.payload,
    occurred_at = EXCLUDED.occurred_at,
    published_at = EXCLUDED.published_at,
    attempts = EXCLUDED.attempts,
    next_attempt_at = EXCLUDED.next_attempt_at,
    last_error = EXCLUDED.last_error;

INSERT INTO notification_deliveries
    (id, event_id, recipient_user_id, channel, status, attempts, next_attempt_at, delivered_at, last_error)
VALUES
    ('90000000-0000-4000-8000-000000000001', '80000000-0000-4000-8000-000000000001', '10000000-0000-4000-8000-000000000001', 'email', 'retryable', 2, '2027-01-01 10:00:00+00', NULL, 'Simulated provider timeout'),
    ('90000000-0000-4000-8000-000000000002', '80000000-0000-4000-8000-000000000001', '10000000-0000-4000-8000-000000000001', 'push', 'delivered', 1, '2026-12-10 10:00:00+00', '2026-12-10 10:01:00+00', NULL),
    ('90000000-0000-4000-8000-000000000003', '80000000-0000-4000-8000-000000000002', '10000000-0000-4000-8000-000000000003', 'email', 'queued', 0, '2026-12-11 11:00:00+00', NULL, NULL)
ON CONFLICT (id) DO UPDATE SET
    event_id = EXCLUDED.event_id,
    recipient_user_id = EXCLUDED.recipient_user_id,
    channel = EXCLUDED.channel,
    status = EXCLUDED.status,
    attempts = EXCLUDED.attempts,
    next_attempt_at = EXCLUDED.next_attempt_at,
    delivered_at = EXCLUDED.delivered_at,
    last_error = EXCLUDED.last_error;
