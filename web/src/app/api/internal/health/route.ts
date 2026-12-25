import { connection } from "next/server";
import { sql } from "drizzle-orm";
import { dbKind, getDb } from "@/database";
import { notificationHealth } from "@/backend/services/notifications";
import { storageUsageBytes, MAX_STORAGE_BYTES } from "@/backend/storage/photos";
import { razorpayConfigured, razorpayWebhookSecret } from "@/backend/services/payments";
import { requestIdFrom, verifyCronAuth } from "@/backend/internal-auth";
import { logger } from "@/backend/logger";

/**
 * Authenticated operational diagnostics endpoint (protected by CRON_SECRET).
 * Separates public liveness (`/api/health`) from detailed dependency telemetry.
 */
export async function GET(req: Request) {
  await connection();
  const requestId = requestIdFrom(req);
  if (!verifyCronAuth(req)) {
    return new Response("Unauthorized", { status: 401, headers: { "x-request-id": requestId } });
  }
  try {
    const db = await getDb();
    await db.execute(sql`select 1`);
    const [notifications, storageBytes] = await Promise.all([
      notificationHealth(db),
      storageUsageBytes(),
    ]);
    return Response.json(
      {
        ok: true,
        requestId,
        database: { ok: true, kind: dbKind() },
        notifications,
        storage: { usedBytes: storageBytes, quotaBytes: MAX_STORAGE_BYTES },
        integrations: {
          smsConfigured: Boolean(process.env.SMS_PROVIDER),
          emailConfigured: Boolean(process.env.EMAIL_PROVIDER),
          razorpayConfigured: razorpayConfigured(),
          razorpayWebhookConfigured: Boolean(razorpayWebhookSecret()),
          trustedProxyHeader: Boolean(process.env.TRUSTED_PROXY_IP_HEADER),
        },
      },
      { headers: { "cache-control": "no-store", "x-request-id": requestId } },
    );
  } catch (err) {
    logger.error("internal.health_failed", { requestId, err });
    return Response.json(
      { ok: false, requestId, database: { ok: false } },
      { status: 503, headers: { "cache-control": "no-store", "x-request-id": requestId } },
    );
  }
}
