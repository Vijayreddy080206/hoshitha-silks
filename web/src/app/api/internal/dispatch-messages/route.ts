import { connection } from "next/server";
import { getDb } from "@/database";
import { pruneRateLimits } from "@/backend/rate-limit";
import { notificationHealth, sendWaiting } from "@/backend/services/notifications";
import { requestIdFrom, verifyCronAuth } from "@/backend/internal-auth";
import { logger } from "@/backend/logger";

/**
 * Independent notification worker & maintenance trigger endpoint.
 * Call every 1–5 minutes from an external scheduler with `Authorization: Bearer <CRON_SECRET>`.
 * Also prunes expired PostgreSQL rate-limit rows older than 24 hours.
 */
export async function POST(req: Request) {
  await connection();
  const requestId = requestIdFrom(req);
  if (!verifyCronAuth(req)) {
    logger.warn("worker.unauthorized", { requestId });
    return new Response("Unauthorized", { status: 401, headers: { "x-request-id": requestId } });
  }
  try {
    const db = await getDb();
    const [result, prunedRateLimits] = await Promise.all([
      sendWaiting(db, undefined, 50),
      pruneRateLimits(db),
    ]);
    const health = await notificationHealth(db);
    logger.info("worker.dispatch_messages", { requestId, ...result, prunedRateLimits, health });
    return Response.json(
      { ok: true, requestId, ...result, prunedRateLimits, health },
      { headers: { "cache-control": "no-store", "x-request-id": requestId } },
    );
  } catch (err) {
    logger.error("worker.dispatch_failed", { requestId, err });
    return Response.json(
      { ok: false, requestId },
      { status: 500, headers: { "cache-control": "no-store", "x-request-id": requestId } },
    );
  }
}
