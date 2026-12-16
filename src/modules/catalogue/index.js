import { randomUUID } from "node:crypto";
import { notImplemented } from "../not-implemented.js";

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SLUG_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const PRICE_PATTERN = /^(0|[1-9][0-9]{0,9})(\.[0-9]{1,2})?$/;
const FIELDS = ["slug", "title", "description", "unitPrice", "currency"];
const LISTING_COLUMNS = `l.id, l.shop_id AS "shopId", l.slug, l.title, l.description,
  l.unit_price::text AS "unitPrice", l.currency, l.status,
  l.created_at AS "createdAt", l.updated_at AS "updatedAt"`;

export class CatalogueError extends Error {
  constructor({ status, code, title, errors }) {
    super(title);
    this.status = status;
    this.code = code;
    this.title = title;
    this.errors = errors;
  }
}

function validationError(errors) {
  return new CatalogueError({ status: 422, code: "VALIDATION_FAILED", title: "Validation failed", errors });
}

function inaccessibleListing() {
  return new CatalogueError({ status: 404, code: "NOT_FOUND", title: "Not found" });
}

function validateListing(body, { creating }) {
  if (body === null || typeof body !== "object" || Array.isArray(body)) {
    throw validationError([{ code: "INVALID_OBJECT", message: "Request body must be an object.", pointer: "/" }]);
  }
  const errors = [];
  if (Object.keys(body).some((field) => !FIELDS.includes(field))) {
    errors.push({ code: "UNKNOWN_PROPERTY", message: "Request body contains an unsupported property.", pointer: "/" });
  }
  if (!creating && !FIELDS.some((field) => Object.hasOwn(body, field))) {
    errors.push({ code: "EMPTY_UPDATE", message: "Provide at least one listing field to update.", pointer: "/" });
  }
  const values = {};
  for (const field of FIELDS) {
    if (creating && !Object.hasOwn(body, field)) errors.push({ code: "REQUIRED", message: `${field} is required.`, pointer: `/${field}` });
  }
  if (Object.hasOwn(body, "slug")) {
    const { slug } = body;
    if (typeof slug !== "string" || slug.length < 2 || slug.length > 120 || !SLUG_PATTERN.test(slug)) errors.push({ code: "INVALID_SLUG", message: "Listing slug must use 2 to 120 lowercase letters, numbers, or hyphens.", pointer: "/slug" });
    else values.slug = slug;
  }
  if (Object.hasOwn(body, "title")) {
    const title = typeof body.title === "string" ? body.title.trim() : "";
    if (!title || [...title].length > 140 || /[\u0000-\u001f\u007f]/.test(title)) errors.push({ code: "INVALID_TITLE", message: "Listing title must contain 1 to 140 printable characters.", pointer: "/title" });
    else values.title = title;
  }
  if (Object.hasOwn(body, "description")) {
    const { description } = body;
    if (typeof description !== "string" || description.length > 5000 || /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(description)) errors.push({ code: "INVALID_DESCRIPTION", message: "Description must be at most 5000 printable characters.", pointer: "/description" });
    else values.description = description;
  }
  if (Object.hasOwn(body, "unitPrice")) {
    if (typeof body.unitPrice !== "string" || !PRICE_PATTERN.test(body.unitPrice)) errors.push({ code: "INVALID_UNIT_PRICE", message: "Unit price must be a non-negative decimal with at most two fractional digits.", pointer: "/unitPrice" });
    else values.unitPrice = body.unitPrice;
  }
  if (Object.hasOwn(body, "currency")) {
    if (typeof body.currency !== "string" || !/^[A-Z]{3}$/.test(body.currency)) errors.push({ code: "INVALID_CURRENCY", message: "Currency must be a three-letter uppercase code.", pointer: "/currency" });
    else values.currency = body.currency;
  }
  if (errors.length) throw validationError(errors);
  return values;
}

