import "server-only";
import { createHash, timingSafeEqual } from "node:crypto";

/**
 * Shared constant-time bearer secret check for internal operational endpoints.
 * Compares SHA-256 digests so secret length is never leaked via timing.
 * Fails closed when CRON_SECRET is unset or shorter than 16 characters.
 */
export function verifyCronAuth(req: Request): boolean {
  const secret = process.env.CRON_SECRET;
  if (!secret || secret.length < 16) return false;
  const authHeader = req.headers.get("authorization") ?? "";
  const prefix = "Bearer ";
  if (!authHeader.startsWith(prefix)) return false;
  const token = authHeader.slice(prefix.length);
  const a = createHash("sha256").update(token).digest();
  const b = createHash("sha256").update(secret).digest();
  return timingSafeEqual(a, b);
}

/** Read or generate a correlation request ID for structured operational logs. */
export function requestIdFrom(req: Request): string {
  const incoming = req.headers.get("x-request-id")?.trim();
  if (incoming && /^[a-zA-Z0-9._-]{8,64}$/.test(incoming)) return incoming;
  return crypto.randomUUID();
}
