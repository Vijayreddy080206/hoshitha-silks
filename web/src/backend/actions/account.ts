"use server";

import { and, count, desc, eq, inArray, ne } from "drizzle-orm";
import { headers } from "next/headers";
import { getDb } from "@/database";
import { account, address, measurement, order, orderItem, product, user } from "@/database/schema";
import { auth } from "@/backend/auth/auth";
import { isPlaceholderEmail } from "@/shared/phone";
import { MEASURES } from "@/shared/india";
import { requireViewer } from "@/backend/auth/session";
import { deleteAccount } from "@/backend/services/account";
import { listOrders } from "@/backend/services/orders";
import { toProduct } from "@/backend/services/products";
import { messagesFor } from "@/backend/services/notifications";
import { productBySlug } from "@/shared/catalog";
import { logger } from "@/backend/logger";
import { run, UserError } from "@/backend/result";
import { addressInput, emailPasswordInput, measurementInput, orderNumberInput, uuidId } from "@/backend/validation";

const MAX_ADDRESSES = 10;
const MAX_MEASUREMENTS = 6;

type Tenths = Partial<Record<(typeof MEASURES)[number]["key"], number | null>>;
const toInches = (row: Tenths) => Object.fromEntries(MEASURES.map((m) => [m.key, row[m.key] == null ? null : (row[m.key] as number) / 10]));
const toTenths = (input: Record<string, unknown>) => Object.fromEntries(MEASURES.map((m) => [m.key, typeof input[m.key] === "number" ? Math.round((input[m.key] as number) * 10) : null]));

function isUniqueViolation(err: unknown): boolean {
  const code = (err as { code?: string; cause?: { code?: string } } | null)?.code ?? (err as { cause?: { code?: string } } | null)?.cause?.code;
  return code === "23505";
}

/** Everything the account page shows, in one trip. */
export async function getAccount() {
  return run(async () => {
    const v = await requireViewer();
    const db = await getDb();
    const [addresses, measurements, orders, cred] = await Promise.all([
      db.select().from(address).where(eq(address.userId, v.id)).orderBy(desc(address.isDefault), desc(address.updatedAt)),
      db.select().from(measurement).where(eq(measurement.userId, v.id)).orderBy(desc(measurement.isDefault), desc(measurement.updatedAt)),
      listOrders(db, v.id),
      db.select({ id: account.id }).from(account).where(and(eq(account.userId, v.id), eq(account.providerId, "credential"))).limit(1),
    ]);
    return {
      viewer: {
        name: v.name,
        email: isPlaceholderEmail(v.email) ? null : v.email,
        emailVerified: v.emailVerified,
        phone: v.phone,
        phoneVerified: v.phoneVerified,
        isStaff: v.isStaff,
      },
      hasPassword: cred.length > 0,
      addresses,
      measurements: measurements.map((m) => ({ id: m.id, label: m.label, notes: m.notes, isDefault: m.isDefault, ...toInches(m) })),
      orders,
    };
  });
}

/**
 * A phone-only customer adds an email and password, so she can also sign in that way.
 * Sets the password FIRST before updating `user.email`, so a failure (e.g. stale session)
 * never leaves the account with a mutated email and no password.
 */
export async function addEmailAndPassword(input: unknown) {
  return run(async () => {
    const v = await requireViewer();
    const { email, password } = emailPasswordInput.parse(input);
    const db = await getDb();
    if (!isPlaceholderEmail(v.email)) throw new UserError("Your account already has an email.");
    const [taken] = await db.select({ id: user.id }).from(user).where(and(eq(user.email, email), ne(user.id, v.id))).limit(1);
    if (taken) throw new UserError("That email already belongs to another account. Sign in with it instead.", "email");

    // Step 1: set the password credential first (leaves user.email untouched if session isn't fresh)
    await auth.api.setPassword({ body: { newPassword: password }, headers: await headers() });

    // Step 2: atomically claim the email (handle concurrent race on unique index)
    try {
      const updated = await db
        .update(user)
        .set({ email, emailVerified: false })
        .where(and(eq(user.id, v.id), eq(user.email, v.email)))
        .returning({ id: user.id });
      if (!updated.length) {
        throw new UserError("Your account already has an email.");
      }
    } catch (err) {
      if (isUniqueViolation(err)) {
        throw new UserError("That email already belongs to another account. Sign in with it instead.", "email");
      }
      throw err;
    }

    try {
      await auth.api.sendVerificationEmail({ body: { email, callbackURL: "/account" } });
    } catch (err) {
      logger.warn("account.verification_email_failed", { userId: v.id, err });
    }
    return { email };
  });
}

