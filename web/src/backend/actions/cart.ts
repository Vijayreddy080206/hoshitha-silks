"use server";

import { eq, inArray } from "drizzle-orm";
import { getDb } from "@/database";
import { cartItem, product, wishlistItem } from "@/database/schema";
import { MAX_LINE_QTY, optionsKey, type BagLine } from "@/shared/bag";
import { requireViewer } from "@/backend/auth/session";
import { run } from "@/backend/result";
import { bagInput, wishlistInput } from "@/backend/validation";

/** The bag and wishlist kept on the server, so they follow a signed-in customer to every device. */
export async function getSavedBag() {
  return run(async () => {
    const v = await requireViewer();
    const db = await getDb();
    const [lines, wishes] = await Promise.all([
      db
        .select({ slug: product.slug, qty: cartItem.qty, options: cartItem.options })
        .from(cartItem)
        .innerJoin(product, eq(product.id, cartItem.productId))
        .where(eq(cartItem.userId, v.id)),
      db
        .select({ slug: product.slug })
        .from(wishlistItem)
        .innerJoin(product, eq(product.id, wishlistItem.productId))
        .where(eq(wishlistItem.userId, v.id)),
    ]);
    const bag: BagLine[] = lines.map((l) => ({
      slug: l.slug,
      qty: Math.min(MAX_LINE_QTY, l.qty),
      giftWrap: !!l.options.giftWrap,
      blouse: l.options.blouse,
      stitching: l.options.stitching,
      size: l.options.size,
    }));
    return { bag, wishlist: wishes.map((w) => w.slug) };
  });
}

async function productIds(slugs: string[]) {
  const db = await getDb();
  if (!slugs.length) return new Map<string, string>();
  const rows = await db.select({ id: product.id, slug: product.slug }).from(product).where(inArray(product.slug, slugs));
  return new Map(rows.map((r) => [r.slug, r.id]));
}

/** Replace the saved bag with the one in the browser, preserving distinct option variants via `optionsKey`. */
export async function saveBag(input: unknown) {
  return run(async () => {
    const v = await requireViewer();
    const lines = bagInput.parse(input);
    const ids = await productIds([...new Set(lines.map((l) => l.slug))]);
    const db = await getDb();
    await db.transaction(async (tx) => {
      await tx.delete(cartItem).where(eq(cartItem.userId, v.id));
      const merged = new Map<string, { userId: string; productId: string; qty: number; options: { blouse?: "with" | "without"; stitching?: boolean; size?: string; giftWrap: boolean }; optionsKey: string }>();
      for (const l of lines) {
        const productId = ids.get(l.slug);
        if (!productId) continue;
        const normBlouse = l.size ? undefined : (l.blouse ?? "with");
        const normStitch = l.size || normBlouse === "without" ? false : !!l.stitching;
        const opt = { blouse: normBlouse, stitching: normStitch, size: l.size, giftWrap: !!l.giftWrap };
        const oKey = optionsKey(opt);
        const mk = `${productId}::${oKey}`;
        const prev = merged.get(mk);
        if (prev) prev.qty = Math.min(MAX_LINE_QTY, prev.qty + l.qty);
        else merged.set(mk, { userId: v.id, productId, qty: Math.min(MAX_LINE_QTY, l.qty), options: opt, optionsKey: oKey });
      }
      const rows = [...merged.values()];
      if (rows.length) await tx.insert(cartItem).values(rows);
    });
    return true;
  });
}

export async function saveWishlist(input: unknown) {
  return run(async () => {
    const v = await requireViewer();
    const slugs = wishlistInput.parse(input);
    const ids = await productIds([...new Set(slugs)]);
    const db = await getDb();
    await db.transaction(async (tx) => {
      await tx.delete(wishlistItem).where(eq(wishlistItem.userId, v.id));
      const rows = [...new Set(slugs)].filter((s) => ids.has(s)).map((s) => ({ userId: v.id, productId: ids.get(s)! }));
      if (rows.length) await tx.insert(wishlistItem).values(rows).onConflictDoNothing();
    });
    return true;
  });
}
