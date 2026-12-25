import "server-only";
import { and, eq, gt, isNull, lt, or, sql } from "drizzle-orm";
import type { DB } from "@/database";
import { coupon } from "@/database/schema";
import { UserError } from "@/backend/result";

/**
 * Coupon validation and atomic redemption rules.
 * All money values are integer paise.
 */
export function normalizeCouponCode(raw: string): string {
  return raw.trim().toUpperCase().replace(/\s+/g, "");
}

export async function validateCoupon(db: DB, rawCode: string, subtotalPaise: number, now = new Date()) {
  const code = normalizeCouponCode(rawCode);
  if (!code) throw new UserError("Please enter a coupon code.");
  const [c] = await db.select().from(coupon).where(eq(coupon.code, code)).limit(1);
  if (!c || !c.active) throw new UserError("That coupon code is not valid.");
  if (c.expiresAt && c.expiresAt <= now) throw new UserError("That coupon has expired.");
  if (c.maxUses !== null && c.usedCount >= c.maxUses) throw new UserError("That coupon has already been fully used.");
  if (subtotalPaise < c.minOrderPaise) {
    throw new UserError(`Add ₹${Math.ceil((c.minOrderPaise - subtotalPaise) / 100).toLocaleString("en-IN")} more to use ${c.code}.`);
  }

  let discountPaise =
    c.kind === "percent" ? Math.floor((subtotalPaise * c.value) / 100) : c.value;
  if (c.maxDiscountPaise !== null) {
    discountPaise = Math.min(discountPaise, c.maxDiscountPaise);
  }
  discountPaise = Math.max(0, Math.min(discountPaise, subtotalPaise));
  return { coupon: c, discountPaise };
}

/** Atomically increment coupon usage only if active, unexpired, and still within `maxUses`. */
export async function redeemCoupon(tx: Parameters<Parameters<DB["transaction"]>[0]>[0], couponId: string) {
  const now = new Date();
  const rows = await tx
    .update(coupon)
    .set({ usedCount: sql`${coupon.usedCount} + 1` })
    .where(
      and(
        eq(coupon.id, couponId),
        eq(coupon.active, true),
        or(isNull(coupon.expiresAt), gt(coupon.expiresAt, now)),
        or(isNull(coupon.maxUses), lt(coupon.usedCount, coupon.maxUses)),
      ),
    )
    .returning({ id: coupon.id });
  if (!rows.length) throw new UserError("That coupon is no longer available.");
}
