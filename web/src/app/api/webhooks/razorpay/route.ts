import { connection } from "next/server";
import { getDb } from "@/database";
import { logger } from "@/backend/logger";
import { requestIdFrom } from "@/backend/internal-auth";
import {
  processRazorpayWebhookEvent,
  razorpayWebhookSecret,
  verifyRazorpayWebhookSignature,
} from "@/backend/services/payments";

const MAX_WEBHOOK_BYTES = 512 * 1024;
const EVENT_ID_RE = /^[a-zA-Z0-9._:-]{1,128}$/;

/** Read request body as bytes up to `maxBytes`, aborting immediately if exceeded (handles chunked encoding). */
async function readBoundedText(req: Request, maxBytes: number): Promise<string | null> {
  if (!req.body) return "";
  const reader = req.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel().catch(() => {});
      return null;
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks, total).toString("utf8");
}

/**
 * Signed Razorpay webhook receiver.
 * Fails closed (503) if RAZORPAY_WEBHOOK_SECRET is not configured.
 * Streams with a strict 512 KB cap (chunked-safe), verifies HMAC-SHA256 over raw body,
 * validates event ID format, and deduplicates replays via `webhook_event (provider, event_id)`.
 */
export async function POST(req: Request) {
  await connection();
  const requestId = requestIdFrom(req);
  const secret = razorpayWebhookSecret();
  if (!secret) {
    return Response.json(
      { error: "Razorpay webhooks are not configured." },
      { status: 503, headers: { "x-request-id": requestId } },
    );
  }

  const rawLen = req.headers.get("content-length");
  if (rawLen !== null) {
    const len = Number(rawLen);
    if (!Number.isFinite(len) || len < 0 || len > MAX_WEBHOOK_BYTES) {
      return Response.json(
        { error: "Webhook payload too large." },
        { status: 413, headers: { "x-request-id": requestId } },
      );
    }
  }

  const rawBody = await readBoundedText(req, MAX_WEBHOOK_BYTES);
  if (rawBody === null) {
    return Response.json(
      { error: "Webhook payload too large." },
      { status: 413, headers: { "x-request-id": requestId } },
    );
  }

  const signature = req.headers.get("x-razorpay-signature") ?? "";
  if (!verifyRazorpayWebhookSignature(rawBody, signature, secret)) {
    logger.warn("webhook.razorpay_invalid_signature", { requestId });
    return Response.json({ error: "Invalid signature." }, { status: 401, headers: { "x-request-id": requestId } });
  }

  let parsed: { event?: string };
  try {
    parsed = JSON.parse(rawBody);
  } catch {
    return Response.json({ error: "Invalid JSON payload." }, { status: 400, headers: { "x-request-id": requestId } });
  }
  const eventId = req.headers.get("x-razorpay-event-id") ?? "";
  const eventType = typeof parsed.event === "string" ? parsed.event : "";
  if (!EVENT_ID_RE.test(eventId) || !eventType) {
    return Response.json({ error: "Missing or invalid webhook event metadata." }, { status: 400, headers: { "x-request-id": requestId } });
  }

  try {
    const db = await getDb();
    const result = await processRazorpayWebhookEvent(db, {
      eventId,
      eventType,
      payload: parsed as Record<string, unknown>,
    });
    logger.info("webhook.razorpay_processed", { requestId, eventId, eventType, ...result });
    return Response.json({ ok: true, requestId, ...result }, { headers: { "x-request-id": requestId } });
  } catch (err) {
    logger.error("webhook.razorpay_failed", { requestId, eventId, eventType, err });
    return Response.json({ error: "Webhook processing failed.", requestId }, { status: 500, headers: { "x-request-id": requestId } });
  }
}
