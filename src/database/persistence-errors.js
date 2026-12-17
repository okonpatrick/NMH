const UNIQUE_CONFLICTS = new Map([
  ["shops_slug_uq", {
    status: 409,
    code: "SHOP_SLUG_UNAVAILABLE",
    title: "Shop slug unavailable",
    category: "slug_conflict",
    resourceType: "shop",
  }],
  ["listings_shop_slug_uq", {
    status: 409,
    code: "LISTING_SLUG_UNAVAILABLE",
    title: "Listing slug unavailable",
    category: "slug_conflict",
    resourceType: "listing",
  }],
  ["shop_applications_one_pending_per_applicant_uq", {
    status: 409,
    code: "APPLICATION_ALREADY_PENDING",
    title: "Application already pending",
    category: "application_conflict",
    resourceType: "shop_application",
  }],
]);

const MISSING_REFERENCES = new Set([
  "shops_owner_fk",
  "listings_shop_fk",
  "listings_shop_owner_fk",
  "shop_applications_applicant_fk",
  "shop_applications_decider_fk",
]);

const FIELD_CONSTRAINTS = new Map([
  ["shops_name_check", ["shop", "name", "INVALID_NAME", "Shop name must contain 1 to 120 printable characters."]],
  ["shops_name_length", ["shop", "name", "INVALID_NAME", "Shop name must contain 1 to 120 printable characters."]],
  ["shops_slug_check", ["shop", "slug", "INVALID_SLUG", "Shop slug must use 2 to 80 lowercase letters, numbers, or hyphens."]],
  ["shops_slug_valid", ["shop", "slug", "INVALID_SLUG", "Shop slug must use 2 to 80 lowercase letters, numbers, or hyphens."]],
  ["shop_applications_name_check", ["shop_application", "name", "INVALID_NAME", "Shop name must contain 1 to 120 printable characters."]],
  ["shop_applications_slug_check", ["shop_application", "slug", "INVALID_SLUG", "Shop slug must use 2 to 80 lowercase letters, numbers, or hyphens."]],
  ["listings_slug_check", ["listing", "slug", "INVALID_SLUG", "Listing slug must use 2 to 120 lowercase letters, numbers, or hyphens."]],
  ["listings_slug_valid", ["listing", "slug", "INVALID_SLUG", "Listing slug must use 2 to 120 lowercase letters, numbers, or hyphens."]],
  ["listings_title_check", ["listing", "title", "INVALID_TITLE", "Listing title must contain 1 to 140 printable characters."]],
  ["listings_title_length", ["listing", "title", "INVALID_TITLE", "Listing title must contain 1 to 140 printable characters."]],
  ["listings_description_length", ["listing", "description", "INVALID_DESCRIPTION", "Description must be at most 5000 printable characters."]],
  ["listings_unit_price_nonnegative", ["listing", "unitPrice", "INVALID_UNIT_PRICE", "Unit price must be a non-negative decimal with at most two fractional digits."]],
  ["listings_currency_valid", ["listing", "currency", "INVALID_CURRENCY", "Currency must be a three-letter uppercase code."]],
]);

const TRUNCATED_COLUMNS = new Map([
  ["shops.name", "shops_name_length"],
  ["shops.slug", "shops_slug_valid"],
  ["shop_applications.name", "shop_applications_name_check"],
  ["shop_applications.slug", "shop_applications_slug_check"],
  ["listings.slug", "listings_slug_valid"],
  ["listings.title", "listings_title_length"],
  ["listings.description", "listings_description_length"],
]);

export class PersistenceError extends Error {
  constructor({ status, code, title, category, resourceType, errors, databaseErrorCode }) {
    super(title);
    this.name = "PersistenceError";
    this.status = status;
    this.code = code;
    this.title = title;
    this.category = category;
    this.resourceType = resourceType;
    this.errors = errors;
    this.databaseErrorCode = databaseErrorCode;
  }
}

function validationFailure(resourceType, field, code, message, databaseErrorCode) {
  return new PersistenceError({
    status: 422,
    code: "VALIDATION_FAILED",
    title: "Validation failed",
    category: "constrained_value",
    resourceType,
    databaseErrorCode,
    errors: [{ code, message, pointer: `/${field}` }],
  });
}

function fieldConstraintFailure(constraint, databaseErrorCode) {
  const field = FIELD_CONSTRAINTS.get(constraint);
  if (!field) return undefined;
  return validationFailure(...field, databaseErrorCode);
}

export function translatePersistenceError(error, { resourceType } = {}) {
  const code = error?.code;
  const constraint = typeof error?.constraint === "string" ? error.constraint : "";

  if (code === "23505") {
    const conflict = UNIQUE_CONFLICTS.get(constraint);
    return conflict ? new PersistenceError({ ...conflict, databaseErrorCode: code }) : undefined;
  }
  if (code === "23503" && MISSING_REFERENCES.has(constraint)) {
    return new PersistenceError({
      status: 404,
      code: "NOT_FOUND",
      title: "Not found",
      category: "missing_reference",
      resourceType: constraint.startsWith("listings_") ? "listing" : resourceType,
      databaseErrorCode: code,
    });
  }
  if (code === "23514") return fieldConstraintFailure(constraint, code);
  if (code === "22001" && typeof error?.table === "string" && typeof error?.column === "string") {
    const knownConstraint = TRUNCATED_COLUMNS.get(`${error.table}.${error.column}`);
    return knownConstraint ? fieldConstraintFailure(knownConstraint, code) : undefined;
  }
  if (code === "22003" && error?.table === "listings" && error?.column === "unit_price") {
    return validationFailure(
      "listing",
      "unitPrice",
      "INVALID_UNIT_PRICE",
      "Unit price exceeds the supported storage range.",
      code,
    );
  }
  if (code === "40001" || code === "40P01") {
    return new PersistenceError({
      status: 409,
      code: "RESOURCE_CONFLICT",
      title: "Resource conflict",
      category: "concurrent_conflict",
      resourceType,
      databaseErrorCode: code,
    });
  }
  return undefined;
}

export function throwTranslatedPersistenceError(error, context) {
  throw translatePersistenceError(error, context) ?? error;
}
