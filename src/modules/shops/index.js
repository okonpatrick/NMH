import { randomUUID } from "node:crypto";
import { notImplemented } from "../not-implemented.js";

const SHOP_ID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SLUG_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const SHOP_FIELDS = ["name", "slug"];
const APPLICATION_ID_PATTERN = SHOP_ID_PATTERN;

export class ShopsError extends Error {
  constructor({ status, code, title, category, errors, resourceId }) {
    super(title);
    this.status = status;
    this.code = code;
    this.title = title;
    this.category = category;
    this.errors = errors;
    this.resourceId = resourceId;
  }
}

function validationError(errors) {
  return new ShopsError({
    status: 422,
    code: "VALIDATION_FAILED",
    title: "Validation failed",
    category: "validation",
    errors,
  });
}

function validateShopBody(body, { creating }) {
  if (body === null || typeof body !== "object" || Array.isArray(body)) {
    throw validationError([
      { code: "INVALID_OBJECT", message: "Request body must be an object.", pointer: "/" },
    ]);
  }

  const errors = [];
  if (Object.keys(body).some((field) => !SHOP_FIELDS.includes(field))) {
    errors.push({
      code: "UNKNOWN_PROPERTY",
      message: "Request body contains an unsupported property.",
      pointer: "/",
    });
  }
  if (creating && typeof body.name !== "string") {
    errors.push({
      code: "REQUIRED",
      message: "Shop name is required.",
      pointer: "/name",
    });
  }
  if (creating && typeof body.slug !== "string") {
    errors.push({
      code: "REQUIRED",
      message: "Shop slug is required.",
      pointer: "/slug",
    });
  }
  if (!creating && !SHOP_FIELDS.some((field) => Object.hasOwn(body, field))) {
    errors.push({
      code: "EMPTY_UPDATE",
      message: "Provide at least one shop field to update.",
      pointer: "/",
    });
  }

  const values = {};
  if (Object.hasOwn(body, "name")) {
    const name = typeof body.name === "string" ? body.name.trim() : "";
    const nameLength = [...name].length;
    if (nameLength < 1 || nameLength > 120 || /[\u0000-\u001f\u007f]/.test(name)) {
      errors.push({
        code: "INVALID_NAME",
        message: "Shop name must contain 1 to 120 printable characters.",
        pointer: "/name",
      });
    } else {
      values.name = name;
    }
  }
  if (Object.hasOwn(body, "slug")) {
    const slug = typeof body.slug === "string" ? body.slug : "";
    if (slug.length < 2 || slug.length > 80 || !SLUG_PATTERN.test(slug)) {
      errors.push({
        code: "INVALID_SLUG",
        message: "Shop slug must use 2 to 80 lowercase letters, numbers, or hyphens.",
        pointer: "/slug",
      });
    } else {
      values.slug = slug;
    }
  }
  if (errors.length > 0) {
    throw validationError(errors);
  }
  return values;
}

function validateApplicationBody(body) {
  if (body === null || typeof body !== "object" || Array.isArray(body)) {
    throw validationError([
      { code: "INVALID_OBJECT", message: "Request body must be an object.", pointer: "/" },
    ]);
  }
  const allowedFields = ["name", "slug", "description"];
  const errors = [];
  if (Object.keys(body).some((field) => !allowedFields.includes(field))) {
    errors.push({
      code: "UNKNOWN_PROPERTY",
      message: "Request body contains an unsupported property.",
      pointer: "/",
    });
  }
  if (typeof body.description !== "string") {
    errors.push({
      code: "REQUIRED",
      message: "Shop description is required.",
      pointer: "/description",
    });
  }
  const name = typeof body.name === "string" ? body.name.trim() : "";
  const nameLength = [...name].length;
  if (nameLength < 1 || nameLength > 120 || /[\u0000-\u001f\u007f]/.test(name)) {
    errors.push({
      code: "INVALID_NAME",
      message: "Shop name must contain 1 to 120 printable characters.",
      pointer: "/name",
    });
  }
  const slug = typeof body.slug === "string" ? body.slug : "";
  if (slug.length < 2 || slug.length > 80 || !SLUG_PATTERN.test(slug)) {
    errors.push({
      code: "INVALID_SLUG",
      message: "Shop slug must use 2 to 80 lowercase letters, numbers, or hyphens.",
      pointer: "/slug",
    });
  }
  const description =
    typeof body.description === "string" ? body.description.trim() : "";
  if (description.length > 2000 || /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(description)) {
    errors.push({
      code: "INVALID_DESCRIPTION",
      message: "Shop description must be at most 2000 printable characters.",
      pointer: "/description",
    });
  }
  if (errors.length > 0) {
    throw validationError(errors);
  }
  return { name, slug, description };
}

