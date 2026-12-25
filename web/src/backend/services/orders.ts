import "server-only";
import { and, asc, count, desc, eq, gte, inArray, isNull, sql } from "drizzle-orm";
import type { DB } from "@/database";
import {
  address,
  auditLog,
  cartItem,
  measurement,
  order,
  orderEvent,
  orderItem,
  product,
  user,
  type LineOptions,
  type MeasurementSnapshot,
} from "@/database/schema";
import { isSaree } from "@/shared/catalog";
import { MAX_LINE_QTY, lineKey } from "@/shared/bag";
import { MEASURES } from "@/shared/india";
import { isPlaceholderEmail } from "@/shared/phone";
import { lineExtras, paise, shippingFor } from "@/shared/pricing";
import { CUSTOMER_CAN_CANCEL, NEXT_STATUS, type OrderStatus } from "@/shared/orders";
import { UserError } from "@/backend/result";
import { checkoutInput, statusInput } from "@/backend/validation";
import { queueOrderMessages } from "@/backend/services/notifications";
import { toProduct } from "@/backend/services/products";

/**
 * The rules of an order — placing it, moving it along, cancelling it.
 * Plain functions that take the database: the website's actions call them after checking
 * who is asking, and the tests call them directly (tests/orders.test.ts).
 */

export type Buyer = {
  id: string;
  name: string;
  email: string;
  emailVerified?: boolean;
  phone: string | null;
  phoneVerified?: boolean;
};

const MAX_PENDING_COD_ORDERS = 5;

function isUniqueIdempotencyError(err: unknown): boolean {
  const e = err as { code?: string; constraint?: string; cause?: { code?: string; constraint?: string } } | null;
  const code = e?.code ?? e?.cause?.code;
  const constraint = e?.constraint ?? e?.cause?.constraint;
  return code === "23505" && (!constraint || constraint === "order_idempotency_idx");
}

/**
 * Place an order (cash on delivery), all in one database transaction:
 *   1. the same checkout sent twice (even concurrently) returns the first order;
 *   2. COD requires a verified mobile number when enforced (`buyer.phoneVerified === false`);
 *   3. prices & metadata ALWAYS come from the database (never stale static catalogue or browser);
 *   4. lines are keyed by slug + canonical options — distinct variants never overwrite each other,
 *      and combined quantities > MAX_LINE_QTY are rejected explicitly (never silently truncated);
 *   5. stock updates run in deterministic productId order to prevent deadlocks;
 *   6. each piece's stock is taken with a guarded update (`stock >= qty`);
 *   7. unverified emails are never saved as `order.contactEmail`;
 *   8. her "thank you" SMS and email are queued in the same transaction.
 */
