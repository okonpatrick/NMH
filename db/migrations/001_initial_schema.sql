CREATE TABLE users (
    id uuid PRIMARY KEY,
    email text NOT NULL CHECK (length(email) > 0),
    display_name text NOT NULL CHECK (length(display_name) > 0),
    status text NOT NULL DEFAULT 'active'
        CONSTRAINT users_status_valid CHECK (status IN ('active', 'suspended', 'closed')),
    created_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX users_email_lower_uq ON users (lower(email));

CREATE TABLE roles (
    code text PRIMARY KEY
);
INSERT INTO roles (code) VALUES ('customer'), ('seller'), ('administrator');

CREATE TABLE user_roles (
    user_id uuid NOT NULL
        CONSTRAINT user_roles_user_fk REFERENCES users(id) ON DELETE RESTRICT,
    role_code text NOT NULL
        CONSTRAINT user_roles_role_fk REFERENCES roles(code) ON DELETE RESTRICT,
    granted_at timestamptz NOT NULL DEFAULT now(),
    CONSTRAINT user_roles_pk PRIMARY KEY (user_id, role_code)
);
CREATE INDEX user_roles_by_role_idx ON user_roles (role_code, user_id);

CREATE TABLE shops (
    id uuid PRIMARY KEY,
    owner_user_id uuid NOT NULL
        CONSTRAINT shops_owner_fk REFERENCES users(id) ON DELETE RESTRICT,
    slug text NOT NULL CHECK (length(slug) > 0),
    name text NOT NULL CHECK (length(name) > 0),
    status text NOT NULL DEFAULT 'pending'
        CONSTRAINT shops_status_valid CHECK (status IN ('pending', 'active', 'suspended', 'closed')),
    created_at timestamptz NOT NULL DEFAULT now(),
    CONSTRAINT shops_slug_uq UNIQUE (slug),
    CONSTRAINT shops_id_owner_uq UNIQUE (id, owner_user_id)
);
CREATE INDEX shops_owner_status_idx ON shops (owner_user_id, status);

CREATE TABLE listings (
    id uuid PRIMARY KEY,
    shop_id uuid NOT NULL,
    seller_user_id uuid NOT NULL,
    slug text NOT NULL CHECK (length(slug) > 0),
    title text NOT NULL CHECK (length(title) > 0),
    description text NOT NULL DEFAULT '',
    unit_price numeric(12, 2) NOT NULL
        CONSTRAINT listings_unit_price_nonnegative CHECK (unit_price >= 0),
    currency text NOT NULL
        CONSTRAINT listings_currency_valid CHECK (currency ~ '^[A-Z]{3}$'),
    status text NOT NULL DEFAULT 'draft'
        CONSTRAINT listings_status_valid CHECK (status IN ('draft', 'published', 'paused', 'removed')),
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    CONSTRAINT listings_shop_owner_fk
        FOREIGN KEY (shop_id, seller_user_id)
        REFERENCES shops (id, owner_user_id) ON DELETE RESTRICT,
    CONSTRAINT listings_id_shop_uq UNIQUE (id, shop_id),
    CONSTRAINT listings_shop_slug_uq UNIQUE (shop_id, slug)
);
CREATE INDEX listings_seller_management_idx
    ON listings (seller_user_id, shop_id, status, created_at DESC);
CREATE INDEX listings_catalogue_recent_idx
    ON listings (created_at DESC, id) WHERE status = 'published';

CREATE TABLE inventory (
    listing_id uuid PRIMARY KEY
        CONSTRAINT inventory_listing_fk REFERENCES listings(id) ON DELETE RESTRICT,
    on_hand_qty integer NOT NULL
        CONSTRAINT inventory_on_hand_nonnegative CHECK (on_hand_qty >= 0),
    reserved_qty integer NOT NULL DEFAULT 0
        CONSTRAINT inventory_reserved_nonnegative CHECK (reserved_qty >= 0),
    updated_at timestamptz NOT NULL DEFAULT now(),
    CONSTRAINT inventory_reserved_within_on_hand CHECK (reserved_qty <= on_hand_qty)
);

CREATE TYPE order_status AS ENUM (
    'confirmed', 'fulfilling', 'fulfilled', 'cancelled'
);

CREATE TABLE orders (
    id uuid PRIMARY KEY,
    public_reference text NOT NULL
        CONSTRAINT orders_public_reference_uq UNIQUE,
    customer_user_id uuid NOT NULL
        CONSTRAINT orders_customer_fk REFERENCES users(id) ON DELETE RESTRICT,
    shop_id uuid NOT NULL
        CONSTRAINT orders_shop_fk REFERENCES shops(id) ON DELETE RESTRICT,
    status order_status NOT NULL,
    currency text NOT NULL
        CONSTRAINT orders_currency_valid CHECK (currency ~ '^[A-Z]{3}$'),
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    CONSTRAINT orders_id_shop_uq UNIQUE (id, shop_id)
);
CREATE INDEX orders_customer_history_idx
    ON orders (customer_user_id, created_at DESC, id);
CREATE INDEX orders_shop_fulfilment_idx
    ON orders (shop_id, status, created_at DESC, id);

CREATE TABLE order_items (
    id uuid PRIMARY KEY,
    order_id uuid NOT NULL,
    shop_id uuid NOT NULL,
    listing_id uuid NOT NULL,
    listing_title_snapshot text NOT NULL CHECK (length(listing_title_snapshot) > 0),
    quantity integer NOT NULL CONSTRAINT order_items_quantity_positive CHECK (quantity > 0),
    unit_price_snapshot numeric(12, 2) NOT NULL
        CONSTRAINT order_items_unit_price_nonnegative CHECK (unit_price_snapshot >= 0),
    CONSTRAINT order_items_order_shop_fk
        FOREIGN KEY (order_id, shop_id)
        REFERENCES orders (id, shop_id) ON DELETE RESTRICT,
    CONSTRAINT order_items_listing_shop_fk
        FOREIGN KEY (listing_id, shop_id)
        REFERENCES listings (id, shop_id) ON DELETE RESTRICT,
    CONSTRAINT order_items_order_listing_uq UNIQUE (order_id, listing_id)
);

CREATE TABLE order_state_history (
    id uuid PRIMARY KEY,
    order_id uuid NOT NULL
        CONSTRAINT order_history_order_fk REFERENCES orders(id) ON DELETE RESTRICT,
    from_status order_status,
    to_status order_status NOT NULL,
    changed_by_user_id uuid
        CONSTRAINT order_history_actor_fk REFERENCES users(id) ON DELETE RESTRICT,
    reason text,
    changed_at timestamptz NOT NULL DEFAULT now(),
    CONSTRAINT order_history_transition_allowed CHECK (
        (from_status IS NULL AND to_status = 'confirmed')
        OR (from_status IS NOT NULL AND from_status = 'confirmed'
            AND to_status IN ('fulfilling', 'cancelled'))
        OR (from_status IS NOT NULL AND from_status = 'fulfilling'
            AND to_status IN ('fulfilled', 'cancelled'))
    )
);
CREATE INDEX order_history_timeline_idx
    ON order_state_history (order_id, changed_at, id);

CREATE TABLE order_idempotency (
    id uuid PRIMARY KEY,
    customer_user_id uuid NOT NULL
        CONSTRAINT order_idempotency_customer_fk REFERENCES users(id) ON DELETE RESTRICT,
    operation text NOT NULL DEFAULT 'submit_order'
        CONSTRAINT order_idempotency_operation_valid CHECK (operation = 'submit_order'),
    idempotency_key varchar(255) NOT NULL
        CONSTRAINT order_idempotency_key_nonempty CHECK (length(idempotency_key) > 0),
    request_hash bytea NOT NULL,
    outcome_state text NOT NULL
        CONSTRAINT order_idempotency_outcome_valid
        CHECK (outcome_state IN ('processing', 'completed', 'rejected')),
    order_id uuid
        CONSTRAINT order_idempotency_order_fk REFERENCES orders(id) ON DELETE RESTRICT,
    response_status smallint,
    response_payload jsonb,
    created_at timestamptz NOT NULL DEFAULT now(),
    expires_at timestamptz NOT NULL,
    CONSTRAINT order_idempotency_scope_uq
        UNIQUE (customer_user_id, operation, idempotency_key),
    CONSTRAINT order_idempotency_expiry CHECK (expires_at > created_at),
    CONSTRAINT order_idempotency_result_consistent CHECK (
        (outcome_state = 'processing'
            AND order_id IS NULL
            AND response_status IS NULL
            AND response_payload IS NULL)
        OR (outcome_state = 'completed'
            AND order_id IS NOT NULL
            AND response_status IS NOT NULL
            AND response_status BETWEEN 200 AND 299
            AND response_payload IS NOT NULL)
        OR (outcome_state = 'rejected'
            AND order_id IS NULL
            AND response_status IS NOT NULL
            AND response_status BETWEEN 400 AND 499
            AND response_payload IS NOT NULL)
    )
);
CREATE INDEX order_idempotency_expiry_idx
    ON order_idempotency (expires_at) WHERE outcome_state <> 'processing';
CREATE INDEX order_idempotency_order_idx
    ON order_idempotency (order_id) WHERE order_id IS NOT NULL;

CREATE TABLE outbox_events (
    id uuid PRIMARY KEY,
    order_id uuid NOT NULL
        CONSTRAINT outbox_order_fk REFERENCES orders(id) ON DELETE RESTRICT,
    event_type text NOT NULL CHECK (length(event_type) > 0),
    payload jsonb NOT NULL,
    occurred_at timestamptz NOT NULL DEFAULT now(),
    published_at timestamptz,
    attempts integer NOT NULL DEFAULT 0
        CONSTRAINT outbox_attempts_nonnegative CHECK (attempts >= 0),
    next_attempt_at timestamptz NOT NULL DEFAULT now(),
    last_error text
);
CREATE INDEX outbox_due_events_idx
    ON outbox_events (next_attempt_at, occurred_at) WHERE published_at IS NULL;
CREATE INDEX outbox_order_events_idx ON outbox_events (order_id, occurred_at);

CREATE TABLE notification_deliveries (
    id uuid PRIMARY KEY,
    event_id uuid NOT NULL
        CONSTRAINT notification_event_fk REFERENCES outbox_events(id) ON DELETE RESTRICT,
    recipient_user_id uuid NOT NULL
        CONSTRAINT notification_recipient_fk REFERENCES users(id) ON DELETE RESTRICT,
    channel text NOT NULL
        CONSTRAINT notification_channel_valid CHECK (channel IN ('email', 'push')),
    status text NOT NULL DEFAULT 'queued'
        CONSTRAINT notification_status_valid
        CHECK (status IN ('queued', 'processing', 'retryable', 'delivered', 'dead_lettered')),
    attempts integer NOT NULL DEFAULT 0
        CONSTRAINT notification_attempts_nonnegative CHECK (attempts >= 0),
    next_attempt_at timestamptz NOT NULL DEFAULT now(),
    delivered_at timestamptz,
    last_error text,
    CONSTRAINT notification_delivery_dedup_uq UNIQUE (event_id, recipient_user_id, channel),
    CONSTRAINT notification_delivery_timestamp_consistent CHECK (
        (status = 'delivered' AND delivered_at IS NOT NULL)
        OR (status <> 'delivered' AND delivered_at IS NULL)
    )
);
CREATE INDEX notification_due_deliveries_idx
    ON notification_deliveries (status, next_attempt_at)
    WHERE status IN ('queued', 'retryable');
CREATE INDEX notification_recipient_status_idx
    ON notification_deliveries (recipient_user_id, status);
