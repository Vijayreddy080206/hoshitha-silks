/**
 * Real PostgreSQL 17 migration, constraint, idempotency & advisory-lock verifier.
 * Runs in CI against a fresh `postgres:17-alpine` service container:
 *   DATABASE_URL="postgres://..." npx tsx scripts/verify-postgres.ts
 *
 * Requires an isolated test database URL (refuses to run against URLs containing "prod").
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { Pool } from "pg";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { PRODUCTS } from "../src/shared/catalog";
import * as schema from "../src/database/schema";
import { seedCatalogue } from "../src/database/seed";
import type { DB } from "../src/database";

const url = process.env.DATABASE_URL;
if (!url) {
  console.error("[verify-postgres] DATABASE_URL is required.");
  process.exit(1);
}
if (/prod|production/i.test(url)) {
  console.error("[verify-postgres] Refusing to run against a URL that looks like production.");
  process.exit(1);
}

const migrationsDir = join(process.cwd(), "src", "database", "migrations");
const LOCK_ID = "7824610935241";

async function runSqlFile(pool: Pool, file: string) {
  const text = readFileSync(join(migrationsDir, file), "utf8");
  for (const stmt of text.split("--> statement-breakpoint")) {
    const trimmed = stmt.trim();
    if (trimmed) await pool.query(trimmed);
  }
}

function assert(cond: unknown, msg: string) {
  if (!cond) throw new Error(`Assertion failed: ${msg}`);
}

async function main() {
  const baseUrl = new URL(url!);
  const adminPool = new Pool({ connectionString: url, max: 4 });
  const cleanDbName = `hb_verify_clean_${Date.now()}`;
  const upgradeDbName = `hb_verify_upgrade_${Date.now()}`;

  try {
    await adminPool.query(`CREATE DATABASE "${cleanDbName}"`);
    await adminPool.query(`CREATE DATABASE "${upgradeDbName}"`);

    const cleanUrl = new URL(baseUrl.toString());
    cleanUrl.pathname = `/${cleanDbName}`;
    const upgradeUrl = new URL(baseUrl.toString());
    upgradeUrl.pathname = `/${upgradeDbName}`;

    // 1. Clean database: apply all migrations, seed twice, test concurrent advisory locks
    const cleanPool = new Pool({ connectionString: cleanUrl.toString(), max: 4 });
    try {
      const migrateOnce = async () => {
        const c = await cleanPool.connect();
        try {
          const d = drizzle(c, { schema });
          await d.execute(sql`SELECT pg_advisory_lock(${sql.raw(LOCK_ID)})`);
          try {
            await migrate(d, { migrationsFolder: migrationsDir });
            await seedCatalogue(d as unknown as DB);
          } finally {
            await d.execute(sql`SELECT pg_advisory_unlock(${sql.raw(LOCK_ID)})`).catch(() => {});
          }
        } finally {
          c.release();
        }
      };

      // Concurrent cold-start simulation
      await Promise.all([migrateOnce(), migrateOnce()]);
      // Re-run idempotency
      await migrateOnce();

      const { rows: prodCount } = await cleanPool.query(`SELECT count(*)::int AS n FROM product`);
      assert(prodCount[0].n === PRODUCTS.length, `Expected ${PRODUCTS.length} seeded products, got ${prodCount[0].n}`);

      const { rows: indexes } = await cleanPool.query(
        `SELECT indexname FROM pg_indexes WHERE schemaname = 'public' AND indexname IN ('order_created_idx', 'order_item_product_idx', 'order_message_retry_idx', 'webhook_provider_event_idx')`,
      );
      assert(indexes.length === 4, `Expected 4 new hardening indexes, got ${indexes.length}`);

      const { rows: checks } = await cleanPool.query(
        `SELECT conname FROM pg_constraint WHERE contype = 'c' AND conname IN ('order_subtotal_chk','order_extras_chk','order_shipping_chk','order_total_nonneg_chk','order_item_unit_price_chk','order_item_extras_chk')`,
      );
      assert(checks.length === 6, `Expected 6 monetary CHECK constraints, got ${checks.length}`);

      console.log("[verify-postgres] Clean DB + concurrent advisory lock + indexes + checks: PASS");
    } finally {
      await cleanPool.end();
    }

    // 2. Populated database upgrade: load 0000_init, insert data, apply 0001..0005, verify integrity
    const upPool = new Pool({ connectionString: upgradeUrl.toString(), max: 2 });
    try {
      await runSqlFile(upPool, "0000_init.sql");
      await upPool.query(`INSERT INTO "user" (id, name, email) VALUES ('u_legacy', 'Legacy Buyer', 'legacy@example.com')`);
      await upPool.query(`INSERT INTO "product" (slug, name, category, price_paise, stock) VALUES ('legacy-silk', 'Legacy Silk', 'silk', 3850000, 3)`);
      await upPool.query(`INSERT INTO "order" (number, user_id, subtotal_paise, extras_paise, shipping_paise, total_paise, contact_phone, ship_to, idempotency_key)
        VALUES ('HB-90001', 'u_legacy', 3850000, 0, 0, 3850000, '+919876543210', '{"fullName":"Legacy Buyer","city":"Chennai","state":"Tamil Nadu","pincode":"600004"}'::jsonb, 'idem-legacy-1')`);

      for (const f of ["0001_newsletter.sql", "0002_order_messages.sql", "0003_added_products.sql", "0004_product_delete.sql", "0005_engineering_hardening.sql"]) {
        await runSqlFile(upPool, f);
      }

      // Verify existing data intact & bigint supports > int4 max
      const { rows: oRows } = await upPool.query(`SELECT total_paise::text AS total FROM "order" WHERE number = 'HB-90001'`);
      assert(oRows[0]?.total === "3850000", `Expected preserved total_paise 3850000, got ${oRows[0]?.total}`);

      await upPool.query(`UPDATE "product" SET price_paise = 5000000000 WHERE slug = 'legacy-silk'`);
      const { rows: pRows } = await upPool.query(`SELECT price_paise::text AS price FROM product WHERE slug = 'legacy-silk'`);
      assert(pRows[0]?.price === "5000000000", `Expected bigint value 5000000000, got ${pRows[0]?.price}`);

      // Verify negative price constraint rejected with SQLSTATE 23514 (check_violation)
      let rejected = false;
      try {
        await upPool.query(`UPDATE "product" SET price_paise = -1 WHERE slug = 'legacy-silk'`);
      } catch (err) {
        const pgErr = err as { code?: string };
        assert(pgErr.code === "23514", `Expected SQLSTATE 23514 for negative price_paise, got ${pgErr.code}`);
        rejected = true;
      }
      assert(rejected, "Negative price_paise must be rejected by CHECK constraint");

      // Verify new 0005 negative CHECK constraint on order table (SQLSTATE 23514)
      let negOrderRejected = false;
      try {
        await upPool.query(`UPDATE "order" SET subtotal_paise = -1 WHERE number = 'HB-90001'`);
      } catch (err) {
        const pgErr = err as { code?: string; constraint?: string };
        assert(pgErr.code === "23514", `Expected SQLSTATE 23514 for negative order subtotal_paise, got ${pgErr.code}`);
        assert(pgErr.constraint === "order_subtotal_chk", `Expected constraint order_subtotal_chk, got ${pgErr.constraint}`);
        negOrderRejected = true;
      }
      assert(negOrderRejected, "Negative order subtotal_paise must be rejected by 0005 CHECK constraint");

      // Verify bigint on order.total_paise (> int4 max)
      await upPool.query(`UPDATE "order" SET subtotal_paise = 5000000000, total_paise = 5000000000 WHERE number = 'HB-90001'`);
      const { rows: oBig } = await upPool.query(`SELECT total_paise::text AS total FROM "order" WHERE number = 'HB-90001'`);
      assert(oBig[0]?.total === "5000000000", `Expected order bigint 5000000000, got ${oBig[0]?.total}`);

      // Verify webhook_event uniqueness constraint (SQLSTATE 23505 unique_violation)
      await upPool.query(`INSERT INTO webhook_event (provider, event_id, event_type, payload) VALUES ('razorpay','evt_pg_1','payment.captured','{}'::jsonb)`);
      let dupWebhookRejected = false;
      try {
        await upPool.query(`INSERT INTO webhook_event (provider, event_id, event_type, payload) VALUES ('razorpay','evt_pg_1','payment.captured','{}'::jsonb)`);
      } catch (err) {
        const pgErr = err as { code?: string; constraint?: string };
        assert(pgErr.code === "23505", `Expected SQLSTATE 23505 for duplicate webhook_event, got ${pgErr.code}`);
        assert(pgErr.constraint === "webhook_provider_event_idx", `Expected constraint webhook_provider_event_idx, got ${pgErr.constraint}`);
        dupWebhookRejected = true;
      }
      assert(dupWebhookRejected, "Duplicate webhook_event (provider, event_id) must be rejected");

      console.log("[verify-postgres] Populated upgrade (0000 -> 0005) + bigint + CHECK + webhook unique: PASS");
    } finally {
      await upPool.end();
    }
  } finally {
    await adminPool.query(`DROP DATABASE IF EXISTS "${cleanDbName}" WITH (FORCE)`).catch(() => {});
    await adminPool.query(`DROP DATABASE IF EXISTS "${upgradeDbName}" WITH (FORCE)`).catch(() => {});
    await adminPool.end();
  }
}

main().catch((err) => {
  console.error("[verify-postgres] FAILED:", err);
  process.exit(1);
});