export async function placeOrder(db: DB, buyer: Buyer, input: unknown) {
  const data = checkoutInput.parse(input);

  if (process.env.REQUIRE_VERIFIED_PHONE_COD !== "false" && buyer.phoneVerified === false) {
    throw new UserError("Please verify your mobile number in your account before placing a cash-on-delivery order.");
  }

  try {
    return await db.transaction(async (tx) => {
      // Lock the user row so concurrent idempotency checks & deleteAccount serialize cleanly
      await tx.select({ id: user.id }).from(user).where(eq(user.id, buyer.id)).for("update");

      const [existing] = await tx
        .select({ number: order.number, total: order.totalPaise })
        .from(order)
        .where(and(eq(order.userId, buyer.id), eq(order.idempotencyKey, data.idempotencyKey)))
        .limit(1);
      if (existing) return { number: existing.number, total: existing.total, fresh: false };

      // Guard against runaway unconfirmed COD orders exhausting boutique stock
      const [{ pendingCount }] = await tx
        .select({ pendingCount: count() })
        .from(order)
        .where(and(eq(order.userId, buyer.id), eq(order.status, "placed"), eq(order.paymentMethod, "cod")));
      if (pendingCount >= MAX_PENDING_COD_ORDERS) {
        throw new UserError("You already have several orders awaiting confirmation. Please wait for our call or contact us on WhatsApp.");
      }

      const [ship] = await tx.select().from(address).where(and(eq(address.id, data.addressId), eq(address.userId, buyer.id))).limit(1);
      if (!ship) throw new UserError("Please choose a delivery address.", "addressId");

      // Merge ONLY truly identical lines (same slug AND same options); reject qty > MAX_LINE_QTY explicitly
      const merged = new Map<string, (typeof data.lines)[number]>();
      for (const l of data.lines) {
        const k = lineKey(l);
        const prev = merged.get(k);
        if (prev) {
          const nextQty = prev.qty + l.qty;
          if (nextQty > MAX_LINE_QTY) {
            throw new UserError(`You can order up to ${MAX_LINE_QTY} of the same piece per option in one order.`);
          }
          merged.set(k, { ...prev, qty: nextQty });
        } else {
          merged.set(k, l);
        }
      }

      let measure: MeasurementSnapshot | null = null;
      const needsStitching = [...merged.values()].some((l) => l.stitching && (l.blouse ?? "with") === "with");
      if (needsStitching) {
        if (!data.measurementId) throw new UserError("Please choose your blouse measurements for stitching.", "measurementId");
        const [m] = await tx.select().from(measurement).where(and(eq(measurement.id, data.measurementId), eq(measurement.userId, buyer.id))).limit(1);
        if (!m) throw new UserError("Please choose your blouse measurements for stitching.", "measurementId");
        measure = { label: m.label, notes: m.notes, ...Object.fromEntries(MEASURES.map((k) => [k.key, m[k.key] == null ? null : (m[k.key] as number) / 10])) };
      }

      const slugs = [...new Set([...merged.values()].map((l) => l.slug))];
      const rows = await tx.select().from(product).where(inArray(product.slug, slugs));
      const bySlug = new Map(rows.map((r) => [r.slug, r]));

      // Deterministic locale-independent productId lock ordering prevents deadlocks when concurrent carts overlap
      const sortedLines = [...merged.values()].sort((a, b) => {
        const idA = bySlug.get(a.slug)?.id ?? a.slug;
        const idB = bySlug.get(b.slug)?.id ?? b.slug;
        return idA < idB ? -1 : idA > idB ? 1 : 0;
      });

      // Normalize category-irrelevant options after loading products so sarees cannot bypass MAX_LINE_QTY via bogus sizes
      const catMerged = new Map<string, (typeof data.lines)[number]>();
      for (const l of sortedLines) {
        const row = bySlug.get(l.slug);
        const info = row ? toProduct(row) : undefined;
        if (!row || !info || !row.active || row.deletedAt) {
          throw new UserError(`${info?.name ?? "A piece in your bag"} is no longer available. Please remove it from your bag.`);
        }
        const saree = isSaree(info);
        const norm: (typeof data.lines)[number] = saree
          ? { slug: l.slug, qty: l.qty, blouse: l.blouse ?? "with", stitching: !!l.stitching && (l.blouse ?? "with") === "with", giftWrap: !!l.giftWrap }
          : { slug: l.slug, qty: l.qty, size: l.size, giftWrap: !!l.giftWrap };
        const nk = lineKey(norm);
        const prev = catMerged.get(nk);
        if (prev) {
          const nextQty = prev.qty + norm.qty;
          if (nextQty > MAX_LINE_QTY) {
            throw new UserError(`You can order up to ${MAX_LINE_QTY} of the same piece per option in one order.`);
          }
          catMerged.set(nk, { ...prev, qty: nextQty });
        } else {
          catMerged.set(nk, norm);
        }
      }

      const items: Omit<typeof orderItem.$inferInsert, "orderId">[] = [];
      let subtotal = 0;
      let extras = 0;

      for (const l of catMerged.values()) {
        const row = bySlug.get(l.slug)!;
        const info = toProduct(row);
        const saree = isSaree(info);
        if (!saree && (!l.size || !info.sizes?.includes(l.size))) {
          throw new UserError(`Please choose a size for ${info.name}.`);
        }
        const blouse = l.blouse ?? "with";
        const options: LineOptions = saree
          ? { blouse, stitching: !!l.stitching && blouse === "with", giftWrap: l.giftWrap }
          : { size: l.size, giftWrap: l.giftWrap };

        // Guarded atomic stock decrement re-checking active + non-deleted state (closes TOCTOU window)
        const taken = await tx
          .update(product)
          .set({ stock: sql`${product.stock} - ${l.qty}` })
          .where(and(eq(product.id, row.id), eq(product.active, true), isNull(product.deletedAt), gte(product.stock, l.qty)))
          .returning({ stock: product.stock });
        if (!taken.length) {
          throw new UserError(
            row.stock > 0
              ? `Only ${row.stock} of ${info.name} left — please lower the quantity.`
              : `${info.name} has just found a home with someone else. Please remove it from your bag.`,
          );
        }

        const lineExtra = paise(lineExtras(options));
        subtotal += row.pricePaise * l.qty;
        extras += lineExtra * l.qty;
        items.push({
          productId: row.id,
          slug: row.slug,
          name: row.name,
          unitPricePaise: row.pricePaise,
          extrasPaise: lineExtra,
          qty: l.qty,
          options,
          measurements: options.stitching ? measure : null,
        });
      }

      const shipping = paise(shippingFor((subtotal + extras) / 100));
      const seq = (await tx.execute(sql`select nextval('order_number_seq')::int as n`)) as unknown as { rows: { n: number }[] };
      const contactEmail =
        buyer.emailVerified !== false && !isPlaceholderEmail(buyer.email) ? buyer.email : null;

      const [o] = await tx
        .insert(order)
        .values({
          number: `HB-${seq.rows[0].n}`,
          userId: buyer.id,
          paymentMethod: "cod",
          subtotalPaise: subtotal,
          extrasPaise: extras,
          shippingPaise: shipping,
          totalPaise: subtotal + extras + shipping,
          contactPhone: buyer.phone ?? ship.phone,
          contactEmail,
          shipTo: {
            fullName: ship.fullName,
            phone: ship.phone,
            line1: ship.line1,
            line2: ship.line2,
            landmark: ship.landmark,
            city: ship.city,
            state: ship.state,
            pincode: ship.pincode,
          },
          note: data.note ?? null,
          idempotencyKey: data.idempotencyKey,
        })
        .returning();
      await tx.insert(orderItem).values(items.map((i) => ({ ...i, orderId: o.id })));
      await tx.insert(orderEvent).values({ orderId: o.id, status: "placed", note: "Order placed · cash on delivery", actorId: buyer.id });
      await tx.delete(cartItem).where(eq(cartItem.userId, buyer.id));
      await queueOrderMessages(tx, o, "placed");
      return { number: o.number, total: o.totalPaise, fresh: true };
    });
  } catch (err) {
    if (isUniqueIdempotencyError(err)) {
      const [existing] = await db
        .select({ number: order.number, total: order.totalPaise })
        .from(order)
        .where(and(eq(order.userId, buyer.id), eq(order.idempotencyKey, data.idempotencyKey)))
        .limit(1);
      if (existing) return { number: existing.number, total: existing.total, fresh: false };
    }
    throw err;
  }
}

