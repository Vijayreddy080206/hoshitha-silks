"use server";

import { and, desc, eq, ilike, isNull, or, sql } from "drizzle-orm";
import { z } from "zod";
import { getDb } from "@/database";
import { auditLog, order, orderItem, product, user } from "@/database/schema";
import { isPlaceholderEmail } from "@/shared/phone";
import { requireStaff } from "@/backend/auth/session";
import { setOrderStatus } from "@/backend/services/orders";
import { deleteProduct, productForEditing, restoreProduct, saveProduct } from "@/backend/services/products";
import { REVENUE_STATUS_FILTER, csvCell, getAdminOverview } from "@/backend/services/analytics";
import { notificationHealth } from "@/backend/services/notifications";
import { sendMessagesSoon } from "@/backend/messaging/dispatch";
import { NEXT_STATUS, STATUS_LABEL, type OrderStatus } from "@/shared/orders";
import { run, UserError } from "@/backend/result";
import { escapeLike, quickProductUpdateInput } from "@/backend/validation";

/**
 * The back office. Every action checks for a staff session first and writes what it changed
 * to the audit log. Read-only endpoints never trigger dispatch side effects.
 */

const PAGE = 30;
const MAX_PAGE = 1000;

export async function adminOverview() {
  return run(async () => {
    await requireStaff();
    const db = await getDb();
    const [overview, notifications] = await Promise.all([
      getAdminOverview(db),
      notificationHealth(db),
    ]);
    return { ...overview, notifications };
  });
}

const orderFilter = z.object({
  status: z.string().optional(),
  q: z.string().trim().max(60).optional(),
  page: z.number().int().min(0).max(MAX_PAGE).default(0),
});

export async function adminOrders(input: unknown) {
  return run(async () => {
    await requireStaff();
    const f = orderFilter.parse(input ?? {});
    const db = await getDb();
    const statusFilter = f.status && Object.hasOwn(NEXT_STATUS, f.status) ? (f.status as OrderStatus) : undefined;
    const escaped = f.q ? escapeLike(f.q) : undefined;
    const escapedPhone = f.q ? escapeLike(f.q.replace(/\s/g, "")) : undefined;
    const where = and(
      statusFilter ? eq(order.status, statusFilter) : undefined,
      escaped
        ? or(
            ilike(order.number, `%${escaped}%`),
            ilike(order.contactPhone, `%${escapedPhone}%`),
            sql`${order.shipTo}->>'fullName' ilike ${`%${escaped}%`} escape '\\'`,
          )
        : undefined,
    );
    const rows = await db
      .select({
        number: order.number,
        status: order.status,
        totalPaise: order.totalPaise,
        createdAt: order.createdAt,
        shipTo: order.shipTo,
        phone: order.contactPhone,
        payment: order.paymentStatus,
      })
      .from(order)
      .where(where)
      .orderBy(desc(order.createdAt))
      .limit(PAGE + 1)
      .offset(f.page * PAGE);
    return {
      rows: rows.slice(0, PAGE).map((r) => ({
        ...r,
        createdAt: r.createdAt.toISOString(),
        city: r.shipTo.city,
        name: r.shipTo.fullName,
      })),
      more: rows.length > PAGE,
    };
  });
}

