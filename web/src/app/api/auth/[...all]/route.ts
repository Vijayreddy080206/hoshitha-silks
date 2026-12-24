import { toNextJsHandler } from "better-auth/next-js";
import { auth } from "@/backend/auth/auth";
import { dbReady } from "@/database";
import { logger } from "@/backend/logger";

/** Every sign-in request (codes, passwords, sessions) — after the database is ready. */
const handler = toNextJsHandler(auth);

function isBlockedAuthPath(req: Request) {
  let raw = new URL(req.url).pathname;
  try {
    raw = decodeURIComponent(raw);
  } catch {
    return true; // reject malformed percent-encoding outright
  }
  const normalized = raw.replace(/\/+/g, "/").toLowerCase();
  return normalized.startsWith("/api/auth/admin");
}

export async function GET(req: Request) {
  if (isBlockedAuthPath(req)) {
    logger.warn("auth.blocked_admin_path", { method: "GET" });
    return new Response("Not found", { status: 404 });
  }
  await dbReady();
  return handler.GET(req);
}

export async function POST(req: Request) {
  if (isBlockedAuthPath(req)) {
    logger.warn("auth.blocked_admin_path", { method: "POST" });
    return new Response("Not found", { status: 404 });
  }
  await dbReady();
  return handler.POST(req);
}
