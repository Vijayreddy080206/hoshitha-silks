import "server-only";
import { headers } from "next/headers";
import { sql } from "drizzle-orm";
import type { DB } from "@/database";
import { rateLimit } from "@/database/schema";
import { clientIpFromHeaders } from "@/backend/ip";

/**
 * Rate limiting for public forms and sensitive actions.
 *
 * - `allow()`: bounded in-memory sliding window (TTL-evicted, capped at MAX_BUCKETS) for
 *   lightweight public forms.
 * - `allowDb()`: PostgreSQL-backed fixed window stored in `rate_limit`, safe across
 *   multiple server instances and restarts (used for per-phone OTP cooldowns and order caps).
 */
const MAX_BUCKETS = 5_000;
const g = globalThis as unknown as { __hoshithaHits?: Map<string, number[]>; __hoshithaHitsLastSweep?: number };
const hits = (): Map<string, number[]> => (g.__hoshithaHits ??= new Map());

function sweep(map: Map<string, number[]>, now: number, windowMs: number) {
  if (now - (g.__hoshithaHitsLastSweep ?? 0) < 30_000 && map.size < MAX_BUCKETS) return;
  g.__hoshithaHitsLastSweep = now;
  for (const [k, times] of map) {
    const alive = times.filter((t) => now - t < windowMs);
    if (alive.length === 0) map.delete(k);
    else map.set(k, alive);
  }
  // hard cap to guarantee bounded memory even under distributed flooding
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
  sweep(map, now, windowMs);
  const recent = (map.get(key) ?? []).filter((t) => now - t < windowMs);
  if (recent.length >= max) return false;
  recent.push(now);
  map.set(key, recent);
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