function mapConflict(error) {
  if (error?.code === "23505" && error.constraint === "listings_shop_slug_uq") throw new CatalogueError({ status: 409, code: "LISTING_SLUG_UNAVAILABLE", title: "Listing slug unavailable" });
  if (error?.code === "23503") throw inaccessibleListing();
  throw error;
}

function requireSeller(actor) {
  if (!actor?.roles?.includes("seller")) throw new CatalogueError({ status: 403, code: "FORBIDDEN", title: "Forbidden" });
}

function validId(id) { return typeof id === "string" && UUID_PATTERN.test(id); }

export function createCatalogueService({ database } = {}) {
  return Object.freeze({
    browseListings: () => notImplemented("catalogue", "browseListings"),
    getListing: () => notImplemented("catalogue", "getListing"),
    async listSellerListings({ actor, params }) {
      requireSeller(actor);
      const { shopId } = params;
      if (!validId(shopId)) throw inaccessibleListing();
      const result = await database.query(`SELECT ${LISTING_COLUMNS} FROM listings AS l JOIN shops AS s ON s.id = l.shop_id WHERE l.shop_id = $1 AND s.owner_user_id = $2 ORDER BY l.created_at DESC, l.id`, [shopId, actor.userId]);
      return { data: result.rows, page: { pageSize: result.rows.length } };
    },
    async getSellerListing({ actor, params }) {
      requireSeller(actor);
      const { shopId, listingId } = params;
      if (!validId(shopId) || !validId(listingId)) throw inaccessibleListing();
      const result = await database.query(`SELECT ${LISTING_COLUMNS} FROM listings AS l JOIN shops AS s ON s.id = l.shop_id WHERE l.id = $1 AND l.shop_id = $2 AND s.owner_user_id = $3`, [listingId, shopId, actor.userId]);
      if (!result.rows.length) throw inaccessibleListing();
      return result.rows[0];
    },
    async createListing({ actor, params, body }) {
      requireSeller(actor);
      const { shopId } = params;
      if (!validId(shopId)) throw inaccessibleListing();
      const values = validateListing(body, { creating: true });
      try {
        const result = await database.query(`INSERT INTO listings (id, shop_id, seller_user_id, slug, title, description, unit_price, currency) SELECT $1, s.id, s.owner_user_id, $2, $3, $4, $5, $6 FROM shops AS s WHERE s.id = $7 AND s.owner_user_id = $8 AND s.status = 'active' RETURNING id, shop_id AS "shopId", slug, title, description, unit_price::text AS "unitPrice", currency, status, created_at AS "createdAt", updated_at AS "updatedAt"`, [randomUUID(), values.slug, values.title, values.description, values.unitPrice, values.currency, shopId, actor.userId]);
        if (!result.rows.length) throw inaccessibleListing();
        return result.rows[0];
      } catch (error) { mapConflict(error); }
    },
    async updateListing({ actor, params, body }) {
      requireSeller(actor);
      const { shopId, listingId } = params;
      if (!validId(shopId) || !validId(listingId)) throw inaccessibleListing();
      const values = validateListing(body, { creating: false });
      try {
        const result = await database.query(`UPDATE listings AS l SET slug = COALESCE($4, l.slug), title = COALESCE($5, l.title), description = COALESCE($6, l.description), unit_price = COALESCE($7, l.unit_price), currency = COALESCE($8, l.currency), updated_at = now() FROM shops AS s WHERE l.id = $1 AND l.shop_id = $2 AND s.id = l.shop_id AND s.owner_user_id = $3 AND s.status = 'active' RETURNING l.id, l.shop_id AS "shopId", l.slug, l.title, l.description, l.unit_price::text AS "unitPrice", l.currency, l.status, l.created_at AS "createdAt", l.updated_at AS "updatedAt"`, [listingId, shopId, actor.userId, values.slug ?? null, values.title ?? null, values.description ?? null, values.unitPrice ?? null, values.currency ?? null]);
        if (!result.rows.length) throw inaccessibleListing();
        return result.rows[0];
      } catch (error) { mapConflict(error); }
    },
    setPublication: () => notImplemented("catalogue", "setPublication"),
  });
}
