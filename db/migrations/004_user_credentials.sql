CREATE TABLE user_credentials (
    user_id uuid PRIMARY KEY
        CONSTRAINT user_credentials_user_fk
        REFERENCES users(id) ON DELETE RESTRICT,
    password_hash text NOT NULL
        CONSTRAINT user_credentials_scrypt_format CHECK (
            password_hash ~ '^scrypt\$32768\$8\$1\$[A-Za-z0-9_-]{22}\$[A-Za-z0-9_-]{86}$'
        ),
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now()
);
