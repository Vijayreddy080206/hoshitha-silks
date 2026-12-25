import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import sharp from "sharp";
import { auditLog, rateLimit } from "@/database/schema";
import { eq } from "drizzle-orm";
import { requestIdFrom, verifyCronAuth } from "@/backend/internal-auth";
import { pruneRateLimits } from "@/backend/rate-limit";
import { isSafeHttpsUrl, orderNumberInput } from "@/backend/validation";
import { deletePhoto, photoExists, savePhoto } from "@/backend/storage/photos";
import { processRazorpayWebhookEvent } from "@/backend/services/payments";
import { placeOrder, setOrderStatus } from "@/backend/services/orders";
import { customer, freshShop, key } from "./support/db";
import type { DB } from "@/database";

describe("final backend hardening tests", () => {
  let db: DB;
  let close: () => Promise<void>;
  const prevCron = process.env.CRON_SECRET;

  beforeEach(async () => {
    ({ db, close } = await freshShop());
  });
  afterEach(async () => {
    if (prevCron === undefined) delete process.env.CRON_SECRET;
    else process.env.CRON_SECRET = prevCron;
    await close();
  });

  it("fails closed on CRON_SECRET when unset/short and accepts exact Bearer match", () => {
    delete process.env.CRON_SECRET;
    expect(verifyCronAuth(new Request("http://localhost/api/internal/health"))).toBe(false);

    process.env.CRON_SECRET = "too-short";
    expect(verifyCronAuth(new Request("http://localhost/api/internal/health", { headers: { authorization: "Bearer too-short" } }))).toBe(false);

    process.env.CRON_SECRET = "super-strong-cron-secret-value-12345";
    expect(verifyCronAuth(new Request("http://localhost/api/internal/health", { headers: { authorization: "Bearer wrong-token" } }))).toBe(false);
    expect(verifyCronAuth(new Request("http://localhost/api/internal/health", { headers: { authorization: "Bearer super-strong-cron-secret-value-12345" } }))).toBe(true);

    expect(requestIdFrom(new Request("http://localhost", { headers: { "x-request-id": "req-abc-123456" } }))).toBe("req-abc-123456");
    expect(requestIdFrom(new Request("http://localhost", { headers: { "x-request-id": "bad id!@#" } }))).toMatch(/^[a-f0-9-]{36}$/);
  });

  it("prunes stale rate_limit rows while keeping active ones", async () => {
    const now = Date.now();
    await db.insert(rateLimit).values([
      { id: "r1", key: "old-key", count: 5, lastRequest: now - 48 * 60 * 60 * 1000 },
      { id: "r2", key: "fresh-key", count: 1, lastRequest: now - 1000 },
    ]);
    const removed = await pruneRateLimits(db);
    expect(removed).toBe(1);
    const left = await db.select().from(rateLimit);
    expect(left.map((r) => r.key)).toEqual(["fresh-key"]);
  });

  it("rejects embedded credentials in tracking URLs and validates order numbers", () => {
    expect(isSafeHttpsUrl("https://user:pass@track.example.com/123")).toBe(false);
    expect(isSafeHttpsUrl("https://track.example.com/123")).toBe(true);
    expect(orderNumberInput.safeParse("hb-10001").data).toBe("HB-10001");
    expect(orderNumberInput.safeParse("../../etc/passwd").success).toBe(false);
  });

  it("handles Razorpay cancelled late capture, mismatched amount, invalid currency, failed->captured retry, and partial refund", async () => {
    const c = await customer(db);
    const o = await placeOrder(db, c.buyer, {
      lines: [{ slug: "rajmahal-emerald", qty: 1, blouse: "with", giftWrap: false }],
      addressId: c.addressId,
      idempotencyKey: key(),
    });
    // Failed then captured retry should reconcile to paid
    const failedEv = await processRazorpayWebhookEvent(db, {
      eventId: "evt_fail_1",
      eventType: "payment.failed",
      payload: { event: "payment.failed", payload: { order: { entity: { receipt: o.number } } } },
    });
    expect(failedEv.updatedOrderNumber).toBe(o.number);

    const badAmount = await processRazorpayWebhookEvent(db, {
      eventId: "evt_bad_amt",
      eventType: "payment.captured",
      payload: { event: "payment.captured", payload: { payment: { entity: { amount: 100, currency: "INR" } }, order: { entity: { receipt: o.number } } } },
    });
    expect(badAmount.updatedOrderNumber).toBeNull();

    const capturedRetry = await processRazorpayWebhookEvent(db, {
      eventId: "evt_cap_retry",
      eventType: "payment.captured",
      payload: { event: "payment.captured", payload: { payment: { entity: { amount: o.total, currency: "INR" } }, order: { entity: { receipt: o.number } } } },
    });
    expect(capturedRetry.updatedOrderNumber).toBe(o.number);

    // Partial refund does NOT mark full order refunded
    const partial = await processRazorpayWebhookEvent(db, {
      eventId: "evt_partial_ref",
      eventType: "refund.processed",
      payload: { event: "refund.processed", payload: { refund: { entity: { amount: 1000, currency: "INR" } }, order: { entity: { receipt: o.number } } } },
    });
    expect(partial.updatedOrderNumber).toBeNull();

    // Missing amount, non-INR currency, and over-refund MUST fail closed (never mark refunded)
    const missingAmtRef = await processRazorpayWebhookEvent(db, {
      eventId: "evt_ref_missing_amt",
      eventType: "refund.processed",
      payload: { event: "refund.processed", payload: { refund: { entity: { currency: "INR" } }, order: { entity: { receipt: o.number } } } },
    });
    expect(missingAmtRef.updatedOrderNumber).toBeNull();

    const nonInrRef = await processRazorpayWebhookEvent(db, {
      eventId: "evt_ref_usd",
      eventType: "refund.processed",
      payload: { event: "refund.processed", payload: { refund: { entity: { amount: o.total, currency: "USD" } }, order: { entity: { receipt: o.number } } } },
    });
    expect(nonInrRef.updatedOrderNumber).toBeNull();

    const overRef = await processRazorpayWebhookEvent(db, {
      eventId: "evt_ref_over",
      eventType: "refund.processed",
      payload: { event: "refund.processed", payload: { refund: { entity: { amount: o.total + 100, currency: "INR" } }, order: { entity: { receipt: o.number } } } },
    });
    expect(overRef.updatedOrderNumber).toBeNull();

    // Exact full INR refund reconciles cleanly to refunded
    const fullRef = await processRazorpayWebhookEvent(db, {
      eventId: "evt_ref_full",
      eventType: "refund.processed",
      payload: { event: "refund.processed", payload: { refund: { entity: { amount: o.total, currency: "INR" } }, order: { entity: { receipt: o.number } } } },
    });
    expect(fullRef.updatedOrderNumber).toBe(o.number);

    // Cancelled order late capture emits reconciliation warning
    const o2 = await placeOrder(db, c.buyer, {
      lines: [{ slug: "durbar-ruby", qty: 1, blouse: "with", giftWrap: false }],
      addressId: c.addressId,
      idempotencyKey: key(),
    });
    await setOrderStatus(db, c.buyer.id, { number: o2.number, status: "cancelled" });
    const lateCancel = await processRazorpayWebhookEvent(db, {
      eventId: "evt_late_cancel",
      eventType: "payment.captured",
      payload: { event: "payment.captured", payload: { payment: { entity: { amount: o2.total, currency: "INR" } }, order: { entity: { receipt: o2.number } } } },
    });
    expect(lateCancel.updatedOrderNumber).toBeNull();
    const warnings = await db.select().from(auditLog).where(eq(auditLog.action, "payment.reconciliation_warning"));
    expect(warnings.length).toBeGreaterThanOrEqual(3);
    const mismatches = await db.select().from(auditLog).where(eq(auditLog.action, "payment.reconciliation_mismatch"));
    expect(mismatches).toHaveLength(2);
    const partials = await db.select().from(auditLog).where(eq(auditLog.action, "payment.partial_refund"));
    expect(partials).toHaveLength(1);
  });

  it("supports safe deletePhoto while refusing path traversal", async () => {
    const dir = mkdtempSync(join(tmpdir(), "hb-del-"));
    const prev = process.env.UPLOADS_DIR;
    process.env.UPLOADS_DIR = dir;
    try {
      const buf = await sharp({ create: { width: 200, height: 250, channels: 3, background: { r: 100, g: 20, b: 30 } } }).jpeg().toBuffer();
      const saved = await savePhoto(new Blob([new Uint8Array(buf)], { type: "image/jpeg" }));
      expect(await photoExists(saved.src)).toBe(true);
      expect(await deletePhoto("/uploads/../../etc/passwd")).toBe(false);
      expect(await deletePhoto(saved.src)).toBe(true);
      expect(await photoExists(saved.src)).toBe(false);
    } finally {
      if (prev === undefined) delete process.env.UPLOADS_DIR;
      else process.env.UPLOADS_DIR = prev;
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
