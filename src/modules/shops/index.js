import { randomUUID } from "node:crypto";
import { notImplemented } from "../not-implemented.js";

const SHOP_ID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SLUG_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const SHOP_FIELDS = ["name", "slug"];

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

function inaccessibleShop(resourceId) {
  return new ShopsError({
    status: 404,
    code: "NOT_FOUND",
    title: "Not found",
    category: "inaccessible_or_missing",
    resourceId,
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

export function createShopsService({ database } = {}) {
  return Object.freeze({
    applyForShop: () => notImplemented("shops", "applyForShop"),
    async createShop({ actor, body }) {
      requireSeller(actor);
      const { name, slug } = validateShopBody(body, { creating: true });
      const shopId = randomUUID();
      try {
        return await inTransaction(database, async (client) => {
          const result = await client.query(
            `INSERT INTO shops (id, owner_user_id, slug, name, status)
             VALUES ($1, $2, $3, $4, 'active')
             RETURNING ${SHOP_COLUMNS}`,
            [shopId, actor.userId, slug, name],
          );
          await client.query(
            `INSERT INTO shop_memberships (shop_id, user_id, membership_type)
             VALUES ($1, $2, 'owner')`,
            [shopId, actor.userId],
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
    reviewApplication: () => notImplemented("shops", "reviewApplication"),
    decideApplication: () => notImplemented("shops", "decideApplication"),
  });
}