function validateDecisionBody(body) {
  if (
    body === null ||
    typeof body !== "object" ||
    Array.isArray(body) ||
    Object.keys(body).some((field) => !["decision", "reason"].includes(field))
  ) {
    throw validationError([
      { code: "INVALID_OBJECT", message: "Request body must contain only decision and reason.", pointer: "/" },
    ]);
  }
  const decision = body.decision;
  const reason = typeof body.reason === "string" ? body.reason.trim() : "";
  if (!["approve", "reject"].includes(decision) || reason.length < 1 || reason.length > 500) {
    throw validationError([
      {
        code: "INVALID_DECISION",
        message: "Decision must be approve or reject and include a 1 to 500 character reason.",
        pointer: "/",
      },
    ]);
  }
  return { decision, reason };
}

function requireSeller(actor) {
  if (!actor || !Array.isArray(actor.roles) || !actor.roles.includes("seller")) {
    throw new ShopsError({
      status: 403,
      code: "FORBIDDEN",
      title: "Forbidden",
      category: "forbidden",
    });
  }
}

function requireAdministrator(actor) {
  if (
    !actor ||
    !Array.isArray(actor.roles) ||
    !actor.roles.includes("administrator")
  ) {
    throw new ShopsError({
      status: 403,
      code: "FORBIDDEN",
      title: "Forbidden",
      category: "forbidden",
    });
  }
}

function requireApplicantRole(actor) {
  if (
    !actor ||
    !Array.isArray(actor.roles) ||
    !actor.roles.some((role) => role === "customer" || role === "seller")
  ) {
    throw new ShopsError({
      status: 403,
      code: "FORBIDDEN",
      title: "Forbidden",
      category: "forbidden",
    });
  }
}

function inaccessibleShop(resourceId) {
  return new ShopsError({
    status: 404,
    code: "NOT_FOUND",
    title: "Not found",
    category: "inaccessible_or_missing",
    resourceId,
  });
}

function applicationNotFound() {
  return new ShopsError({
    status: 404,
    code: "NOT_FOUND",
    title: "Not found",
    category: "application_missing",
  });
}

function applicationAlreadyDecided() {
  return new ShopsError({
    status: 409,
    code: "APPLICATION_ALREADY_DECIDED",
    title: "Application already decided",
    category: "application_conflict",
  });
}

function applicationApplicantInactive() {
  return new ShopsError({
    status: 409,
    code: "APPLICATION_APPLICANT_INACTIVE",
    title: "Application cannot be approved",
    category: "applicant_inactive",
  });
}

async function inTransaction(database, operation) {
  const client = await database.connect();
  let releaseError;
  try {
    await client.query("BEGIN");
    const result = await operation(client);
    await client.query("COMMIT");
    return result;
  } catch (error) {
    try {
      await client.query("ROLLBACK");
    } catch (rollbackError) {
      releaseError = rollbackError;
    }
    throw error;
  } finally {
    client.release(releaseError);
  }
}

function mapApplicationConflict(error) {
  if (
    error?.code === "23505" &&
    error.constraint === "shop_applications_one_pending_per_applicant_uq"
  ) {
    throw new ShopsError({
      status: 409,
      code: "APPLICATION_ALREADY_PENDING",
      title: "Application already pending",
      category: "application_conflict",
    });
  }
  throw error;
}

function mapSlugConflict(error) {
  if (error?.code === "23505" && error.constraint === "shops_slug_uq") {
    throw new ShopsError({
      status: 409,
      code: "SHOP_SLUG_UNAVAILABLE",
      title: "Shop slug unavailable",
      category: "slug_conflict",
    });
  }
  throw error;
}

