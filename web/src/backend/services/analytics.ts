import "server-only";
import { and, asc, count, eq, gte, inArray, isNull, lte, notInArray, sum } from "drizzle-orm";
import type { DB } from "@/database";
import { order, product, user } from "@/database/schema";
import { IN_PROGRESS } from "@/shared/orders";

/**
 * Business timezone reporting helpers (India Standard Time, UTC+05:30 — no DST).
 * Calendar day starts at 00:00:00 IST; calendar week starts on Monday 00:00 IST;
 * calendar month starts on the 1st of the month 00:00 IST.
 */
const IST_OFFSET_MS = 5.5 * 60 * 60 * 1000;

export function istPeriodStarts(now = new Date()) {
  const istMs = now.getTime() + IST_OFFSET_MS;
  const d = new Date(istMs);
  const y = d.getUTCFullYear();
  const m = d.getUTCMonth();
  const day = d.getUTCDate();
  const dow = d.getUTCDay(); // 0=Sun..6=Sat
  const daysSinceMonday = (dow + 6) % 7;

  const startOfDay = new Date(Date.UTC(y, m, day) - IST_OFFSET_MS);
  const startOfWeek = new Date(Date.UTC(y, m, day - daysSinceMonday) - IST_OFFSET_MS);
  const startOfMonth = new Date(Date.UTC(y, m, 1) - IST_OFFSET_MS);
  return { startOfDay, startOfWeek, startOfMonth };
}

export type RevenueBucket = {
  orders: number;
  /** Net revenue (excludes cancelled AND returned orders) in rupees */
  netRevenue: number;
  /** Gross revenue (excludes only cancelled orders) in rupees */
  grossRevenue: number;
  /** Value of returned orders in rupees */
  returnsValue: number;
  returnedOrders: number;
  /** Value of cancelled orders in rupees */
  cancelledValue: number;
  cancelledOrders: number;
};

async function bucketSince(db: DB, start: Date): Promise<RevenueBucket> {
  const rows = await db
    .select({
      status: order.status,
      n: count(),
      total: sum(order.totalPaise),
    })
    .from(order)
    .where(gte(order.createdAt, start))
    .groupBy(order.status);

  let orders = 0;
  let netPaise = 0;
  let grossPaise = 0;
  let returnsPaise = 0;
  let returnedOrders = 0;
  let cancelledPaise = 0;
  let cancelledOrders = 0;

  for (const r of rows) {
    const val = Number(r.total ?? 0);
    if (r.status === "cancelled") {
      cancelledOrders += r.n;
      cancelledPaise += val;
    } else if (r.status === "returned") {
      returnedOrders += r.n;
      returnsPaise += val;
      grossPaise += val;
    } else {
      orders += r.n;
      netPaise += val;
      grossPaise += val;
    }
  }

  return {
    orders,
    netRevenue: netPaise / 100,
    grossRevenue: grossPaise / 100,
    returnsValue: returnsPaise / 100,
    returnedOrders,
    cancelledValue: cancelledPaise / 100,
    cancelledOrders,
  };
}

export async function getAdminOverview(db: DB, now = new Date()) {
  const { startOfDay, startOfWeek, startOfMonth } = istPeriodStarts(now);
  const [today, week, month, waiting, low, customers] = await Promise.all([
    bucketSince(db, startOfDay),
    bucketSince(db, startOfWeek),
    bucketSince(db, startOfMonth),
    db.select({ status: order.status, n: count() }).from(order).where(inArray(order.status, IN_PROGRESS)).groupBy(order.status),
    db
      .select({ slug: product.slug, name: product.name, stock: product.stock })
      .from(product)
      .where(and(eq(product.active, true), isNull(product.deletedAt), lte(product.stock, 1)))
      .orderBy(asc(product.stock)),
    db.select({ n: count() }).from(user).where(eq(user.role, "customer")),
  ]);

  return {
    timezone: "Asia/Kolkata",
    today: { ...today, revenue: today.netRevenue },
    week: { ...week, revenue: week.netRevenue },
    month: { ...month, revenue: month.netRevenue },
    waiting: Object.fromEntries(waiting.map((w) => [w.status, w.n])),
    low,
    customers: customers[0]?.n ?? 0,
  };
}

/** Escape spreadsheet formula injection characters before quoting a CSV cell. */
export function csvCell(value: unknown): string {
  const raw = value == null ? "" : String(value);
  const safe = /^[=+\-@\t\r]/.test(raw) ? `'${raw}` : raw;
  return `"${safe.replace(/"/g, '""')}"`;
}

export const REVENUE_STATUS_FILTER = () => notInArray(order.status, ["cancelled", "returned"]);
