import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createHmac } from "node:crypto";
import { eq } from "drizzle-orm";
import { coupon, orderItem, product } from "@/database/schema";
import { placeOrder } from "@/backend/services/orders";
import { saveProduct } from "@/backend/services/products";
import { redeemCoupon, validateCoupon } from "@/backend/services/coupons";
import { buildGstInvoice } from "@/backend/services/invoice";
import {
  processRazorpayWebhookEvent,
  verifyRazorpayPaymentSignature,
  verifyRazorpayWebhookSignature,
} from "@/backend/services/payments";
import { sendSms } from "@/backend/messaging/messaging";
import { describePincodeServiceability } from "@/shared/india";
import { lineKey, optionsKey } from "@/shared/bag";
import { shippingForZone } from "@/shared/pricing";
import { customer, freshShop, key } from "./support/db";
import type { DB } from "@/database";

describe("cart variants, concurrency & edited launch pieces", () => {
  let db: DB;
  let close: () => Promise<void>;

  beforeEach(async () => {
    ({ db, close } = await freshShop());
  });
  afterEach(async () => {
    await close();
  });

  it("keeps distinct option variants of the same saree separate in placeOrder", async () => {
    const c = await customer(db, { measurements: true });
    await db.update(product).set({ stock: 5 }).where(eq(product.slug, "rajmahal-emerald"));
    const res = await placeOrder(db, c.buyer, {
      lines: [
        { slug: "rajmahal-emerald", qty: 1, blouse: "with", stitching: true, giftWrap: false },
        { slug: "rajmahal-emerald", qty: 1, blouse: "without", stitching: false, giftWrap: true },
      ],
      addressId: c.addressId,
      measurementId: c.measurementId,
      idempotencyKey: key(),
    });
    const items = await db.select().from(orderItem).innerJoin(product, eq(product.id, orderItem.productId));
    expect(items).toHaveLength(2);
    expect(res.total).toBe((38500 * 2 + 900 + 149) * 100);
    expect(lineKey({ slug: "rajmahal-emerald", blouse: "with", stitching: true, giftWrap: false })).not.toBe(
      lineKey({ slug: "rajmahal-emerald", blouse: "without", giftWrap: true }),
    );
    expect(optionsKey({ blouse: "with", stitching: true, giftWrap: false })).toBe("blouse=with|stitch=1");
  });

  it("rejects duplicate identical order lines exceeding MAX_LINE_QTY instead of silently capping", async () => {
    const c = await customer(db);
    await db.update(product).set({ stock: 20 }).where(eq(product.slug, "rajmahal-emerald"));
    await expect(
      placeOrder(db, c.buyer, {
        lines: [
          { slug: "rajmahal-emerald", qty: 6, blouse: "with", giftWrap: false },
          { slug: "rajmahal-emerald", qty: 6, blouse: "with", giftWrap: false },
        ],
        addressId: c.addressId,
        idempotencyKey: key(),
      }),
    ).rejects.toThrow(/up to 10/i);
  });

  it("handles concurrent double-tap with identical idempotencyKey safely", async () => {
    const c = await customer(db);
    await db.update(product).set({ stock: 5 }).where(eq(product.slug, "rajmahal-emerald"));
    const idem = key();
    const payload = {
      lines: [{ slug: "rajmahal-emerald", qty: 1, blouse: "with", giftWrap: false }],
      addressId: c.addressId,
      idempotencyKey: idem,
    };
    const [a, b] = await Promise.all([placeOrder(db, c.buyer, payload), placeOrder(db, c.buyer, payload)]);
    expect(a.number).toBe(b.number);
    expect([a.fresh, b.fresh].sort()).toEqual([false, true]);
  });

  it("handles concurrent slug creation with identical names safely", async () => {
    const prev = process.env.SKIP_PHOTO_EXISTENCE_CHECK;
    process.env.SKIP_PHOTO_EXISTENCE_CHECK = "true";
    try {
      const c = await customer(db);
      const photo = {
        src: "/uploads/11111111-1111-4111-8111-111111111111.webp",
        thumb: "/uploads/11111111-1111-4111-8111-111111111111-sm.webp",
        w: 800,
        h: 1000,
      };
      const base = {
        name: "Mayil Neelam",
        category: "silk",
        price: 18000,
        stock: 2,
        colourFamily: "blue",
        occasions: ["festive"],
        blurb: "Deep sapphire silk saree with peacock zari motifs.",
        photos: [photo],
      };
      const [a, b] = await Promise.all([saveProduct(db, c.buyer.id, base), saveProduct(db, c.buyer.id, base)]);
      expect([a.slug, b.slug].sort()).toEqual(["mayil-neelam", "mayil-neelam-2"]);
    } finally {
      process.env.SKIP_PHOTO_EXISTENCE_CHECK = prev;
    }
  });
});

