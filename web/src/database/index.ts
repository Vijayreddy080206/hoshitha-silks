import "server-only";
import { join } from "node:path";
import { mkdirSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { Pool } from "pg";
import { sql } from "drizzle-orm";
import { drizzle as drizzlePglite } from "drizzle-orm/pglite";
import { drizzle as drizzlePg } from "drizzle-orm/node-postgres";
import { migrate as migratePglite } from "drizzle-orm/pglite/migrator";
import { migrate as migratePg } from "drizzle-orm/node-postgres/migrator";
import type { PgDatabase, PgQueryResultHKT } from "drizzle-orm/pg-core";
import * as schema from "./schema";
import { seedCatalogue } from "./seed";

/**
 * One PostgreSQL database for the whole site.
 *
 *  - With DATABASE_URL set (Docker locally, or Neon / Supabase / RDS in production) it
 *    connects with a pooled client.
 *  - Without it, it runs PostgreSQL embedded in the site itself (PGlite) in web/.data/pglite.
 *
 * Production safety:
 *  - Set `SKIP_AUTO_MIGRATE=true` when running migrations as a separate deploy step
 *    (`npm --prefix web run db:migrate`).
 *  - When auto-migrating against Postgres, a PostgreSQL session advisory lock serializes
 *    concurrent cold starts so multiple instances never race on DDL migrations.
 *  - If startup fails, the pool is cleanly closed before retrying.
 */
export type DB = PgDatabase<PgQueryResultHKT, typeof schema>;

type Handle = { db: DB; ready: Promise<void>; kind: "postgres" | "embedded"; close?: () => Promise<void> };
const g = globalThis as unknown as { __hoshithaDb?: Handle };

/** Stable 64-bit advisory lock key for Hoshitha migrations. */
const MIGRATION_LOCK_ID = "7824610935241";

async function migrateWithLock(pool: Pool, migrationsFolder: string) {
  const client = await pool.connect();
  const db = drizzlePg(client, { schema });
  let unlocked = true;
  try {
    await db.execute(sql`SELECT pg_advisory_lock(${sql.raw(MIGRATION_LOCK_ID)})`);
    unlocked = false;
    try {
      await migratePg(db, { migrationsFolder });
      await seedCatalogue(db as unknown as DB);
    } finally {
      try {
        await db.execute(sql`SELECT pg_advisory_unlock(${sql.raw(MIGRATION_LOCK_ID)})`);
        unlocked = true;
      } catch {
        // Destroy the client on release so a held session lock cannot poison the pool.
      }
    }
  } finally {
    client.release(unlocked ? undefined : true);
  }
}

function open(): Handle {
  const migrationsFolder = join(process.cwd(), "src", "database", "migrations");
  const skipAutoMigrate = process.env.SKIP_AUTO_MIGRATE === "true";
  const url = process.env.DATABASE_URL;
  if (url) {
    const pool = new Pool({ connectionString: url, max: Number(process.env.DATABASE_POOL_MAX ?? 10) });
    const db = drizzlePg(pool, { schema });
    const ready = skipAutoMigrate
      ? Promise.resolve()
      : migrateWithLock(pool, migrationsFolder);
    return { db: db as unknown as DB, ready, kind: "postgres", close: () => pool.end() };
  }
  const dir = join(process.cwd(), ".data", "pglite");
  mkdirSync(dir, { recursive: true });
  const client = new PGlite(dir);
  const db = drizzlePglite(client, { schema });
  const ready = skipAutoMigrate
    ? Promise.resolve()
    : migratePglite(db, { migrationsFolder }).then(() => seedCatalogue(db as unknown as DB));
  return { db: db as unknown as DB, ready, kind: "embedded", close: () => client.close() };
}

function handle(): Handle {
  if (!g.__hoshithaDb) {
    const h = open();
    h.ready.catch((e) => {
      console.error("[db] could not start the database:", e);
      h.close?.().catch(() => {});
      if (g.__hoshithaDb === h) g.__hoshithaDb = undefined;
    });
    g.__hoshithaDb = h;
  }
  return g.__hoshithaDb;
}

/** The database, once it is migrated and seeded. Use this everywhere on the server. */
export async function getDb(): Promise<DB> {
  const h = handle();
  await h.ready;
  return h.db;
}

/** Lazy proxy for libraries requiring a DB reference at module load time (Better Auth). */
export const lazyDb = (): DB =>
  new Proxy({} as DB, {
    get(_t, prop) {
      const db = handle().db as unknown as Record<PropertyKey, unknown>;
      const v = db[prop];
      return typeof v === "function" ? (v as (...a: unknown[]) => unknown).bind(db) : v;
    },
    has: (_t, prop) => prop in (handle().db as object),
  });

export const dbReady = () => handle().ready;
export const dbKind = () => handle().kind;
export { schema };
