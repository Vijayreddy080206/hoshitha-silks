import "server-only";
import { createHmac, timingSafeEqual } from "node:crypto";
import { eq } from "drizzle-orm";
import type { DB } from "@/database";
import { auditLog, order, webhookEvent } from "@/database/schema";

/**
 * Razorpay online payment integration boundary (UPI, cards, net banking).
 *
 * Fails closed whenever `RAZORPAY_KEY_ID`, `RAZORPAY_KEY_SECRET`, or
 * `RAZORPAY_WEBHOOK_SECRET` are unset — never pretends payments succeeded.
 * Verification uses timing-safe HMAC-SHA256 comparisons, and webhook processing
 * is idempotent via the unique `(provider, event_id)` constraint on `webhook_event`.
 */

export function razorpayConfigured(): boolean {
  return Boolean(process.env.RAZORPAY_KEY_ID && process.env.RAZORPAY_KEY_SECRET);
}

export function razorpayWebhookSecret(): string | null {
  const s = process.env.RAZORPAY_WEBHOOK_SECRET?.trim();
  return s && s.length >= 16 ? s : null;
}

function safeHexEqual(expectedHex: string, actualHex: string): boolean {
  if (!/^[a-f0-9]+$/i.test(actualHex) || expectedHex.length !== actualHex.length) return false;
  return timingSafeEqual(Buffer.from(expectedHex, "hex"), Buffer.from(actualHex, "hex"));
}

/** Verify Razorpay checkout payment signature (`order_id|payment_id` signed with key secret). */
export function verifyRazorpayPaymentSignature(
  razorpayOrderId: string,
  razorpayPaymentId: string,
  signature: string,
  keySecret = process.env.RAZORPAY_KEY_SECRET ?? "",
): boolean {
  if (!keySecret || !razorpayOrderId || !razorpayPaymentId || !signature) return false;
  const expected = createHmac("sha256", keySecret)
    .update(`${razorpayOrderId}|${razorpayPaymentId}`)
    .digest("hex");
  return safeHexEqual(expected, signature);
}

/** Verify Razorpay webhook signature (`X-Razorpay-Signature` header over raw body bytes). */
export function verifyRazorpayWebhookSignature(
  rawBody: string | Buffer,
  signature: string,
  webhookSecret = razorpayWebhookSecret() ?? "",
): boolean {
  if (!webhookSecret || !signature) return false;
  const expected = createHmac("sha256", webhookSecret).update(rawBody).digest("hex");
  return safeHexEqual(expected, signature);
}

/** Create a Razorpay order via the official REST API (requires live credentials). */
export async function createRazorpayOrder(params: { amountPaise: number; receipt: string; currency?: "INR" | "USD" | "GBP" | "EUR" }) {
  const keyId = process.env.RAZORPAY_KEY_ID;
  const keySecret = process.env.RAZORPAY_KEY_SECRET;
  if (!keyId || !keySecret) {
    throw new Error("Razorpay is not configured — set RAZORPAY_KEY_ID and RAZORPAY_KEY_SECRET.");
  }
  const auth = Buffer.from(`${keyId}:${keySecret}`).toString("base64");
  const res = await fetch("https://api.razorpay.com/v1/orders", {
    method: "POST",
    signal: AbortSignal.timeout(8_000),
    headers: { authorization: `Basic ${auth}`, "content-type": "application/json" },
    body: JSON.stringify({
      amount: params.amountPaise,
      currency: params.currency ?? "INR",
      receipt: params.receipt,
    }),
  });
  if (!res.ok) throw new Error(`Razorpay order creation failed (${res.status})`);
  return (await res.json()) as { id: string; amount: number; currency: string; status: string };
}

/**
 * Idempotently record and reconcile a verified Razorpay webhook event.
 * Returns `{ duplicate: true }` if this `eventId` was already processed.
 */
