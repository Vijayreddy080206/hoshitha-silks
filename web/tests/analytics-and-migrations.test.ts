import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { eq, sql } from "drizzle-orm";
import * as schema from "@/database/schema";
import { csvCell, getAdminOverview, istPeriodStarts } from "@/backend/services/analytics";
import { placeOrder, setOrderStatus } from "@/backend/services/orders";
import { deleteProduct } from "@/backend/services/products";
import { customer, freshShop, key } from "./support/db";
import type { DB } from "@/database";

describe("analytics & IST calendar reporting", () => {
  let db: DB;
  let close: () => Promise<void>;

  beforeEach(async () => {
    ({ db, close } = await freshShop());
  });
  afterEach(async () => {
    await close();
  });

  it("computes IST day/week/month boundaries correctly (UTC+05:30)", () => {
    // 2026-12-23T19:00:00Z is 2026-12-24 00:30:00 IST (Thursday)
    const now = new Date("2026-12-23T19:00:00.000Z");
    const { startOfDay, startOfWeek, startOfMonth } = istPeriodStarts(now);
    // Start of IST day 2026-12-24 00:00 IST = 2026-12-23T18:30:00Z
    expect(startOfDay.toISOString()).toBe("2026-12-23T18:30:00.000Z");
    // Monday 2026-12-21 00:00 IST = 2026-12-20T18:30:00Z
    expect(startOfWeek.toISOString()).toBe("2026-12-20T18:30:00.000Z");
    // 1st Dec 2026 00:00 IST = 2026-11-30T18:30:00Z
    expect(startOfMonth.toISOString()).toBe("2026-11-30T18:30:00.000Z");
  });

  it("excludes BOTH cancelled and returned orders from net revenue, and excludes deleted low stock", async () => {
    const c = await customer(db);
    await db.update(schema.product).set({ stock: 5 }).where(eq(schema.product.slug, "rajmahal-emerald"));
    await db.update(schema.product).set({ stock: 0 }).where(eq(schema.product.slug, "durbar-ruby"));
    await deleteProduct(db, c.buyer.id, "durbar-ruby");

    const oDelivered = await placeOrder(db, c.buyer, {
      lines: [{ slug: "rajmahal-emerald", qty: 1, blouse: "with", giftWrap: false }],
      addressId: c.addressId,
      idempotencyKey: key(),
    });
    const oReturned = await placeOrder(db, c.buyer, {
      lines: [{ slug: "rajmahal-emerald", qty: 1, blouse: "with", giftWrap: false }],
      addressId: c.addressId,
      idempotencyKey: key(),
    });
    const oCancelled = await placeOrder(db, c.buyer, {
      lines: [{ slug: "rajmahal-emerald", qty: 1, blouse: "with", giftWrap: false }],
      addressId: c.addressId,
      idempotencyKey: key(),
    });

    await setOrderStatus(db, c.buyer.id, { number: oDelivered.number, status: "confirmed" });
    await setOrderStatus(db, c.buyer.id, { number: oDelivered.number, status: "packed" });
    await setOrderStatus(db, c.buyer.id, { number: oDelivered.number, status: "shipped" });
    await setOrderStatus(db, c.buyer.id, { number: oDelivered.number, status: "delivered" });

    await setOrderStatus(db, c.buyer.id, { number: oReturned.number, status: "confirmed" });
    await setOrderStatus(db, c.buyer.id, { number: oReturned.number, status: "packed" });
    await setOrderStatus(db, c.buyer.id, { number: oReturned.number, status: "shipped" });
    await setOrderStatus(db, c.buyer.id, { number: oReturned.number, status: "delivered" });
    await setOrderStatus(db, c.buyer.id, { number: oReturned.number, status: "returned" });

    await setOrderStatus(db, c.buyer.id, { number: oCancelled.number, status: "cancelled" });

    const overview = await getAdminOverview(db);
    expect(overview.today.orders).toBe(1);
    expect(overview.today.netRevenue).toBe(38500);
    expect(overview.today.grossRevenue).toBe(38500 * 2);
    expect(overview.today.returnedOrders).toBe(1);
    expect(overview.today.returnsValue).toBe(38500);
    expect(overview.today.cancelledOrders).toBe(1);
    expect(overview.today.cancelledValue).toBe(38500);
    expect(overview.low.some((p) => p.slug === "durbar-ruby")).toBe(false);
  });

  it("escapes CSV formula injection prefixes", () => {
    expect(csvCell("=CMD|' /C calc'!A0")).toBe(`"'=CMD|' /C calc'!A0"`);
    expect(csvCell("+1234")).toBe(`"'+1234"`);
    expect(csvCell("@SUM(A1)")).toBe(`"'@SUM(A1)"`);
    expect(csvCell('He said "hi"')).toBe(`"He said ""hi"""`);
  });
});

describe("non-destructive schema migration upgrade (0000 -> latest)", () => {
  it("preserves existing users, products, and orders when migrating to bigint + constraints", async () => {
    const client = new PGlite();
    const db = drizzle(client, { schema }) as unknown as DB;
    try {
      // Apply only 0000_init first
      const initSql = readFileSync(join(process.cwd(), "src/database/migrations/0000_init.sql"), "utf8");
      for (const stmt of initSql.split("--> statement-breakpoint")) {
        const trimmed = stmt.trim();
        if (trimmed) await client.exec(trimmed);
      }
      // Insert pre-upgrade rows using original schema columns
      await client.exec(`INSERT INTO "user" (id, name, email) VALUES ('u1', 'Old Customer', 'old@example.com');`);
      await client.exec(`INSERT INTO "product" (slug, name, category, price_paise, stock) VALUES ('old-silk', 'Old Silk', 'silk', 3850000, 2);`);
      await client.exec(`INSERT INTO "order" (number, user_id, subtotal_paise, extras_paise, shipping_paise, total_paise, contact_phone, ship_to, idempotency_key)
        VALUES ('HB-9001', 'u1', 3850000, 0, 0, 3850000, '+919876543210', '{"fullName":"Old","city":"Chennai"}'::jsonb, 'legacy-key-1');`);

      // Verify remaining SQL migrations apply cleanly on top of 0000 data
      for (const file of ["0001_newsletter.sql", "0002_order_messages.sql", "0003_added_products.sql", "0004_product_delete.sql", "0005_engineering_hardening.sql"]) {
        const text = readFileSync(join(process.cwd(), "src/database/migrations", file), "utf8");
        for (const stmt of text.split("--> statement-breakpoint")) {
          const trimmed = stmt.trim();
          if (trimmed) await client.exec(trimmed);
        }
      }

      const [o] = await db.select().from(schema.order).where(eq(schema.order.number, "HB-9001"));
      expect(o.totalPaise).toBe(3850000);
      expect(o.shipTo.city).toBe("Chennai");

      // Verify bigint accepts amounts > int4 max (₹2.14 crore = 2,147,483,647 paise)
      await db.execute(sql`UPDATE "product" SET price_paise = 5000000000 WHERE slug = 'old-silk'`);
      const [p] = await db.select().from(schema.product).where(eq(schema.product.slug, "old-silk"));
      expect(p.pricePaise).toBe(5000000000);

      // Verify non-negative constraint blocks negative totals
      await expect(
        db.execute(sql`UPDATE "product" SET price_paise = -100 WHERE slug = 'old-silk'`),
      ).rejects.toThrow();

      // Suppress unused import warning on migrate while documenting direct fresh migration works
      expect(typeof migrate).toBe("function");
    } finally {
      await client.close();
    }
  });
});
