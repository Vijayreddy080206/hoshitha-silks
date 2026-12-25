import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { eq, sql } from "drizzle-orm";
import { orderMessage, product } from "@/database/schema";
import { placeOrder } from "@/backend/services/orders";
import { saveProduct } from "@/backend/services/products";
import { sendWaiting } from "@/backend/services/notifications";
import { allowDb } from "@/backend/rate-limit";
import { customer, freshShop, key } from "./support/db";
import type { DB } from "@/database";

function stats(durationsMs: number[]) {
  const sorted = [...durationsMs].sort((a, b) => a - b);
  const p = (q: number) => sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * q))] ?? 0;
  return { n: sorted.length, p50Ms: Number(p(0.5).toFixed(1)), p95Ms: Number(p(0.95).toFixed(1)), maxMs: Number((sorted[sorted.length - 1] ?? 0).toFixed(1)) };
}

describe("multi-user concurrency & load checks", () => {
  let db: DB;
  let close: () => Promise<void>;

  beforeEach(async () => {
    ({ db, close } = await freshShop());
  });
  afterEach(async () => {
    await close();
  });

  it("prevents overselling when 20 buyers race concurrently for 3 pieces", async () => {
    await db.update(product).set({ stock: 3 }).where(eq(product.slug, "rajmahal-emerald"));
    const buyers = await Promise.all(Array.from({ length: 20 }, () => customer(db)));
    const times: number[] = [];

    const results = await Promise.allSettled(
      buyers.map(async (b) => {
        const t0 = performance.now();
        try {
          return await placeOrder(db, b.buyer, {
            lines: [{ slug: "rajmahal-emerald", qty: 1, blouse: "with", giftWrap: false }],
            addressId: b.addressId,
            idempotencyKey: key(),
          });
        } finally {
          times.push(performance.now() - t0);
        }
      }),
    );

    const won = results.filter((r) => r.status === "fulfilled");
    const lost = results.filter((r) => r.status === "rejected");
    const [p] = await db.select({ stock: product.stock }).from(product).where(eq(product.slug, "rajmahal-emerald"));
    const rows = ((await db.execute(sql`SELECT count(*)::int AS n FROM "order"`)) as unknown as { rows: { n: number }[] }).rows;
    const n = rows[0]?.n ?? 0;

    console.info("[load] 20-buyer race for 3 pieces:", stats(times), { won: won.length, lost: lost.length });
    expect(won).toHaveLength(3);
    expect(lost).toHaveLength(17);
    expect(p.stock).toBe(0);
    expect(n).toBe(3);
  });

  it("deduplicates 10 concurrent requests sharing one idempotencyKey", async () => {
    await db.update(product).set({ stock: 10 }).where(eq(product.slug, "rajmahal-emerald"));
    const b = await customer(db);
    const idem = key();
    const payload = {
      lines: [{ slug: "rajmahal-emerald", qty: 1, blouse: "with", giftWrap: false }],
      addressId: b.addressId,
      idempotencyKey: idem,
    };

    const res = await Promise.all(Array.from({ length: 10 }, () => placeOrder(db, b.buyer, payload)));
    const numbers = new Set(res.map((r) => r.number));
    const freshCount = res.filter((r) => r.fresh).length;
    const [p] = await db.select({ stock: product.stock }).from(product).where(eq(product.slug, "rajmahal-emerald"));

    expect(numbers.size).toBe(1);
    expect(freshCount).toBe(1);
    expect(p.stock).toBe(9);
  });

  it("handles 10 concurrent opposing multi-item orders ([A,B] vs [B,A]) with zero deadlocks", async () => {
    await db.update(product).set({ stock: 20 }).where(eq(product.slug, "rajmahal-emerald"));
    await db.update(product).set({ stock: 20 }).where(eq(product.slug, "durbar-ruby"));
    const buyers = await Promise.all(Array.from({ length: 10 }, () => customer(db)));

    const results = await Promise.all(
      buyers.map((b, i) =>
        placeOrder(db, b.buyer, {
          lines:
            i % 2 === 0
              ? [
                  { slug: "rajmahal-emerald", qty: 1, blouse: "with", giftWrap: false },
                  { slug: "durbar-ruby", qty: 1, blouse: "with", giftWrap: false },
                ]
              : [
                  { slug: "durbar-ruby", qty: 1, blouse: "with", giftWrap: false },
                  { slug: "rajmahal-emerald", qty: 1, blouse: "with", giftWrap: false },
                ],
          addressId: b.addressId,
          idempotencyKey: key(),
        }),
      ),
    );
    expect(results).toHaveLength(10);
    const [p1] = await db.select({ stock: product.stock }).from(product).where(eq(product.slug, "rajmahal-emerald"));
    const [p2] = await db.select({ stock: product.stock }).from(product).where(eq(product.slug, "durbar-ruby"));
    expect(p1.stock).toBe(10);
    expect(p2.stock).toBe(10);
  });

  it("dispatches each outbox notification exactly once under 10 concurrent workers", async () => {
    const buyers = await Promise.all(Array.from({ length: 5 }, () => customer(db)));
    await db.update(product).set({ stock: 20 }).where(eq(product.slug, "rajmahal-emerald"));
    for (const b of buyers) {
      await placeOrder(db, b.buyer, {
        lines: [{ slug: "rajmahal-emerald", qty: 1, blouse: "with", giftWrap: false }],
        addressId: b.addressId,
        idempotencyKey: key(),
      });
    }
    const smsSent: string[] = [];
    const emailSent: string[] = [];
    const fakeSender = {
      sms: async (to: string) => void smsSent.push(to),
      email: async (to: string) => void emailSent.push(to),
    };
    await Promise.all(Array.from({ length: 10 }, () => sendWaiting(db, fakeSender, 50)));
    const rows = await db.select().from(orderMessage);
    expect(rows.every((r) => r.state === "sent")).toBe(true);
    expect(smsSent).toHaveLength(5);
    expect(emailSent).toHaveLength(5);
  });

  it("enforces DB rate-limit strictly under 10 concurrent bursts (max=3)", async () => {
    const allowed = await Promise.all(Array.from({ length: 10 }, () => allowDb(db, "burst:otp:+919876543210", 3, 60_000)));
    expect(allowed.filter(Boolean)).toHaveLength(3);
    expect(allowed.filter((x) => !x)).toHaveLength(7);
  });

  it("generates 12 unique slugs under concurrent product adds with identical name", async () => {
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
        name: "Swarna Kanchi",
        category: "silk",
        price: 25000,
        stock: 1,
        colourFamily: "gold",
        occasions: ["bridal"],
        blurb: "Handwoven golden Kanchipuram silk saree.",
        photos: [photo],
      };
      const res = await Promise.all(Array.from({ length: 12 }, () => saveProduct(db, c.buyer.id, base)));
      const slugs = new Set(res.map((r) => r.slug));
      expect(slugs.size).toBe(12);
    } finally {
      if (prev === undefined) delete process.env.SKIP_PHOTO_EXISTENCE_CHECK;
      else process.env.SKIP_PHOTO_EXISTENCE_CHECK = prev;
    }
  });
});