/* ───────────── addresses ───────────── */

export async function saveAddress(id: string | null, input: unknown) {
  return run(async () => {
    const v = await requireViewer();
    const addrId = id === null ? null : uuidId.parse(id);
    const data = addressInput.parse(input);
    const db = await getDb();
    return db.transaction(async (tx) => {
      // Lock the user row to serialize default toggling & max-count checks
      await tx.select({ id: user.id }).from(user).where(eq(user.id, v.id)).for("update");
      const [{ n }] = await tx.select({ n: count() }).from(address).where(eq(address.userId, v.id));
      if (!addrId && n >= MAX_ADDRESSES) throw new UserError(`You can keep up to ${MAX_ADDRESSES} addresses.`);
      const isDefault = data.isDefault || n === 0;
      if (isDefault) await tx.update(address).set({ isDefault: false }).where(eq(address.userId, v.id));
      if (addrId) {
        const [row] = await tx
          .update(address)
          .set({ ...data, isDefault })
          .where(and(eq(address.id, addrId), eq(address.userId, v.id)))
          .returning();
        if (!row) throw new UserError("That address no longer exists.");
        return row;
      }
      const [row] = await tx
        .insert(address)
        .values({ ...data, isDefault, userId: v.id })
        .returning();
      return row;
    });
  });
}

export async function deleteAddress(id: string) {
  return run(async () => {
    const v = await requireViewer();
    const addrId = uuidId.parse(id);
    const db = await getDb();
    await db.transaction(async (tx) => {
      await tx.select({ id: user.id }).from(user).where(eq(user.id, v.id)).for("update");
      const [gone] = await tx
        .delete(address)
        .where(and(eq(address.id, addrId), eq(address.userId, v.id)))
        .returning();
      if (gone?.isDefault) {
        const [next] = await tx.select({ id: address.id }).from(address).where(eq(address.userId, v.id)).orderBy(desc(address.updatedAt)).limit(1);
        if (next) await tx.update(address).set({ isDefault: true }).where(eq(address.id, next.id));
      }
    });
    return true;
  });
}

/* ───────────── blouse measurements ───────────── */

export async function saveMeasurement(id: string | null, input: unknown) {
  return run(async () => {
    const v = await requireViewer();
    const measId = id === null ? null : uuidId.parse(id);
    const data = measurementInput.parse(input);
    const values = { label: data.label, notes: data.notes ?? null, ...toTenths(data) };
    if (MEASURES.every((m) => values[m.key as keyof typeof values] == null)) throw new UserError("Please fill in at least one measurement.");
    const db = await getDb();
    return db.transaction(async (tx) => {
      await tx.select({ id: user.id }).from(user).where(eq(user.id, v.id)).for("update");
      const [{ n }] = await tx.select({ n: count() }).from(measurement).where(eq(measurement.userId, v.id));
      if (!measId && n >= MAX_MEASUREMENTS) throw new UserError(`You can keep up to ${MAX_MEASUREMENTS} sets of measurements.`);
      const isDefault = data.isDefault || n === 0;
      if (isDefault) await tx.update(measurement).set({ isDefault: false }).where(eq(measurement.userId, v.id));
      if (measId) {
        const [row] = await tx
          .update(measurement)
          .set({ ...values, isDefault })
          .where(and(eq(measurement.id, measId), eq(measurement.userId, v.id)))
          .returning({ id: measurement.id });
        if (!row) throw new UserError("Those measurements no longer exist.");
        return row;
      }
      const [row] = await tx
        .insert(measurement)
        .values({ ...values, isDefault, userId: v.id })
        .returning({ id: measurement.id });
      return row;
    });
  });
}

