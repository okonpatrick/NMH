import { createHmac, timingSafeEqual } from "node:crypto";

const TOKEN_ISSUER = "neighbourhood-market-hub";
const TOKEN_AUDIENCE = "neighbourhood-market-hub-api";
const MAX_TOKEN_LENGTH = 8192;
const MAX_TOKEN_LIFETIME_SECONDS = 900;
const USER_ID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const BASE64URL_PATTERN = /^[A-Za-z0-9_-]+$/;

function decodeJsonSegment(segment) {
  if (!BASE64URL_PATTERN.test(segment)) {
    return null;
  }
  try {
    const value = JSON.parse(Buffer.from(segment, "base64url").toString("utf8"));
    return value !== null && typeof value === "object" && !Array.isArray(value)
      ? value
      : null;
  } catch {
    return null;
  }
}

function verifyAccessToken(token, tokenSecret, nowSeconds) {
  if (typeof token !== "string" || token.length > MAX_TOKEN_LENGTH) {
    return null;
  }
  const segments = token.split(".");
  if (segments.length !== 3 || segments.some((segment) => !segment)) {
    return null;
  }
  const [encodedHeader, encodedPayload, encodedSignature] = segments;
  if (!BASE64URL_PATTERN.test(encodedSignature)) {
    return null;
  }
  const header = decodeJsonSegment(encodedHeader);
  const claims = decodeJsonSegment(encodedPayload);
  if (
    !header ||
    Object.keys(header).length !== 2 ||
    header.alg !== "HS256" ||
    header.typ !== "JWT" ||
    !claims
  ) {
    return null;
  }

  const signature = Buffer.from(encodedSignature, "base64url");
  if (signature.length !== 32) {
    return null;
  }
  const expectedSignature = createHmac("sha256", tokenSecret)
    .update(`${encodedHeader}.${encodedPayload}`)
    .digest();
  if (!timingSafeEqual(signature, expectedSignature)) {
    return null;
  }

  if (
    claims.iss !== TOKEN_ISSUER ||
    claims.aud !== TOKEN_AUDIENCE ||
    typeof claims.sub !== "string" ||
    !USER_ID_PATTERN.test(claims.sub) ||
    !Number.isSafeInteger(claims.iat) ||
    !Number.isSafeInteger(claims.exp) ||
    claims.iat > nowSeconds ||
    claims.exp <= nowSeconds ||
    claims.exp <= claims.iat ||
    claims.exp - claims.iat > MAX_TOKEN_LIFETIME_SECONDS
  ) {
    return null;
  }
  return claims;
}

export async function authenticateRequest(
  request,
  { identity, tokenSecret, nowSeconds = Math.floor(Date.now() / 1000) },
) {
  if (
    typeof tokenSecret !== "string" ||
    Buffer.byteLength(tokenSecret, "utf8") < 32
  ) {
    return null;
  }
  const authorization = request.headers.authorization;
  if (typeof authorization !== "string" || authorization.length > MAX_TOKEN_LENGTH + 16) {
    return null;
  }
  const match = /^Bearer ([^\s]+)$/i.exec(authorization);
  if (!match) {
    return null;
  }
  const claims = verifyAccessToken(match[1], tokenSecret, nowSeconds);
  if (!claims) {
    return null;
  }

  const actor = await identity.getAuthenticatedActor({ userId: claims.sub });
  if (
    !actor ||
    actor.userId !== claims.sub ||
    !Array.isArray(actor.roles) ||
    actor.roles.some((role) => typeof role !== "string")
  ) {
    return null;
  }
  return Object.freeze({
    userId: actor.userId,
    roles: Object.freeze([...actor.roles]),
  });
}
