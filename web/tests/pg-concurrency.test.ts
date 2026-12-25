import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { Pool } from "pg";
import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { eq } from "drizzle-orm";
import * as schema from "@/database/schema";
import { seedCatalogue } from "@/database/seed";
import { UserError } from "@/backend/result";
import { placeOrder, setOrderStatus } from "@/backend/services/orders";
import { saveProduct } from "@/backend/services/products";
import { sendWaiting } from "@/backend/services/notifications";
import { allowDb } from "@/backend/rate-limit";
import type { DB } from "@/database";

/**
 * REAL multi-connection PostgreSQL 17 concurrency verification.
 * Runs against an isolated database via `TEST_PG_URL` (enabled in GitHub Actions CI).
 * Skipped automatically during local PGlite runs when `TEST_PG_URL` is unset.
 */
const PG_URL = process.env.TEST_PG_URL;
if (PG_URL && /prod|production/i.test(PG_URL)) {
  throw new Error("Refusing to run destructive PG concurrency tests against a URL that looks like production.");
}

function stats(durationsMs: number[]) {
  const sorted = [...durationsMs].sort((a, b) => a - b);
  const p = (q: number) => sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * q))] ?? 0;
  return {
    n: sorted.length,
    p50Ms: Number(p(0.5).toFixed(1)),
    p95Ms: Number(p(0.95).toFixed(1)),
    maxMs: Number((sorted[sorted.length - 1] ?? 0).toFixed(1)),
  };
}