/** Export recent orders (up to 2,000) as formula-safe CSV for accounting/reconciliation. */
export async function adminExportOrdersCsv(input?: unknown) {
  return run(async () => {
    const staff = await requireStaff();
    const f = z.object({ status: z.string().optional() }).parse(input ?? {});
    const statusFilter = f.status && Object.hasOwn(NEXT_STATUS, f.status) ? (f.status as OrderStatus) : undefined;
    const db = await getDb();
    const rows = await db
      .select({
        number: order.number,
        createdAt: order.createdAt,
        status: order.status,
        paymentMethod: order.paymentMethod,
        paymentStatus: order.paymentStatus,
        subtotalPaise: order.subtotalPaise,
        extrasPaise: order.extrasPaise,
        shippingPaise: order.shippingPaise,
        totalPaise: order.totalPaise,
        contactPhone: order.contactPhone,
        shipTo: order.shipTo,
      })
      .from(order)
      .where(statusFilter ? eq(order.status, statusFilter) : undefined)
      .orderBy(desc(order.createdAt))
      .limit(2000);

    await db.insert(auditLog).values({
      actorId: staff.id,
      action: "orders.export_csv",
      entity: "order",
      entityId: statusFilter ?? "all",
      data: { rows: rows.length, truncated: rows.length === 2000 },
    });

    const header = ["Order", "Date (IST)", "Status", "Payment Method", "Payment Status", "Subtotal (INR)", "Extras (INR)", "Shipping (INR)", "Total (INR)", "Customer", "City", "State", "Phone"];
    const lines = [
      header.map(csvCell).join(","),
      ...rows.map((r) =>
        [
          r.number,
          r.createdAt.toLocaleString("en-IN", { timeZone: "Asia/Kolkata" }),
          STATUS_LABEL[r.status as OrderStatus],
          r.paymentMethod,
          r.paymentStatus,
          (r.subtotalPaise / 100).toFixed(2),
          (r.extrasPaise / 100).toFixed(2),
          (r.shippingPaise / 100).toFixed(2),
          (r.totalPaise / 100).toFixed(2),
          r.shipTo.fullName,
          r.shipTo.city,
          r.shipTo.state,
          r.contactPhone,
        ]
          .map(csvCell)
          .join(","),
      ),
    ];
    return lines.join("\n");
  });
}

/** Move an order on — the rules (allowed steps, restocking, COD paid on delivery, her SMS/email) live in backend/services. */
export async function adminSetStatus(input: unknown) {
  return run(async () => {
    const staff = await requireStaff();
    await setOrderStatus(await getDb(), staff.id, input);
    sendMessagesSoon();
    return true;
  });
}

export async function adminProducts() {
  return run(async () => {
    await requireStaff();
    const db = await getDb();
    // Net units sold excludes both cancelled and returned orders
    const sold = db
      .select({ productId: orderItem.productId, n: sql<number>`coalesce(sum(${orderItem.qty}), 0)::bigint`.as("n") })
      .from(orderItem)
      .innerJoin(order, eq(order.id, orderItem.orderId))
      .where(REVENUE_STATUS_FILTER())
      .groupBy(orderItem.productId)
      .as("sold");
    const rows = await db
      .select({
        slug: product.slug,
        name: product.name,
        category: product.category,
        pricePaise: product.pricePaise,
        stock: product.stock,
        active: product.active,
        added: product.added,
        edited: sql<boolean>`${product.blurb} is not null and not ${product.added}`,
        photos: product.photos,
        deletedAt: product.deletedAt,
        sold: sql<number>`coalesce(${sold.n}, 0)`,
      })
      .from(product)
      .leftJoin(sold, eq(sold.productId, product.id))
      .orderBy(desc(product.added), desc(product.sort));
    const all = rows.map(({ photos, deletedAt, sold: soldRaw, ...r }) => ({
      ...r,
      sold: Number(soldRaw),
      thumb: photos?.[0]?.thumb ?? null,
      deletedAt: deletedAt?.toISOString() ?? null,
    }));
    return { live: all.filter((r) => !r.deletedAt), deleted: all.filter((r) => r.deletedAt) };
  });
}

export async function adminUpdateProduct(input: unknown) {
  return run(async () => {
    const staff = await requireStaff();
    const d = quickProductUpdateInput.parse(input);
    const db = await getDb();
    await db.transaction(async (tx) => {
      const [before] = await tx.select().from(product).where(eq(product.slug, d.slug)).limit(1).for("update");
      if (!before || before.deletedAt) throw new UserError("Product not found.");
      const patch = {
        ...(d.price !== undefined && { pricePaise: d.price * 100 }),
        ...(d.stock !== undefined && { stock: d.stock }),
        ...(d.active !== undefined && { active: d.active }),
      };
      if (!Object.keys(patch).length) return;
      const updated = await tx.update(product).set(patch).where(and(eq(product.id, before.id), isNull(product.deletedAt))).returning({ id: product.id });
      if (!updated.length) throw new UserError("Product not found.");
      await tx.insert(auditLog).values({
        actorId: staff.id,
        action: "product.update",
        entity: "product",
        entityId: d.slug,
        data: {
          before: { price: before.pricePaise / 100, stock: before.stock, active: before.active },
          after: d,
        },
      });
    });
    return true;
  });
}