const SHOP_COLUMNS = `id, name, slug, status, created_at AS "createdAt"`;
const APPLICATION_COLUMNS = `
  application.id,
  application.applicant_user_id AS "applicantUserId",
  application.name,
  application.slug,
  application.description,
  application.status,
  application.submitted_at AS "submittedAt",
  application.decision,
  application.decision_reason AS "decisionReason",
  application.decided_by_user_id AS "decidedByUserId",
  application.decided_at AS "decidedAt",
  application.shop_id AS "shopId",
  applicant.status AS "applicantStatus"`;
const APPLICATION_RETURN_COLUMNS = `
  id,
  applicant_user_id AS "applicantUserId",
  name,
  slug,
  description,
  status,
  submitted_at AS "submittedAt",
  decision,
  decision_reason AS "decisionReason",
  decided_by_user_id AS "decidedByUserId",
  decided_at AS "decidedAt",
  shop_id AS "shopId"`;

function toAdminApplication(row) {
  const application = {
    id: row.id,
    applicantUserId: row.applicantUserId,
    name: row.name,
    slug: row.slug,
    description: row.description,
    status: row.status,
    submittedAt: row.submittedAt,
  };
  if (row.reviewedAt) {
    application.reviewedAt = row.reviewedAt;
    application.reviewedByUserId = row.reviewedByUserId;
  }
  if (row.decision) {
    application.decision = {
      value: row.decision,
      reason: row.decisionReason,
      decidedAt: row.decidedAt,
    };
  }
  if (row.shopId) {
    application.shopId = row.shopId;
  }
  return application;
}

