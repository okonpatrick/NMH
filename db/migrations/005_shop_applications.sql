CREATE TABLE shop_applications (
    id uuid PRIMARY KEY,
    applicant_user_id uuid NOT NULL
        CONSTRAINT shop_applications_applicant_fk REFERENCES users(id) ON DELETE RESTRICT,
    name text NOT NULL CHECK (length(name) > 0),
    slug text NOT NULL CHECK (slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$'),
    description text NOT NULL DEFAULT '',
    status text NOT NULL DEFAULT 'pending'
        CONSTRAINT shop_applications_status_valid
        CHECK (status IN ('pending', 'approved', 'rejected')),
    submitted_at timestamptz NOT NULL DEFAULT now(),
    decision text
        CONSTRAINT shop_applications_decision_valid
        CHECK (decision IS NULL OR decision IN ('approve', 'reject')),
    decision_reason text,
    decided_by_user_id uuid
        CONSTRAINT shop_applications_decider_fk REFERENCES users(id) ON DELETE RESTRICT,
    decided_at timestamptz,
    shop_id uuid
        CONSTRAINT shop_applications_shop_fk REFERENCES shops(id) ON DELETE RESTRICT,
    CONSTRAINT shop_applications_decision_complete CHECK (
        (status = 'pending' AND decision IS NULL AND decision_reason IS NULL
            AND decided_by_user_id IS NULL AND decided_at IS NULL AND shop_id IS NULL)
        OR
        (status = 'approved' AND decision IS NOT NULL AND decision = 'approve'
            AND decision_reason IS NOT NULL
            AND decided_by_user_id IS NOT NULL AND decided_at IS NOT NULL AND shop_id IS NOT NULL)
        OR
        (status = 'rejected' AND decision IS NOT NULL AND decision = 'reject'
            AND decision_reason IS NOT NULL
            AND decided_by_user_id IS NOT NULL AND decided_at IS NOT NULL AND shop_id IS NULL)
    )
);
CREATE UNIQUE INDEX shop_applications_one_pending_per_applicant_uq
    ON shop_applications (applicant_user_id)
    WHERE status = 'pending';
CREATE INDEX shop_applications_status_submitted_idx
    ON shop_applications (status, submitted_at, id);

CREATE TABLE shop_application_audit (
    id uuid PRIMARY KEY,
    application_id uuid NOT NULL
        CONSTRAINT shop_application_audit_application_fk
        REFERENCES shop_applications(id) ON DELETE RESTRICT,
    actor_user_id uuid NOT NULL
        CONSTRAINT shop_application_audit_actor_fk REFERENCES users(id) ON DELETE RESTRICT,
    action text NOT NULL
        CONSTRAINT shop_application_audit_action_valid
        CHECK (action IN ('review', 'approve', 'reject')),
    reason text,
    outcome text NOT NULL DEFAULT 'succeeded'
        CONSTRAINT shop_application_audit_outcome_valid
        CHECK (outcome IN ('succeeded', 'failed')),
    created_at timestamptz NOT NULL DEFAULT now(),
    CONSTRAINT shop_application_audit_reason_valid CHECK (
        (action = 'review' AND reason IS NULL)
        OR
        (action IN ('approve', 'reject') AND reason IS NOT NULL
            AND length(trim(reason)) BETWEEN 1 AND 500)
    )
);
CREATE INDEX shop_application_audit_target_idx
    ON shop_application_audit (application_id, created_at, id);