export async function deleteMeasurement(id: string) {
  return run(async () => {
    const v = await requireViewer();
    const measId = uuidId.parse(id);
    const db = await getDb();
    await db.transaction(async (tx) => {
      await tx.select({ id: user.id }).from(user).where(eq(user.id, v.id)).for("update");
      const [gone] = await tx
        .delete(measurement)
        .where(and(eq(measurement.id, measId), eq(measurement.userId, v.id)))
        .returning();
      if (gone?.isDefault) {
        const [next] = await tx.select({ id: measurement.id }).from(measurement).where(eq(measurement.userId, v.id)).orderBy(desc(measurement.updatedAt)).limit(1);
        if (next) await tx.update(measurement).set({ isDefault: true }).where(eq(measurement.id, next.id));
      }
    });
    return true;
  });
}

/* ───────────── orders ───────────── */

/**
 * One order with its pieces and history — for its owner, or for staff.
 * Redacts internal identifiers (`id`, `userId`, `idempotencyKey`) and private staff notes
 * from customer responses; batches product lookups in a single query (no N+1).
 */
export async function getOrder(number: string) {
  return run(async () => {
    const v = await requireViewer();
    const orderNum = orderNumberInput.parse(number);
    const db = await getDb();
    const [o] = await db.select().from(order).where(eq(order.number, orderNum)).limit(1);
    if (!o || (o.userId !== v.id && !v.isStaff)) throw new UserError("We could not find that order.");
    const rows = await db.select().from(orderItem).where(eq(orderItem.orderId, o.id));
    const slugs = [...new Set(rows.map((i) => i.slug))];
    const prodRows = slugs.length ? await db.select().from(product).where(inArray(product.slug, slugs)) : [];
    const bySlug = new Map(prodRows.map((p) => [p.slug, p]));
    const items = rows.map((i) => {
      const pr = bySlug.get(i.slug);
      const piece = pr ? toProduct(pr) : (productBySlug(i.slug) ?? null);
      return {
        id: i.id,
        slug: i.slug,
        name: i.name,
        unitPricePaise: i.unitPricePaise,
        extrasPaise: i.extrasPaise,
        qty: i.qty,
        options: i.options,
        measurements: i.measurements,
        piece,
      };
    });
    const events = await db.query.orderEvent.findMany({ where: (e, { eq: is }) => is(e.orderId, o.id), orderBy: (e, { asc }) => asc(e.createdAt) });
    return {
      number: o.number,
      isOwner: o.userId === v.id,
      status: o.status,
      paymentMethod: o.paymentMethod,
      paymentStatus: o.paymentStatus,
      subtotalPaise: o.subtotalPaise,
      extrasPaise: o.extrasPaise,
      shippingPaise: o.shippingPaise,
      totalPaise: o.totalPaise,
      contactEmail: o.contactEmail,
      contactPhone: o.contactPhone,
      shipTo: o.shipTo,
      note: o.note,
      trackingUrl: o.trackingUrl,
      createdAt: o.createdAt.toISOString(),
      updatedAt: o.updatedAt.toISOString(),
      items,
      events: events.map((e) => ({
        status: e.status,
        // Staff notes remain internal; never expose them to customer accounts
        note: v.isStaff ? e.note : null,
        at: e.createdAt.toISOString(),
      })),
      // the SMS / emails she was sent about it — shown to staff only
      messages: v.isStaff ? await messagesFor(db, o.id) : [],
    };
  });
}

/** quietly used by the checkout to show saved addresses and measurements */
export async function getCheckoutBook() {
  return run(async () => {
    const v = await requireViewer();
    const db = await getDb();
    const [addresses, measurements] = await Promise.all([
      db.select().from(address).where(eq(address.userId, v.id)).orderBy(desc(address.isDefault), desc(address.updatedAt)),
      db.select().from(measurement).where(eq(measurement.userId, v.id)).orderBy(desc(measurement.isDefault)),
    ]);
    return {
      viewer: { name: v.name, phone: v.phone, phoneVerified: v.phoneVerified, email: isPlaceholderEmail(v.email) ? null : v.email },
      addresses,
      measurements: measurements.map((m) => ({ id: m.id, label: m.label, isDefault: m.isDefault, notes: m.notes, ...toInches(m) })),
    };
  });
}

/* ───────────── leaving ───────────── */

/** "Delete my account" — the rules live in backend/services/account.ts. */
export async function deleteMyAccount() {
  return run(async () => {
    const v = await requireViewer();
    await deleteAccount(await getDb(), v.id);
    return true;
  });
}