/** Add a new piece, or change any piece (words, photos, price, stock) — rules in backend/services/products.ts. */
export async function adminSaveProduct(input: unknown) {
  return run(async () => {
    const staff = await requireStaff();
    return saveProduct(await getDb(), staff.id, input);
  });
}

/** any piece's full record, for its edit form */
export async function adminProductForEditing(slug: string) {
  return run(async () => {
    await requireStaff();
    return productForEditing(await getDb(), String(slug));
  });
}

/** delete a piece from the shop (old orders keep it; it can be restored) */
export async function adminDeleteProduct(slug: string) {
  return run(async () => {
    const staff = await requireStaff();
    await deleteProduct(await getDb(), staff.id, String(slug));
    return true;
  });
}

export async function adminRestoreProduct(slug: string) {
  return run(async () => {
    const staff = await requireStaff();
    await restoreProduct(await getDb(), staff.id, String(slug));
    return true;
  });
}

export async function adminCustomers(input: unknown) {
  return run(async () => {
    await requireStaff();
    const f = z
      .object({
        q: z.string().trim().max(60).optional(),
        page: z.number().int().min(0).max(MAX_PAGE).default(0),
      })
      .parse(input ?? {});
    const db = await getDb();
    // Net spend & order count exclude cancelled and returned orders; bigint prevents int4 overflow
    const spent = db
      .select({
        userId: order.userId,
        orders: sql<number>`count(*)::int`.as("orders"),
        total: sql<string>`coalesce(sum(${order.totalPaise}), 0)::bigint`.as("total"),
        last: sql<Date>`max(${order.createdAt})`.as("last"),
      })
      .from(order)
      .where(REVENUE_STATUS_FILTER())
      .groupBy(order.userId)
      .as("spent");
    const escaped = f.q ? escapeLike(f.q) : undefined;
    const escapedPhone = f.q ? escapeLike(f.q.replace(/\s/g, "")) : undefined;
    const rows = await db
      .select({
        id: user.id,
        name: user.name,
        email: user.email,
        phone: user.phoneNumber,
        role: user.role,
        createdAt: user.createdAt,
        orders: sql<number>`coalesce(${spent.orders}, 0)`,
        total: sql<string>`coalesce(${spent.total}, 0)`,
        last: spent.last,
      })
      .from(user)
      .leftJoin(spent, eq(spent.userId, user.id))
      .where(
        escaped
          ? or(
              ilike(user.name, `%${escaped}%`),
              ilike(user.email, `%${escaped}%`),
              ilike(user.phoneNumber, `%${escapedPhone}%`),
            )
          : undefined,
      )
      .orderBy(desc(user.createdAt))
      .limit(PAGE + 1)
      .offset(f.page * PAGE);
    return {
      rows: rows.slice(0, PAGE).map((r) => ({
        ...r,
        total: Number(r.total),
        email: isPlaceholderEmail(r.email) ? null : r.email,
        createdAt: r.createdAt.toISOString(),
        last: r.last ? new Date(r.last).toISOString() : null,
      })),
      more: rows.length > PAGE,
    };
  });
}

export async function adminAudit() {
  return run(async () => {
    await requireStaff();
    const db = await getDb();
    const rows = await db
      .select({
        action: auditLog.action,
        entity: auditLog.entity,
        entityId: auditLog.entityId,
        data: auditLog.data,
        at: auditLog.createdAt,
        by: user.name,
        byPhone: user.phoneNumber,
      })
      .from(auditLog)
      .leftJoin(user, eq(user.id, auditLog.actorId))
      .orderBy(desc(auditLog.createdAt))
      .limit(80);
    return rows.map((r) => ({ ...r, at: r.at.toISOString() }));
  });
}