describe("payments, webhooks, coupons, GST invoice & shipping", () => {
  let db: DB;
  let close: () => Promise<void>;

  beforeEach(async () => {
    ({ db, close } = await freshShop());
  });
  afterEach(async () => {
    vi.unstubAllGlobals();
    await close();
  });

  it("verifies Razorpay HMAC signatures and deduplicates webhook replays", async () => {
    const secret = "test_secret_1234567890";
    const paySig = createHmac("sha256", secret).update("order_1|pay_1").digest("hex");
    expect(verifyRazorpayPaymentSignature("order_1", "pay_1", paySig, secret)).toBe(true);
    expect(verifyRazorpayPaymentSignature("order_1", "pay_1", "deadbeef", secret)).toBe(false);

    const body = JSON.stringify({ event: "payment.captured", payload: { payment: { entity: { amount: 3850000, notes: { orderNumber: "HB-10001" } } } } });
    const whSig = createHmac("sha256", secret).update(body).digest("hex");
    expect(verifyRazorpayWebhookSignature(body, whSig, secret)).toBe(true);
    expect(verifyRazorpayWebhookSignature(body + " ", whSig, secret)).toBe(false);

    const c = await customer(db);
    const o = await placeOrder(db, c.buyer, {
      lines: [{ slug: "rajmahal-emerald", qty: 1, blouse: "with", giftWrap: false }],
      addressId: c.addressId,
      idempotencyKey: key(),
    });
    const payload = { event: "payment.captured", payload: { payment: { entity: { amount: o.total, currency: "INR", notes: { orderNumber: o.number } } }, order: { entity: { receipt: o.number } } } };
    const first = await processRazorpayWebhookEvent(db, { eventId: "evt_1", eventType: "payment.captured", payload });
    expect(first.duplicate).toBe(false);
    expect(first.updatedOrderNumber).toBe(o.number);
    const replay = await processRazorpayWebhookEvent(db, { eventId: "evt_1", eventType: "payment.captured", payload });
    expect(replay.duplicate).toBe(true);
    // Reject wrong currency or missing amount
    const badCurrency = await processRazorpayWebhookEvent(db, {
      eventId: "evt_bad_curr",
      eventType: "payment.captured",
      payload: { event: "payment.captured", payload: { payment: { entity: { amount: o.total, currency: "USD" } }, order: { entity: { receipt: o.number } } } },
    });
    expect(badCurrency.updatedOrderNumber).toBeNull();
  });

  it("validates percent/flat coupons and enforces usage caps atomically", async () => {
    const [row] = await db
      .insert(coupon)
      .values({ code: "ROYAL10", kind: "percent", value: 10, minOrderPaise: 500_000, maxDiscountPaise: 200_000, maxUses: 1 })
      .returning();
    const { discountPaise } = await validateCoupon(db, " royal10 ", 3_000_000);
    expect(discountPaise).toBe(200_000); // capped at ₹2,000
    await expect(validateCoupon(db, "ROYAL10", 100_000)).rejects.toThrow(/Add ₹/);

    await db.transaction(async (tx) => redeemCoupon(tx, row.id));
    await expect(validateCoupon(db, "ROYAL10", 3_000_000)).rejects.toThrow(/fully used/i);
  });

  it("builds GST-inclusive invoices for intra-state and inter-state orders", () => {
    const intra = buildGstInvoice({
      orderNumber: "HB-10001",
      sellerState: "Tamil Nadu",
      buyerState: "Tamil Nadu",
      issuedAt: new Date("2026-12-24T10:00:00Z"),
      items: [{ name: "Rajmahal Emerald", category: "silk", unitPricePaise: 105_000, extrasPaise: 0, qty: 1 }],
      shippingPaise: 0,
    });
    expect(intra.interState).toBe(false);
    expect(intra.totalTaxablePaise).toBe(100_000);
    expect(intra.totalCgstPaise + intra.totalSgstPaise).toBe(5_000);
    expect(intra.totalIgstPaise).toBe(0);

    const inter = buildGstInvoice({
      orderNumber: "HB-10002",
      sellerState: "Tamil Nadu",
      buyerState: "Maharashtra",
      issuedAt: new Date("2026-12-24T10:00:00Z"),
      items: [{ name: "Bridal Lehenga", category: "lehenga", unitPricePaise: 112_000, extrasPaise: 0, qty: 1 }],
      shippingPaise: 25_000,
    });
    expect(inter.interState).toBe(true);
    expect(inter.totalIgstPaise).toBe(inter.totalGrossPaise - inter.totalTaxablePaise);
    expect(inter.totalCgstPaise).toBe(0);
  });

  it("rejects HTTP 200 MSG91 error responses and validates PIN/shipping helpers honestly", async () => {
    process.env.SMS_PROVIDER = "msg91";
    process.env.MSG91_AUTH_KEY = "test_auth_key";
    process.env.MSG91_ORDER_TEMPLATE_ID = "tpl_123";
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ type: "error", message: "Invalid template" }), { status: 200 })));
    await expect(sendSms("+919876543210", "body", { number: "HB-1" })).rejects.toThrow(/MSG91 rejected/i);
    delete process.env.SMS_PROVIDER;
    delete process.env.MSG91_AUTH_KEY;
    delete process.env.MSG91_ORDER_TEMPLATE_ID;

    expect(describePincodeServiceability("000000").valid).toBe(false);
    expect(describePincodeServiceability("600004").valid).toBe(true);
    expect(describePincodeServiceability("900001").valid).toBe(false);
    expect(shippingForZone(5000, "IN")).toBe(0);
    expect(shippingForZone(5000, "INTL_ASIA")).toBe(1800);
    expect(shippingForZone(5000, "INTL_ROW")).toBe(3200);
  });
});
