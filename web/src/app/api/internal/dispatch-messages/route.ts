import { timingSafeEqual } from "node:crypto";
import { connection } from "next/server";
import { getDb } from "@/database";
import { notificationHealth, sendWaiting } from "@/backend/services/notifications";
import { logger } from "@/backend/logger";

/**
 * Independent notification worker trigger endpoint.
 * Call every 1–5 minutes from an external scheduler (Vercel Cron, GitHub Actions, systemd,
 * or uptime runner) with `Authorization: Bearer <CRON_SECRET>`.
 * Fails closed when CRON_SECRET is unset.
 */
function authorized(req: Request): boolean {
  const secret = process.env.CRON_SECRET;
  if (!secret || secret.length < 16) return false;
  const authHeader = req.headers.get("authorization") ?? "";
  const prefix = "Bearer ";
  if (!authHeader.startsWith(prefix)) return false;
  const token = authHeader.slice(prefix.length);
  const a = Buffer.from(token);
  const b = Buffer.from(secret);
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

export async function POST(req: Request) {
  await connection();
  if (!authorized(req)) {
    return new Response("Unauthorized", { status: 401 });
  }
  const db = await getDb();
  const result = await sendWaiting(db, undefined, 50);
  const health = await notificationHealth(db);
  logger.info("worker.dispatch_messages", { ...result, health });
  return Response.json({ ok: true, ...result, health }, { headers: { "cache-control": "no-store" } });
}
