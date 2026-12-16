ALTER TABLE roles
    ADD CONSTRAINT roles_code_valid
    CHECK (code IN ('customer', 'seller', 'administrator'));
ALTER TABLE roles
    ADD COLUMN created_at timestamptz NOT NULL DEFAULT now();

CREATE TABLE shop_memberships (
    shop_id uuid NOT NULL,
    user_id uuid NOT NULL,
    membership_type text NOT NULL
        CONSTRAINT shop_memberships_type_valid
        CHECK (membership_type IN ('owner', 'manager')),
    role_code text NOT NULL DEFAULT 'seller'
        CONSTRAINT shop_memberships_role_valid CHECK (role_code = 'seller'),
    created_at timestamptz NOT NULL DEFAULT now(),
    CONSTRAINT shop_memberships_pk PRIMARY KEY (shop_id, user_id),
    CONSTRAINT shop_memberships_shop_fk
        FOREIGN KEY (shop_id) REFERENCES shops(id) ON DELETE RESTRICT,
    CONSTRAINT shop_memberships_seller_role_fk
        FOREIGN KEY (user_id, role_code)
        REFERENCES user_roles(user_id, role_code) ON DELETE RESTRICT
);
CREATE UNIQUE INDEX shop_memberships_one_owner_uq
    ON shop_memberships (shop_id)
    WHERE membership_type = 'owner';
CREATE INDEX shop_memberships_user_lookup_idx
    ON shop_memberships (user_id, membership_type, shop_id);

INSERT INTO user_roles (user_id, role_code)
SELECT DISTINCT owner_user_id, 'seller'
FROM shops
ON CONFLICT (user_id, role_code) DO NOTHING;

INSERT INTO shop_memberships (shop_id, user_id, membership_type)
SELECT id, owner_user_id, 'owner'
FROM shops
ON CONFLICT (shop_id, user_id) DO NOTHING;

CREATE FUNCTION enforce_shop_owner_membership() RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
    checked_shop_id uuid;
    shop_ids uuid[];
BEGIN
    IF TG_TABLE_NAME = 'shops' THEN
        shop_ids := ARRAY[CASE WHEN TG_OP = 'DELETE' THEN OLD.id ELSE NEW.id END];
    ELSIF TG_OP = 'UPDATE' THEN
        shop_ids := ARRAY[OLD.shop_id, NEW.shop_id];
    ELSE
        shop_ids := ARRAY[CASE WHEN TG_OP = 'DELETE' THEN OLD.shop_id ELSE NEW.shop_id END];
    END IF;

    FOREACH checked_shop_id IN ARRAY shop_ids LOOP
        IF EXISTS (SELECT 1 FROM shops WHERE id = checked_shop_id)
           AND NOT EXISTS (
               SELECT 1
               FROM shops AS shop
               JOIN shop_memberships AS membership
                 ON membership.shop_id = shop.id
                AND membership.user_id = shop.owner_user_id
                AND membership.membership_type = 'owner'
               WHERE shop.id = checked_shop_id
           ) THEN
            RAISE EXCEPTION 'Every shop must have an owner membership'
                USING ERRCODE = '23514',
                      CONSTRAINT = 'shops_owner_membership_required';
        END IF;
    END LOOP;
    RETURN NULL;
END;
$$;

CREATE CONSTRAINT TRIGGER shops_owner_membership_required
AFTER INSERT OR UPDATE ON shops
DEFERRABLE INITIALLY DEFERRED
FOR EACH ROW EXECUTE FUNCTION enforce_shop_owner_membership();

CREATE CONSTRAINT TRIGGER shop_membership_owner_required
AFTER INSERT OR UPDATE OR DELETE ON shop_memberships
DEFERRABLE INITIALLY DEFERRED
FOR EACH ROW EXECUTE FUNCTION enforce_shop_owner_membership();

ALTER TABLE listings DROP CONSTRAINT listings_shop_owner_fk;
DROP INDEX listings_seller_management_idx;
ALTER TABLE listings DROP COLUMN seller_user_id;
ALTER TABLE shops DROP CONSTRAINT shops_id_owner_uq;
CREATE INDEX listings_shop_management_idx
    ON listings (shop_id, status, created_at DESC);
