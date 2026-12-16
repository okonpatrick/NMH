import { createHmac, randomBytes, randomUUID, scrypt, timingSafeEqual } from "node:crypto";
import { promisify } from "node:util";

const scryptAsync = promisify(scrypt);
const SCRYPT_OPTIONS = { N: 32768, r: 8, p: 1, maxmem: 64 * 1024 * 1024 };
const DERIVED_KEY_BYTES = 64;
const DUMMY_SALT = Buffer.alloc(16, 0x5a);
const DUMMY_KEY = Buffer.alloc(DERIVED_KEY_BYTES);
const EMAIL_PATTERN =
  /^(?:[A-Z0-9!#$%&'*+/=?^_`{|}~-]+(?:\.[A-Z0-9!#$%&'*+/=?^_`{|}~-]+)*)@(?:[A-Z0-9](?:[A-Z0-9-]{0,61}[A-Z0-9])?\.)+[A-Z]{2,63}$/i;
const ACCESS_TOKEN_TTL_SECONDS = 900;
const TOKEN_ISSUER = "neighbourhood-market-hub";
const TOKEN_AUDIENCE = "neighbourhood-market-hub-api";

export class IdentityError extends Error {
  constructor({ status, code, title, category, errors }) {
    super(title);
    this.status = status;
    this.code = code;
    this.title = title;
    this.category = category;
    this.errors = errors;
  }
}

function validationError(errors) {
  return new IdentityError({
    status: 422,
    code: "VALIDATION_FAILED",
    title: "Validation failed",
    category: "validation",
    errors,
  });
}

function validateObject(body, fields) {
  if (body === null || typeof body !== "object" || Array.isArray(body)) {
    throw validationError([
      { code: "INVALID_OBJECT", message: "Request body must be an object.", pointer: "/" },
    ]);
  }

  const errors = [];
  if (Object.keys(body).some((field) => !fields.includes(field))) {
    errors.push({
      code: "UNKNOWN_PROPERTY",
      message: "Request body contains an unsupported property.",
      pointer: "/",
    });
  }
  return errors;
}

function validateEmail(email, errors) {
  if (
    typeof email !== "string" ||
    email.length > 254 ||
    !EMAIL_PATTERN.test(email.trim())
  ) {
    errors.push({
      code: "INVALID_EMAIL",
      message: "Enter a valid email address.",
      pointer: "/email",
    });
    return null;
  }
  return email.trim().toLowerCase();
}

function validateRegistration(body) {
  const errors = validateObject(body, ["displayName", "email", "password"]);
  const email = validateEmail(body?.email, errors);
  const displayName =
    typeof body?.displayName === "string" ? body.displayName.trim() : "";
  const displayNameLength = [...displayName].length;
  if (
    displayNameLength < 1 ||
    displayNameLength > 80 ||
    /[\u0000-\u001f\u007f]/.test(displayName)
  ) {
    errors.push({
      code: "INVALID_DISPLAY_NAME",
      message: "Display name must contain 1 to 80 printable characters.",
      pointer: "/displayName",
    });
  }
  const password = typeof body?.password === "string" ? body.password : "";
  const passwordLength = [...password].length;
  if (
    passwordLength < 12 ||
    passwordLength > 128 ||
    Buffer.byteLength(password, "utf8") > 512
  ) {
    errors.push({
      code: "INVALID_PASSWORD",
      message: "Password must contain 12 to 128 characters.",
      pointer: "/password",
    });
  }
  if (errors.length > 0) {
    throw validationError(errors);
  }
  return { email, displayName, password: body.password };
}

function validateSignIn(body) {
  const errors = validateObject(body, ["email", "password"]);
  const email = validateEmail(body?.email, errors);
  const password = typeof body?.password === "string" ? body.password : "";
  const passwordLength = [...password].length;
  if (passwordLength < 1 || passwordLength > 128) {
    errors.push({
      code: "INVALID_PASSWORD",
      message: "Password must contain 1 to 128 characters.",
      pointer: "/password",
    });
  }
  if (errors.length > 0) {
    throw validationError(errors);
  }
  return { email, password: body.password };
}

async function derivePassword(password, salt) {
  return scryptAsync(password, salt, DERIVED_KEY_BYTES, SCRYPT_OPTIONS);
}

async function hashPassword(password) {
  const salt = randomBytes(16);
  const derived = await derivePassword(password, salt);
  return `scrypt$32768$8$1$${salt.toString("base64url")}$${derived.toString("base64url")}`;
}

async function verifyPassword(password, encodedHash) {
  const match =
    typeof encodedHash === "string" &&
    /^scrypt\$32768\$8\$1\$([A-Za-z0-9_-]{22})\$([A-Za-z0-9_-]{86})$/.exec(
      encodedHash,
    );
  const salt = match ? Buffer.from(match[1], "base64url") : DUMMY_SALT;
  const derived = await derivePassword(password, salt);
  const expected = match ? Buffer.from(match[2], "base64url") : DUMMY_KEY;
  return Boolean(match) && timingSafeEqual(derived, expected);
}

function createAccessToken(user, tokenSecret) {
  if (!tokenSecret) {
    throw new Error("Authentication signing secret is not configured.");
  }
  const issuedAt = Math.floor(Date.now() / 1000);
  const header = Buffer.from(JSON.stringify({ alg: "HS256", typ: "JWT" })).toString(
    "base64url",
  );
  const payload = Buffer.from(
    JSON.stringify({
      iss: TOKEN_ISSUER,
      aud: TOKEN_AUDIENCE,
      sub: user.id,
      roles: user.roles,
      iat: issuedAt,
      exp: issuedAt + ACCESS_TOKEN_TTL_SECONDS,
      jti: randomUUID(),
    }),
  ).toString("base64url");
  const signingInput = `${header}.${payload}`;
  const signature = createHmac("sha256", tokenSecret)
    .update(signingInput)
    .digest("base64url");
  return `${signingInput}.${signature}`;
}

function unauthenticatedError() {
  return new IdentityError({
    status: 401,
    code: "INVALID_CREDENTIALS",
    title: "Authentication failed",
    category: "invalid_credentials",
  });
}

function accountUnavailableError() {
  return new IdentityError({
    status: 409,
    code: "ACCOUNT_UNAVAILABLE",
    title: "Registration unavailable",
    category: "account_unavailable",
  });
}

export function createIdentityService({ database, authTokenSecret } = {}) {
  return Object.freeze({
    getCurrentUser({ actor }) {
      return { id: actor.userId, roles: actor.roles };
    },
    async getAuthenticatedActor({ userId }) {
      const result = await database.query(
        `SELECT users.id, users.status,
                COALESCE(
                    array_agg(user_roles.role_code ORDER BY user_roles.role_code)
                        FILTER (WHERE user_roles.role_code IS NOT NULL),
                    '{}'
                ) AS roles
         FROM users
         LEFT JOIN user_roles ON user_roles.user_id = users.id
         WHERE users.id = $1
         GROUP BY users.id`,
        [userId],
      );
      const user = result.rows[0];
      if (!user || user.status !== "active") {
        return null;
      }
      return { userId: user.id, roles: user.roles };
    },
    async register({ body }) {
      const { email, displayName, password } = validateRegistration(body);
      const passwordHash = await hashPassword(password);
      const user = { id: randomUUID(), email, displayName, roles: ["customer"] };
      const client = await database.connect();
      let transactionStarted = false;
      try {
        await client.query("BEGIN");
        transactionStarted = true;
        await client.query(
          "INSERT INTO users (id, email, display_name) VALUES ($1, $2, $3)",
          [user.id, user.email, user.displayName],
        );
        await client.query(
          "INSERT INTO user_credentials (user_id, password_hash) VALUES ($1, $2)",
          [user.id, passwordHash],
        );
        await client.query(
          "INSERT INTO user_roles (user_id, role_code) VALUES ($1, 'customer')",
          [user.id],
        );
        await client.query("COMMIT");
        transactionStarted = false;
      } catch (error) {
        if (transactionStarted) {
          try {
            await client.query("ROLLBACK");
          } catch {
            throw new Error("Identity registration rollback could not be confirmed.");
          }
        }
        if (error?.code === "23505" && error?.constraint === "users_email_lower_uq") {
          throw accountUnavailableError();
        }
        throw error;
      } finally {
        client.release();
      }
      return { user };
    },
    async signIn({ body }) {
      const { email, password } = validateSignIn(body);
      const result = await database.query(
        `SELECT users.id, users.email, users.display_name, users.status,
                credentials.password_hash,
                COALESCE(
                    array_agg(user_roles.role_code ORDER BY user_roles.role_code)
                        FILTER (WHERE user_roles.role_code IS NOT NULL),
                    '{}'
                ) AS roles
         FROM users
         LEFT JOIN user_credentials AS credentials ON credentials.user_id = users.id
         LEFT JOIN user_roles ON user_roles.user_id = users.id
         WHERE lower(users.email) = $1
         GROUP BY users.id, credentials.password_hash`,
        [email],
      );
      const user = result.rows[0];
      const passwordMatches = await verifyPassword(password, user?.password_hash);
      if (!user || user.status !== "active" || !passwordMatches) {
        throw unauthenticatedError();
      }
      const publicUser = {
        id: user.id,
        email: user.email,
        displayName: user.display_name,
        roles: user.roles,
      };
      return {
        accessToken: createAccessToken(publicUser, authTokenSecret),
        tokenType: "Bearer",
        expiresIn: ACCESS_TOKEN_TTL_SECONDS,
        user: publicUser,
      };
    },
  });
}