/** Put every piece of an order back on the shelf (a cancellation or a return), in deterministic order. */
async function restock(tx: Parameters<Parameters<DB["transaction"]>[0]>[0], orderId: string) {
  const items = await tx.select().from(orderItem).where(eq(orderItem.orderId, orderId));
  const sorted = [...items].sort((a, b) => {
    const idA = a.productId ?? "";
    const idB = b.productId ?? "";
    return idA < idB ? -1 : idA > idB ? 1 : 0;
  });
  for (const i of sorted) {
    if (i.productId) {
      await tx
        .update(product)
        .set({ stock: sql`${product.stock} + ${i.qty}` })
        .where(eq(product.id, i.productId));
    }
  }
}

/**
 * Staff move an order on. Only the real path of a parcel is allowed (shared/orders.ts).
 * Cancelling or returning puts the pieces back in stock (guarded by FOR UPDATE so it can
 * never run twice); delivery marks cash on delivery as paid; cancelling/returning a paid
 * order marks payment as refunded.
 */
export async function setOrderStatus(db: DB, staffId: string, input: unknown) {
  const d = statusInput.parse(input);
  await db.transaction(async (tx) => {
    const [o] = await tx.select().from(order).where(eq(order.number, d.number)).limit(1).for("update");
    if (!o) throw new UserError("Order not found.");
    if (!NEXT_STATUS[o.status].includes(d.status)) throw new UserError(`An order that is ${o.status} cannot become ${d.status}.`);
    if (d.status === "cancelled" || d.status === "returned") await restock(tx, o.id);
    const nextPaymentStatus =
      d.status === "delivered" && o.paymentMethod === "cod"
        ? "paid"
        : (d.status === "returned" || d.status === "cancelled") && o.paymentStatus === "paid"
          ? "refunded"
          : o.paymentStatus;
    const [now] = await tx
      .update(order)
      .set({
        status: d.status,
        paymentStatus: nextPaymentStatus,
        trackingUrl: d.trackingUrl ? d.trackingUrl : o.trackingUrl,
      })
      .where(eq(order.id, o.id))
      .returning();
    await queueOrderMessages(tx, now, d.status);
    await tx.insert(orderEvent).values({ orderId: o.id, status: d.status, note: d.note || null, actorId: staffId });
    await tx.insert(auditLog).values({
      actorId: staffId,
      action: "order.status",
      entity: "order",
      entityId: o.number,
      data: { from: o.status, to: d.status, note: d.note },
    });
  });
}

