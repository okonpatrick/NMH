import { randomUUID } from "node:crypto";
import { throwTranslatedPersistenceError } from "../../database/persistence-errors.js";
import { notImplemented } from "../not-implemented.js";

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SLUG_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const PRICE_PATTERN = /^(0|[1-9][0-9]{0,9})(\.[0-9]{1,2})?$/;
const FIELDS = ["slug", "title", "description", "unitPrice", "currency"];
const LISTING_STATUSES = new Set(["draft", "published", "paused", "removed"]);
const LISTING_COLUMNS = `l.id, l.shop_id AS "shopId", l.slug, l.title, l.description,
  l.unit_price::text AS "unitPrice", l.currency, l.status,
  l.created_at AS "createdAt", l.updated_at AS "updatedAt"`;
const LISTING_CURSOR_TIMESTAMP = `to_char(l.created_at AT TIME ZONE 'UTC',
  'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "cursorCreatedAt"`;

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

function listingStateConflict() {
  return new CatalogueError({
    status: 409,
    code: "LISTING_STATE_CONFLICT",
    title: "Listing state conflict",
  });
}

function validatePublication(body) {
  if (
    body === null ||
    typeof body !== "object" ||
    Array.isArray(body) ||
    Object.keys(body).some((field) => field !== "action")
  ) {
    throw validationError([
      { code: "INVALID_OBJECT", message: "Request body must contain only action.", pointer: "/" },
    ]);
  }
  if (body.action !== "publish" && body.action !== "pause") {
    throw validationError([
      { code: "INVALID_ACTION", message: "Action must be publish or pause.", pointer: "/action" },
    ]);
  }
  return body.action;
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
    const suppliedTitle = typeof body.title === "string" ? body.title : "";
    const title = suppliedTitle.trim();
    if (!title || [...suppliedTitle].length > 140 || /[\u0000-\u001f\u007f]/.test(suppliedTitle)) errors.push({ code: "INVALID_TITLE", message: "Listing title must contain 1 to 140 printable characters.", pointer: "/title" });
    else values.title = title;
  }
  if (Object.hasOwn(body, "description")) {
    const { description } = body;
    if (typeof description !== "string" || [...description].length > 5000 || /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(description)) errors.push({ code: "INVALID_DESCRIPTION", message: "Description must be at most 5000 printable characters.", pointer: "/description" });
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

function requireSeller(actor) {
  if (!actor?.roles?.includes("seller")) throw new CatalogueError({ status: 403, code: "FORBIDDEN", title: "Forbidden" });
}

function validId(id) { return typeof id === "string" && UUID_PATTERN.test(id); }

function invalidPageControl() {
  throw new CatalogueError({ status: 400, code: "INVALID_REQUEST", title: "Invalid request" });
}

const SELLER_LIST_QUERY_FIELDS = new Set(["pageSize", "cursor", "status"]);

const CURSOR_TIMESTAMP = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})\.(\d{6})Z$/;

function isCursorTimestamp(value) {
  if (typeof value !== "string") return false;
  const match = CURSOR_TIMESTAMP.exec(value);
  if (!match) return false;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const hour = Number(match[4]);
  const minute = Number(match[5]);
  const second = Number(match[6]);
  if (year < 1 || month < 1 || month > 12 || hour > 23 || minute > 59 || second > 59) return false;
  const leap = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
  const daysInMonth = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
  return day >= 1 && day <= daysInMonth[month - 1];
}

function parsePageControls(query = {}, shopId) {
  if (
    query === null ||
    typeof query !== "object" ||
    Array.isArray(query) ||
    Object.keys(query).some((field) => !SELLER_LIST_QUERY_FIELDS.has(field))
  ) {
    invalidPageControl();
  }
  const pageSizeValue = query.pageSize ?? "20";
  if (typeof pageSizeValue !== "string" || !/^[1-9][0-9]*$/.test(pageSizeValue)) {
    invalidPageControl();
  }
  const pageSize = Number(pageSizeValue);
  if (pageSize < 1 || pageSize > 100) {
    invalidPageControl();
  }
  const status = query.status ?? null;
  if (status !== null && (typeof status !== "string" || !LISTING_STATUSES.has(status))) {
    invalidPageControl();
  }
  if (query.cursor === undefined) return { pageSize, cursor: null, status };
  if (typeof query.cursor !== "string" || query.cursor.length < 1 || query.cursor.length > 512) {
    invalidPageControl();
  }
  if (!/^[A-Za-z0-9_-]+$/.test(query.cursor)) invalidPageControl();
  try {
    const encodedCursor = Buffer.from(query.cursor, "base64url");
    if (encodedCursor.toString("base64url") !== query.cursor) throw new Error("invalid cursor encoding");
    const cursor = JSON.parse(encodedCursor.toString("utf8"));
    if (
      !validId(cursor?.id) ||
      !isCursorTimestamp(cursor?.createdAt) ||
      cursor?.shopId !== shopId ||
      cursor?.status !== status ||
      cursor?.pageSize !== pageSize
    ) {
      throw new Error("invalid cursor");
    }
    return { pageSize, cursor, status };
  } catch {
    invalidPageControl();
  }
}