export async function processRazorpayWebhookEvent(
  db: DB,
  params: { eventId: string; eventType: string; payload: Record<string, unknown> },
): Promise<{ duplicate: boolean; updatedOrderNumber: string | null }> {
  return db.transaction(async (tx) => {
    const inserted = await tx
      .insert(webhookEvent)
      .values({
        provider: "razorpay",
        eventId: params.eventId,
        eventType: params.eventType,
        payload: params.payload,
      })
      .onConflictDoNothing()
      .returning({ id: webhookEvent.id });

    if (!inserted.length) {
      return { duplicate: true, updatedOrderNumber: null };
    }

    // Reconcile receipt (our HB-XXXXX order number) preferring server-set order.receipt
    const entity = (
      params.payload as {
        payload?: {
          payment?: { entity?: { notes?: { orderNumber?: string }; status?: string; amount?: number; currency?: string } };
          refund?: { entity?: { amount?: number; currency?: string } };
          order?: { entity?: { receipt?: string } };
        };
      }
    ).payload;
    const paymentEntity = entity?.payment?.entity;
    const refundEntity = entity?.refund?.entity;
    const receiptOrder = entity?.order?.entity?.receipt ?? null;
    const noteOrder = paymentEntity?.notes?.orderNumber ?? null;
    if (receiptOrder && noteOrder && receiptOrder !== noteOrder) {
      await tx.insert(auditLog).values({
        actorId: null,
        action: "payment.reconciliation_mismatch",
        entity: "order",
        entityId: receiptOrder,
        data: { reason: "receipt_note_mismatch", receiptOrder, noteOrder, eventId: params.eventId },
      });
      return { duplicate: false, updatedOrderNumber: null };
    }
    const orderNumber = receiptOrder ?? noteOrder ?? null;

    if (!orderNumber) return { duplicate: false, updatedOrderNumber: null };

    if (params.eventType === "payment.captured") {
      const capturedAmount = paymentEntity?.amount;
      const currency = paymentEntity?.currency ?? "INR";
      if (!Number.isInteger(capturedAmount) || currency !== "INR") {
        await tx.insert(auditLog).values({
          actorId: null,
          action: "payment.reconciliation_mismatch",
          entity: "order",
          entityId: orderNumber,
          data: { reason: "invalid_amount_or_currency", currency, eventId: params.eventId },
        });
        return { duplicate: false, updatedOrderNumber: null };
      }
      const [o] = await tx.select().from(order).where(eq(order.number, orderNumber)).limit(1).for("update");
      if (!o) return { duplicate: false, updatedOrderNumber: null };
      if (o.status === "cancelled" || o.status === "returned" || capturedAmount !== o.totalPaise) {
        await tx.insert(auditLog).values({
          actorId: null,
          action: "payment.reconciliation_warning",
          entity: "order",
          entityId: o.number,
          data: { status: o.status, expectedPaise: o.totalPaise, capturedAmount, eventId: params.eventId },
        });
        return { duplicate: false, updatedOrderNumber: null };
      }
      if (o.paymentStatus === "pending" || o.paymentStatus === "failed") {
        await tx.update(order).set({ paymentStatus: "paid", paymentMethod: "online" }).where(eq(order.id, o.id));
        return { duplicate: false, updatedOrderNumber: o.number };
      }
    } else if (params.eventType === "payment.failed") {
      const [o] = await tx.select().from(order).where(eq(order.number, orderNumber)).limit(1).for("update");
      if (o && o.paymentStatus === "pending") {
        await tx.update(order).set({ paymentStatus: "failed" }).where(eq(order.id, o.id));
        return { duplicate: false, updatedOrderNumber: o.number };
      }
    } else if (params.eventType === "refund.processed") {
      const refundedAmount = refundEntity?.amount;
      const currency = refundEntity?.currency ?? "INR";
      if (typeof refundedAmount !== "number" || !Number.isInteger(refundedAmount) || refundedAmount <= 0 || currency !== "INR") {
        await tx.insert(auditLog).values({
          actorId: null,
          action: "payment.reconciliation_mismatch",
          entity: "order",
          entityId: orderNumber,
          data: { reason: "invalid_refund_amount_or_currency", refundedAmount, currency, eventId: params.eventId },
        });
        return { duplicate: false, updatedOrderNumber: null };
      }
      const [o] = await tx.select().from(order).where(eq(order.number, orderNumber)).limit(1).for("update");
      if (o && o.paymentStatus === "paid") {
        if (refundedAmount < o.totalPaise) {
          await tx.insert(auditLog).values({
            actorId: null,
            action: "payment.partial_refund",
            entity: "order",
            entityId: o.number,
            data: { expectedPaise: o.totalPaise, refundedAmount, eventId: params.eventId },
          });
          return { duplicate: false, updatedOrderNumber: null };
        }
        if (refundedAmount > o.totalPaise) {
          await tx.insert(auditLog).values({
            actorId: null,
            action: "payment.reconciliation_warning",
            entity: "order",
            entityId: o.number,
            data: { reason: "over_refund", expectedPaise: o.totalPaise, refundedAmount, eventId: params.eventId },
          });
          return { duplicate: false, updatedOrderNumber: null };
        }
        await tx.update(order).set({ paymentStatus: "refunded" }).where(eq(order.id, o.id));
        return { duplicate: false, updatedOrderNumber: o.number };
      }
    }

    return { duplicate: false, updatedOrderNumber: null };
  });
}
