import { createHash, timingSafeEqual } from "crypto";

const BEARER = "Bearer ";
const NO_STORE = { "Cache-Control": "no-store" };

/**
 * Bearer-token check for the agent import API. The server token comes from
 * IMPORT_API_TOKEN (Worker secret in production, .env.local in dev); it is
 * never stored in the database or sent to the browser.
 *
 * Digests are compared so a missing token fails closed and the comparison
 * does not depend on string length.
 */
export function isAuthorizedRequest(request: Request): boolean {
  const expected = process.env.IMPORT_API_TOKEN;
  if (!expected) return false;

  const header = request.headers.get("authorization");
  if (!header?.startsWith(BEARER)) return false;
  const provided = header.slice(BEARER.length).trim();
  if (!provided) return false;

  const a = createHash("sha256").update(expected).digest();
  const b = createHash("sha256").update(provided).digest();
  return timingSafeEqual(a, b);
}

export function unauthorizedResponse() {
  return Response.json({ error: "Unauthorized" }, { status: 401, headers: NO_STORE });
}

export function noStoreHeaders() {
  return NO_STORE;
}
