import "server-only";
import { headers } from "next/headers";
import { lt, sql } from "drizzle-orm";
import type { DB } from "@/database";
import { rateLimit } from "@/database/schema";
import { clientIpFromHeaders } from "@/backend/ip";

/**
 * Rate limiting for public forms and sensitive actions.
 *
 * - `allow()`: bounded in-memory sliding window per key with its own `windowMs`
 *   (so mixed-window callers never prematurely evict each other), TTL-swept and
 *   capped at MAX_BUCKETS.
 * - `allowDb()`: atomic PostgreSQL-backed fixed window stored in `rate_limit`, safe
 *   across multiple server instances and restarts.
 * - `pruneRateLimits()`: removes stale `rate_limit` rows (called from cron worker).
 */
const MAX_BUCKETS = 5_000;
type Bucket = { times: number[]; windowMs: number };
const g = globalThis as unknown as { __hoshithaHitsV2?: Map<string, Bucket>; __hoshithaHitsLastSweep?: number };
const hits = (): Map<string, Bucket> => (g.__hoshithaHitsV2 ??= new Map());

function sweep(map: Map<string, Bucket>, now: number) {
  if (now - (g.__hoshithaHitsLastSweep ?? 0) < 30_000 && map.size < MAX_BUCKETS) return;
  g.__hoshithaHitsLastSweep = now;
  for (const [k, b] of map) {
    const alive = b.times.filter((t) => now - t < b.windowMs);
    if (alive.length === 0) map.delete(k);
    else map.set(k, { times: alive, windowMs: b.windowMs });
  }
  if (map.size >= MAX_BUCKETS) {
    const drop = Math.floor(MAX_BUCKETS / 4);
    let i = 0;
    for (const k of map.keys()) {
      if (i++ >= drop) break;
      map.delete(k);
    }
  }
}

export async function allow(bucket: string, max: number, windowMs: number) {
  const h = await headers();
  const ip = clientIpFromHeaders(h);
  const key = `${bucket}:${ip}`;
  const now = Date.now();
  const map = hits();
  sweep(map, now);
  const existing = map.get(key);
  const recent = (existing?.times ?? []).filter((t) => now - t < windowMs);
  if (recent.length >= max) return false;
  recent.push(now);
  map.set(key, { times: recent, windowMs });
  return true;
}

/**
 * Atomic PostgreSQL-backed rate limiter reusing the `rate_limit` table.
 * Returns `true` if allowed, `false` if the limit for this window is exceeded.
 */
export async function allowDb(db: DB, key: string, max: number, windowMs: number): Promise<boolean> {
  const now = Date.now();
  const cutoff = now - windowMs;
  const rows = (await db.execute(sql`
    INSERT INTO ${rateLimit} (id, key, count, last_request)
    VALUES (${crypto.randomUUID()}, ${key}, 1, ${now})
    ON CONFLICT (key) DO UPDATE SET
      count = CASE WHEN ${rateLimit.lastRequest} < ${cutoff} THEN 1 ELSE ${rateLimit.count} + 1 END,
      last_request = CASE WHEN ${rateLimit.lastRequest} < ${cutoff} THEN ${now} ELSE ${rateLimit.lastRequest} END
    RETURNING count
  `)) as unknown as { rows: { count: number }[] };
  return (rows.rows[0]?.count ?? max + 1) <= max;
}

/** Delete expired rate_limit rows older than `maxAgeMs` (default 24h). */
export async function pruneRateLimits(db: DB, maxAgeMs = 24 * 60 * 60 * 1000): Promise<number> {
  const cutoff = Date.now() - maxAgeMs;
  const deleted = await db
    .delete(rateLimit)
    .where(lt(rateLimit.lastRequest, cutoff))
    .returning({ id: rateLimit.id });
  return deleted.length;
}
