ALTER TABLE shops
    ADD CONSTRAINT shops_name_length CHECK (char_length(name) <= 120),
    ADD CONSTRAINT shops_slug_valid
        CHECK (
            char_length(slug) BETWEEN 2 AND 80
            AND slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$'
        );

ALTER TABLE listings
    ADD CONSTRAINT listings_slug_valid
        CHECK (
            char_length(slug) BETWEEN 2 AND 120
            AND slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$'
        ),
    ADD CONSTRAINT listings_title_length CHECK (char_length(title) <= 140),
    ADD CONSTRAINT listings_description_length CHECK (char_length(description) <= 5000);
