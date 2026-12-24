/**
 * Standalone database migration runner for production deployments:
 *   npm --prefix web run db:migrate
 *
 * Uses a PostgreSQL advisory lock so concurrent deploys never collide on DDL migrations.
 * Pair with `SKIP_AUTO_MIGRATE=true` on the web runtime process.
 */
import { join } from "node:path";
import { mkdirSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { Pool } from "pg";
import { sql } from "drizzle-orm";
import { drizzle as drizzlePg } from "drizzle-orm/node-postgres";
import { drizzle as drizzlePglite } from "drizzle-orm/pglite";
import { migrate as migratePg } from "drizzle-orm/node-postgres/migrator";
import { migrate as migratePglite } from "drizzle-orm/pglite/migrator";
import * as schema from "../src/database/schema";
import { seedCatalogue } from "../src/database/seed";
import type { DB } from "../src/database";

try {
  process.loadEnvFile(".env.local");
} catch {}

const migrationsFolder = join(process.cwd(), "src", "database", "migrations");
const MIGRATION_LOCK_ID = "7824610935241";

async function main() {
  const url = process.env.DATABASE_URL;
  if (url) {
    const pool = new Pool({ connectionString: url, max: 1 });
    const client = await pool.connect();
    const db = drizzlePg(client, { schema });
    try {
      await db.execute(sql`SELECT pg_advisory_lock(${sql.raw(MIGRATION_LOCK_ID)})`);
      try {
        await migratePg(db, { migrationsFolder });
        await seedCatalogue(db as unknown as DB);
      } finally {
        await db.execute(sql`SELECT pg_advisory_unlock(${sql.raw(MIGRATION_LOCK_ID)})`).catch(() => {});
      }
      console.log("[migrate] PostgreSQL migrations and catalogue seed complete.");
    } finally {
      client.release();
      await pool.end();
    }
    return;
  }

  const dir = join(process.cwd(), ".data", "pglite");
  mkdirSync(dir, { recursive: true });
  const client = new PGlite(dir);
  const db = drizzlePglite(client, { schema });
  try {
    await migratePglite(db, { migrationsFolder });
    await seedCatalogue(db as unknown as DB);
    console.log("[migrate] Embedded PGlite migrations and catalogue seed complete.");
  } finally {
    await client.close();
  }
}

main().catch((err) => {
  console.error("[migrate] failed:", err);
  process.exit(1);
});