function encodeCursor(listing, shopId, status, pageSize) {
  return Buffer.from(JSON.stringify({
    createdAt: listing.cursorCreatedAt,
    id: listing.id,
    shopId,
    status,
    pageSize,
  })).toString("base64url");
}

export function createCatalogueService({ database } = {}) {
  return Object.freeze({
    browseListings: () => notImplemented("catalogue", "browseListings"),
    getListing: () => notImplemented("catalogue", "getListing"),
    async listSellerListings({ actor, params, query }) {
      requireSeller(actor);
      const { shopId } = params;
      if (!validId(shopId)) throw inaccessibleListing();
      const { pageSize, cursor, status } = parsePageControls(query, shopId);
      const result = await database.query(
        `SELECT ${LISTING_COLUMNS}, ${LISTING_CURSOR_TIMESTAMP}
         FROM shops AS s
         LEFT JOIN listings AS l ON l.shop_id = s.id
           AND ($3::timestamptz IS NULL OR l.created_at > $3 OR (l.created_at = $3 AND l.id > $4::uuid))
           AND (l.status <> 'removed' OR $5::text = 'removed')
           AND ($5::text IS NULL OR l.status = $5)
         WHERE s.id = $1
           AND s.owner_user_id = $2
         ORDER BY l.created_at, l.id
         LIMIT $6`,
        [shopId, actor.userId, cursor?.createdAt ?? null, cursor?.id ?? null, status, pageSize + 1],
      );
      if (!result.rows.length) throw inaccessibleListing();
      const listingRows = result.rows.filter(({ id }) => id !== null);
      const hasNextPage = listingRows.length > pageSize;
      const pageRows = hasNextPage ? listingRows.slice(0, pageSize) : listingRows;
      const data = pageRows.map(({ cursorCreatedAt, ...listing }) => listing);
      return {
        data,
        page: {
          pageSize,
          ...(hasNextPage
            ? { nextCursor: encodeCursor(pageRows.at(-1), shopId, status, pageSize) }
            : {}),
        },
      };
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
        const result = await database.query(`INSERT INTO listings (id, shop_id, slug, title, description, unit_price, currency) SELECT $1, s.id, $2, $3, $4, $5, $6 FROM shops AS s WHERE s.id = $7 AND s.owner_user_id = $8 AND s.status = 'active' RETURNING id, shop_id AS "shopId", slug, title, description, unit_price::text AS "unitPrice", currency, status, created_at AS "createdAt", updated_at AS "updatedAt"`, [randomUUID(), values.slug, values.title, values.description, values.unitPrice, values.currency, shopId, actor.userId]);
        if (!result.rows.length) throw inaccessibleListing();
        return result.rows[0];
      } catch (error) { throwTranslatedPersistenceError(error, { resourceType: "listing" }); }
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
      } catch (error) { throwTranslatedPersistenceError(error, { resourceType: "listing" }); }
    },
    async archiveListing({ actor, params }) {
      requireSeller(actor);
      const { shopId, listingId } = params;
      if (!validId(shopId) || !validId(listingId)) throw inaccessibleListing();
      const result = await database.query(
        `UPDATE listings AS l
         SET status = 'removed',
             updated_at = CASE WHEN l.status = 'removed' THEN l.updated_at ELSE now() END
         FROM shops AS s
         WHERE l.id = $1
           AND l.shop_id = $2
           AND s.id = l.shop_id
           AND s.owner_user_id = $3
         RETURNING l.id`,
        [listingId, shopId, actor.userId],
      );
      if (!result.rows.length) throw inaccessibleListing();
    },
    async setPublication({ actor, params, body }) {
      requireSeller(actor);
      const { shopId, listingId } = params;
      if (!validId(shopId) || !validId(listingId)) throw inaccessibleListing();
      const action = validatePublication(body);
      const current = await database.query(
        `SELECT l.status, s.status AS "shopStatus"
         FROM listings AS l
         JOIN shops AS s ON s.id = l.shop_id
         WHERE l.id = $1 AND l.shop_id = $2 AND s.owner_user_id = $3`,
        [listingId, shopId, actor.userId],
      );
      if (!current.rows.length) throw inaccessibleListing();
      const { status, shopStatus } = current.rows[0];
      const allowed = action === "publish"
        ? ["draft", "paused"].includes(status) && shopStatus === "active"
        : action === "pause" && status === "published";
      if (!allowed) throw listingStateConflict();
      const nextStatus = action === "publish" ? "published" : "paused";
      const result = await database.query(
        `UPDATE listings AS l
         SET status = $4, updated_at = now()
         FROM shops AS s
         WHERE l.id = $1
           AND l.shop_id = $2
           AND s.id = l.shop_id
           AND s.owner_user_id = $3
           AND s.status = 'active'
           AND (($5 = 'publish' AND l.status IN ('draft', 'paused'))
             OR ($5 = 'pause' AND l.status = 'published'))
         RETURNING l.id, l.shop_id AS "shopId", l.slug, l.title, l.description,
           l.unit_price::text AS "unitPrice", l.currency, l.status,
           l.created_at AS "createdAt", l.updated_at AS "updatedAt"`,
        [listingId, shopId, actor.userId, nextStatus, action],
      );
      if (!result.rows.length) throw listingStateConflict();
      return result.rows[0];
    },
  });
}
