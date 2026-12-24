import { connection } from "next/server";
import { getDb } from "@/database";
import { logger } from "@/backend/logger";
import {
  processRazorpayWebhookEvent,
  razorpayWebhookSecret,
  verifyRazorpayWebhookSignature,
} from "@/backend/services/payments";

/**
 * Signed Razorpay webhook receiver.
 * Fails closed (503) if RAZORPAY_WEBHOOK_SECRET is not configured.
 * Verifies HMAC-SHA256 signature over the exact raw request body and deduplicates
 * replays via `webhook_event (provider, event_id)`.
 */
export async function POST(req: Request) {
  await connection();
  const secret = razorpayWebhookSecret();
  if (!secret) {
    return Response.json({ error: "Razorpay webhooks are not configured." }, { status: 503 });
  }
  const signature = req.headers.get("x-razorpay-signature") ?? "";
  const rawBody = await req.text();
  if (!verifyRazorpayWebhookSignature(rawBody, signature, secret)) {
    logger.warn("webhook.razorpay_invalid_signature");
    return Response.json({ error: "Invalid signature." }, { status: 401 });
  }

  let parsed: { event?: string; account_id?: string; created_at?: number };
  try {
    parsed = JSON.parse(rawBody);
  } catch {
    return Response.json({ error: "Invalid JSON payload." }, { status: 400 });
  }
  const eventId = req.headers.get("x-razorpay-event-id") ?? "";
  const eventType = typeof parsed.event === "string" ? parsed.event : "";
  if (!eventId || !eventType) {
    return Response.json({ error: "Missing webhook event metadata." }, { status: 400 });
  }

  const db = await getDb();
  const result = await processRazorpayWebhookEvent(db, {
    eventId,
    eventType,
    payload: parsed as Record<string, unknown>,
  });
  logger.info("webhook.razorpay_processed", { eventId, eventType, ...result });
  return Response.json({ ok: true, ...result });
}