describe.skipIf(!PG_URL)("real PostgreSQL 17 multi-connection concurrency", () => {
  let adminPool: Pool;
  let testPool: Pool;
  let db: DB;
  let closing = false;
  const dbName = `hb_conc_${Date.now()}_${crypto.randomUUID().slice(0, 6)}`;
  let seq = 0;

  async function makeCustomer() {
    seq++;
    const id = `pg-u-${Date.now()}-${seq}-${crypto.randomUUID().slice(0, 6)}`;
    const phone = `+9198${String(seq).padStart(8, "0")}`;
    await db.insert(schema.user).values({
      id,
      name: `PG Buyer ${seq}`,
      email: `${id}@example.com`,
      emailVerified: true,
      phoneNumber: phone,
      phoneNumberVerified: true,
    });
    const [addr] = await db
      .insert(schema.address)
      .values({
        userId: id,
        fullName: `PG Buyer ${seq}`,
        phone,
        line1: "1 Silk Street",
        city: "Chennai",
        state: "Tamil Nadu",
        pincode: "600004",
        isDefault: true,
      })
      .returning();
    return {
      buyer: { id, name: `PG Buyer ${seq}`, email: `${id}@example.com`, emailVerified: true, phone, phoneVerified: true },
      addressId: addr.id,
    };
  }

  beforeAll(async () => {
    adminPool = new Pool({ connectionString: PG_URL, max: 2 });
    adminPool.on("error", (err: Error) => {
      if (!closing || (err as { code?: string }).code !== "57P01") {
        console.error("[PG17] unexpected adminPool error:", err);
      }
    });
    await adminPool.query(`CREATE DATABASE "${dbName}"`);
    const u = new URL(PG_URL!);
    u.pathname = `/${dbName}`;
    // 25 independent connections so 20-way races truly execute in parallel inside PG 17
    testPool = new Pool({ connectionString: u.toString(), max: 25 });
    testPool.on("error", (err: Error) => {
      if (!closing || (err as { code?: string }).code !== "57P01") {
        console.error("[PG17] unexpected testPool error:", err);
      }
    });
    testPool.on("connect", (client) => {
      client.on("error", (err: Error) => {
        if (!closing || (err as { code?: string }).code !== "57P01") {
          console.error("[PG17] unexpected client error:", err);
        }
      });
    });
    db = drizzle(testPool, { schema }) as unknown as DB;
    await migrate(db as never, { migrationsFolder: "src/database/migrations" });
    await seedCatalogue(db);
  });

  afterAll(async () => {
    closing = true;
    await testPool?.end().catch(() => {});
    if (adminPool) {
      // Wait for closed pool backends to finish disconnecting before dropping the database
      // so PostgreSQL does not emit 57P01 on sockets that are still sending Terminate.
      for (let i = 0; i < 20; i++) {
        const { rows } = await adminPool
          .query(`SELECT count(*)::int AS n FROM pg_stat_activity WHERE datname = $1`, [dbName])
          .catch(() => ({ rows: [{ n: 0 }] }));
        if ((rows[0]?.n ?? 0) === 0) break;
        await new Promise((r) => setTimeout(r, 50));
      }
      await adminPool.query(`DROP DATABASE IF EXISTS "${dbName}"`).catch(async () => {
        await adminPool.query(`DROP DATABASE IF EXISTS "${dbName}" WITH (FORCE)`).catch(() => {});
      });
      await adminPool.end().catch(() => {});
    }
  });

  beforeEach(async () => {
    await testPool.query(
      `TRUNCATE TABLE order_message, order_event, order_item, "order", cart_item, wishlist_item, address, measurement, audit_log, rate_limit, webhook_event, coupon, session, account, verification, "user" RESTART IDENTITY CASCADE`,
    );
    await testPool.query(`DELETE FROM product WHERE added = true`);
    await seedCatalogue(db);
  });

  it("prevents overselling: 20 simultaneous buyers on 25-conn PG pool compete for 3 pieces", async () => {
    await db.update(schema.product).set({ stock: 3 }).where(eq(schema.product.slug, "rajmahal-emerald"));
    const buyers = await Promise.all(Array.from({ length: 20 }, () => makeCustomer()));
    const times: number[] = [];

    const results = await Promise.allSettled(
      buyers.map(async (b) => {
        const t0 = performance.now();
        try {
          return await placeOrder(db, b.buyer, {
            lines: [{ slug: "rajmahal-emerald", qty: 1, blouse: "with", giftWrap: false }],
            addressId: b.addressId,
            idempotencyKey: crypto.randomUUID(),
          });
        } finally {
          times.push(performance.now() - t0);
        }
      }),
    );

    const won = results.filter((r) => r.status === "fulfilled");
    const lost = results.filter((r) => r.status === "rejected");
    const [p] = await db.select({ stock: schema.product.stock }).from(schema.product).where(eq(schema.product.slug, "rajmahal-emerald"));
    const { rows } = await testPool.query(`SELECT count(*)::int AS n FROM "order"`);

    console.info("[PG17] 20-buyer race (pool=25, stock=3):", stats(times), { won: won.length, lost: lost.length });
    expect(won).toHaveLength(3);
    expect(lost).toHaveLength(17);
    expect(lost.every((r) => r.status === "rejected" && r.reason instanceof UserError)).toBe(true);
    expect(p.stock).toBe(0);
    expect(rows[0].n).toBe(3);
  });

  it("deduplicates 10 parallel requests sharing one idempotencyKey on real PG connections", async () => {
    await db.update(schema.product).set({ stock: 10 }).where(eq(schema.product.slug, "rajmahal-emerald"));
    const b = await makeCustomer();
    const idem = crypto.randomUUID();
    const payload = {
      lines: [{ slug: "rajmahal-emerald", qty: 1, blouse: "with", giftWrap: false }],
      addressId: b.addressId,
      idempotencyKey: idem,
    };

    const res = await Promise.all(Array.from({ length: 10 }, () => placeOrder(db, b.buyer, payload)));
    const numbers = new Set(res.map((r) => r.number));
    const freshCount = res.filter((r) => r.fresh).length;
    const [p] = await db.select({ stock: schema.product.stock }).from(schema.product).where(eq(schema.product.slug, "rajmahal-emerald"));

    console.info("[PG17] 10-way duplicate idempotency:", { uniqueOrders: numbers.size, freshCount, remainingStock: p.stock });
    expect(numbers.size).toBe(1);
    expect(freshCount).toBe(1);
    expect(p.stock).toBe(9);
  });

  it("executes 10 opposing multi-item orders ([A,B] vs [B,A]) in parallel with zero deadlocks", async () => {
    await db.update(schema.product).set({ stock: 20 }).where(eq(schema.product.slug, "rajmahal-emerald"));
    await db.update(schema.product).set({ stock: 20 }).where(eq(schema.product.slug, "durbar-ruby"));
    const buyers = await Promise.all(Array.from({ length: 10 }, () => makeCustomer()));

    const res = await Promise.all(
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
          idempotencyKey: crypto.randomUUID(),
        }),
      ),
    );
    const [p1] = await db.select({ stock: schema.product.stock }).from(schema.product).where(eq(schema.product.slug, "rajmahal-emerald"));
    const [p2] = await db.select({ stock: schema.product.stock }).from(schema.product).where(eq(schema.product.slug, "durbar-ruby"));

    console.info("[PG17] 10 opposing [A,B] vs [B,A] orders:", { ok: res.length, stockA: p1.stock, stockB: p2.stock });
    expect(res).toHaveLength(10);
    expect(p1.stock).toBe(10);
    expect(p2.stock).toBe(10);
  });

  it("prevents double-restock when 5 concurrent cancellations race on one order", async () => {
    await db.update(schema.product).set({ stock: 5 }).where(eq(schema.product.slug, "rajmahal-emerald"));
    const b = await makeCustomer();
    const o = await placeOrder(db, b.buyer, {
      lines: [{ slug: "rajmahal-emerald", qty: 2, blouse: "with", giftWrap: false }],
      addressId: b.addressId,
      idempotencyKey: crypto.randomUUID(),
    });
    const outcomes = await Promise.allSettled(
      Array.from({ length: 5 }, () => setOrderStatus(db, b.buyer.id, { number: o.number, status: "cancelled" })),
    );
    const [p] = await db.select({ stock: schema.product.stock }).from(schema.product).where(eq(schema.product.slug, "rajmahal-emerald"));
    console.info("[PG17] 5-way concurrent cancel:", { succeeded: outcomes.filter((x) => x.status === "fulfilled").length, finalStock: p.stock });
    const failed = outcomes.filter((x) => x.status === "rejected");
    expect(outcomes.filter((x) => x.status === "fulfilled")).toHaveLength(1);
    expect(failed).toHaveLength(4);
    expect(failed.every((r) => r.status === "rejected" && r.reason instanceof UserError)).toBe(true);
    expect(p.stock).toBe(5);
  });

  it("claims each outbox message once across 10 parallel PG workers", async () => {
    await db.update(schema.product).set({ stock: 20 }).where(eq(schema.product.slug, "rajmahal-emerald"));
    const buyers = await Promise.all(Array.from({ length: 5 }, () => makeCustomer()));
    for (const b of buyers) {
      await placeOrder(db, b.buyer, {
        lines: [{ slug: "rajmahal-emerald", qty: 1, blouse: "with", giftWrap: false }],
        addressId: b.addressId,
        idempotencyKey: crypto.randomUUID(),
      });
    }
    const smsSent: string[] = [];
    const emailSent: string[] = [];
    const sender = {
      sms: async (to: string) => void smsSent.push(to),
      email: async (to: string) => void emailSent.push(to),
    };
    await Promise.all(Array.from({ length: 10 }, () => sendWaiting(db, sender, 50)));
    const rows = await db.select().from(schema.orderMessage);
    console.info("[PG17] 10-way outbox claim:", { smsSent: smsSent.length, emailSent: emailSent.length });
    expect(rows.every((r) => r.state === "sent")).toBe(true);
    expect(smsSent).toHaveLength(5);
    expect(emailSent).toHaveLength(5);
  });

  it("enforces DB rate limit strictly across 15 parallel connections (max=3)", async () => {
    const allowed = await Promise.all(
      Array.from({ length: 15 }, () => allowDb(db, "pg-burst:+919876543210", 3, 60_000)),
    );
    console.info("[PG17] 15-way rate limit (max=3):", { allowed: allowed.filter(Boolean).length, denied: allowed.filter((x) => !x).length });
    expect(allowed.filter(Boolean)).toHaveLength(3);
    expect(allowed.filter((x) => !x)).toHaveLength(12);
  });

  it("generates 12 unique slugs across 12 parallel product inserts", async () => {
    const prev = process.env.SKIP_PHOTO_EXISTENCE_CHECK;
    process.env.SKIP_PHOTO_EXISTENCE_CHECK = "true";
    try {
      const b = await makeCustomer();
      const base = {
        name: "PG Kanchi",
        category: "silk",
        price: 25000,
        stock: 1,
        colourFamily: "gold",
        occasions: ["bridal"],
        blurb: "Handwoven golden Kanchipuram silk saree.",
        photos: [
          {
            src: "/uploads/11111111-1111-4111-8111-111111111111.webp",
            thumb: "/uploads/11111111-1111-4111-8111-111111111111-sm.webp",
            w: 800,
            h: 1000,
          },
        ],
      };
      const res = await Promise.all(Array.from({ length: 12 }, () => saveProduct(db, b.buyer.id, base)));
      const slugs = new Set(res.map((r) => r.slug));
      console.info("[PG17] 12-way slug race:", { uniqueSlugs: slugs.size });
      expect(slugs.size).toBe(12);
    } finally {
      if (prev === undefined) delete process.env.SKIP_PHOTO_EXISTENCE_CHECK;
      else process.env.SKIP_PHOTO_EXISTENCE_CHECK = prev;
    }
  });

  it("rolls back stock and order rows cleanly on transaction failure", async () => {
    await db.update(schema.product).set({ stock: 2 }).where(eq(schema.product.slug, "rajmahal-emerald"));
    const b = await makeCustomer();
    await expect(
      placeOrder(db, b.buyer, {
        lines: [{ slug: "rajmahal-emerald", qty: 5, blouse: "with", giftWrap: false }],
        addressId: b.addressId,
        idempotencyKey: crypto.randomUUID(),
      }),
    ).rejects.toThrow(/Only 2/);
    const [p] = await db.select({ stock: schema.product.stock }).from(schema.product).where(eq(schema.product.slug, "rajmahal-emerald"));
    const { rows } = await testPool.query(`SELECT count(*)::int AS n FROM "order"`);
    const msgs = await testPool.query(`SELECT count(*)::int AS n FROM order_message`);
    expect(p.stock).toBe(2);
    expect(rows[0].n).toBe(0);
    expect(msgs.rows[0].n).toBe(0);
  });
});