/** A customer cancels her own order — only until we have confirmed it with her. */
export async function cancelOwnOrder(db: DB, customerId: string, number: string) {
  await db.transaction(async (tx) => {
    const [o] = await tx.select().from(order).where(eq(order.number, number)).limit(1).for("update");
    if (!o || o.userId !== customerId) throw new UserError("We could not find that order.");
    if (!CUSTOMER_CAN_CANCEL.includes(o.status as OrderStatus))
      throw new UserError("This order is already being prepared, so it can no longer be cancelled here. Please message us on WhatsApp and we will help.");
    await restock(tx, o.id);
    const nextPaymentStatus = o.paymentStatus === "paid" ? "refunded" : o.paymentStatus;
    const [now] = await tx.update(order).set({ status: "cancelled", paymentStatus: nextPaymentStatus }).where(eq(order.id, o.id)).returning();
    await tx.insert(orderEvent).values({ orderId: o.id, status: "cancelled", note: "Cancelled by the customer", actorId: customerId });
    await queueOrderMessages(tx, now, "cancelled", "This was done at your request");
  });
}

/**
 * A customer's orders for her account page, newest first: what she paid, where it is, how
 * many pieces, and its finest piece (for its picture and name).
 */
export async function listOrders(db: DB, userId: string, limit = 50) {
  const rows = await db
    .select({ id: order.id, number: order.number, status: order.status, totalPaise: order.totalPaise, createdAt: order.createdAt })
    .from(order)
    .where(eq(order.userId, userId))
    .orderBy(desc(order.createdAt))
    .limit(limit);
  if (!rows.length) return [];
  const items = await db
    .select({ orderId: orderItem.orderId, slug: orderItem.slug, qty: orderItem.qty })
    .from(orderItem)
    .where(inArray(orderItem.orderId, rows.map((r) => r.id)))
    .orderBy(desc(orderItem.unitPricePaise), asc(orderItem.slug));
  return rows.map((r) => {
    const mine = items.filter((i) => i.orderId === r.id);
    return {
      number: r.number,
      status: r.status as OrderStatus,
      totalPaise: r.totalPaise,
      createdAt: r.createdAt.toISOString(),
      pieces: mine.reduce((n, i) => n + i.qty, 0),
      firstSlug: mine[0]?.slug ?? "",
    };
  });
}