export function createShopsService({ database } = {}) {
  return Object.freeze({
    async applyForShop({ actor, body }) {
      requireApplicantRole(actor);
      const { name, slug, description } = validateApplicationBody(body);
      const applicationId = randomUUID();
      try {
        const result = await database.query(
          `INSERT INTO shop_applications
             (id, applicant_user_id, name, slug, description)
           VALUES ($1, $2, $3, $4, $5)
           RETURNING id, name, slug, status,
                     submitted_at AS "submittedAt"`,
          [applicationId, actor.userId, name, slug, description],
        );
        return result.rows[0];
      } catch (error) {
        mapApplicationConflict(error);
      }
    },
    async createShop({ actor, body }) {
      requireSeller(actor);
      const { name, slug } = validateShopBody(body, { creating: true });
      const ownerUserId = actor.userId;
      const shopId = randomUUID();
      try {
        return await inTransaction(database, async (client) => {
          const result = await client.query(
            `INSERT INTO shops (id, owner_user_id, slug, name, status)
             VALUES ($1, $2, $3, $4, 'active')
             RETURNING ${SHOP_COLUMNS}`,
            [shopId, ownerUserId, slug, name],
          );
          await client.query(
            `INSERT INTO shop_memberships (shop_id, user_id, membership_type)
             VALUES ($1, $2, 'owner')`,
            [shopId, ownerUserId],
          );
          return result.rows[0];
        });
      } catch (error) {
        mapSlugConflict(error);
      }
    },
    async listMyShops({ actor }) {
      requireSeller(actor);
      const result = await database.query(
        `SELECT ${SHOP_COLUMNS}
         FROM shops
         WHERE owner_user_id = $1
         ORDER BY created_at DESC, id`,
        [actor.userId],
      );
      return { data: result.rows };
    },
    async getMyShop({ actor, params }) {
      requireSeller(actor);
      const { shopId } = params;
      if (!SHOP_ID_PATTERN.test(shopId)) {
        throw inaccessibleShop(shopId);
      }
      const result = await database.query(
        `SELECT ${SHOP_COLUMNS}
         FROM shops
         WHERE id = $1 AND owner_user_id = $2`,
        [shopId, actor.userId],
      );
      if (result.rows.length === 0) {
        throw inaccessibleShop(shopId);
      }
      return result.rows[0];
    },
    async updateMyShop({ actor, params, body }) {
      requireSeller(actor);
      const { shopId } = params;
      if (!SHOP_ID_PATTERN.test(shopId)) {
        throw inaccessibleShop(shopId);
      }
      const values = validateShopBody(body, { creating: false });
      try {
        const result = await database.query(
          `UPDATE shops
           SET name = COALESCE($3, name),
               slug = COALESCE($4, slug)
           WHERE id = $1
             AND owner_user_id = $2
             AND status = 'active'
           RETURNING ${SHOP_COLUMNS}`,
          [shopId, actor.userId, values.name ?? null, values.slug ?? null],
        );
        if (result.rows.length === 0) {
          throw inaccessibleShop(shopId);
        }
        return result.rows[0];
      } catch (error) {
        mapSlugConflict(error);
      }
    },
    getPublicShop: () => notImplemented("shops", "getPublicShop"),
    async reviewApplication({ actor, params }) {
      requireAdministrator(actor);
      const { applicationId } = params;
      if (!APPLICATION_ID_PATTERN.test(applicationId)) {
        throw applicationNotFound();
      }
      return inTransaction(database, async (client) => {
        const result = await client.query(
          `SELECT ${APPLICATION_COLUMNS}
           FROM shop_applications AS application
           JOIN users AS applicant ON applicant.id = application.applicant_user_id
           WHERE application.id = $1
           FOR UPDATE OF application`,
          [applicationId],
        );
        if (result.rows.length === 0) {
          throw applicationNotFound();
        }
        const audit = await client.query(
          `INSERT INTO shop_application_audit
             (id, application_id, actor_user_id, action, outcome)
           VALUES ($1, $2, $3, 'review', 'succeeded')
           RETURNING created_at AS "reviewedAt"`,
          [randomUUID(), applicationId, actor.userId],
        );
        return toAdminApplication({
          ...result.rows[0],
          reviewedAt: audit.rows[0].reviewedAt,
          reviewedByUserId: actor.userId,
        });
      });
    },
    async decideApplication({ actor, params, body }) {
      requireAdministrator(actor);
      const { applicationId } = params;
      if (!APPLICATION_ID_PATTERN.test(applicationId)) {
        throw applicationNotFound();
      }
      const { decision, reason } = validateDecisionBody(body);
      try {
        return await inTransaction(database, async (client) => {
          const current = await client.query(
            `SELECT ${APPLICATION_COLUMNS}
             FROM shop_applications AS application
             JOIN users AS applicant ON applicant.id = application.applicant_user_id
             WHERE application.id = $1
             FOR UPDATE OF application`,
            [applicationId],
          );
          if (current.rows.length === 0) {
            throw applicationNotFound();
          }
          const application = current.rows[0];
          if (application.status !== "pending") {
            if (application.decision === decision) {
              return toAdminApplication(application);
            }
            throw applicationAlreadyDecided();
          }

          let shopId = null;
          if (decision === "approve") {
            if (application.applicantStatus !== "active") {
              throw applicationApplicantInactive();
            }
            await client.query(
              `INSERT INTO user_roles (user_id, role_code)
               VALUES ($1, 'seller')
               ON CONFLICT (user_id, role_code) DO NOTHING`,
              [application.applicantUserId],
            );
            shopId = randomUUID();
            await client.query(
              `INSERT INTO shops (id, owner_user_id, slug, name, status)
               VALUES ($1, $2, $3, $4, 'active')`,
              [shopId, application.applicantUserId, application.slug, application.name],
            );
            await client.query(
              `INSERT INTO shop_memberships (shop_id, user_id, membership_type)
               VALUES ($1, $2, 'owner')`,
              [shopId, application.applicantUserId],
            );
          }

          const updated = await client.query(
            `UPDATE shop_applications
             SET status = $2,
                 decision = $3,
                 decision_reason = $4,
                 decided_by_user_id = $5,
                 decided_at = now(),
                 shop_id = $6
             WHERE id = $1 AND status = 'pending'
             RETURNING ${APPLICATION_RETURN_COLUMNS}`,
            [
              applicationId,
              decision === "approve" ? "approved" : "rejected",
              decision,
              reason,
              actor.userId,
              shopId,
            ],
          );
          await client.query(
            `INSERT INTO shop_application_audit
               (id, application_id, actor_user_id, action, reason, outcome)
             VALUES ($1, $2, $3, $4, $5, 'succeeded')`,
            [randomUUID(), applicationId, actor.userId, decision, reason],
          );
          return toAdminApplication({
            ...updated.rows[0],
            applicantStatus: application.applicantStatus,
          });
        });
      } catch (error) {
        mapSlugConflict(error);
      }
    },
  });
}
