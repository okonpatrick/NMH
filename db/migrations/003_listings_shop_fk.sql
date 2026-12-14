ALTER TABLE listings
    ADD CONSTRAINT listings_shop_fk
    FOREIGN KEY (shop_id)
    REFERENCES shops (id)
    ON DELETE RESTRICT;
