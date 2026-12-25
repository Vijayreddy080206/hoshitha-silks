import "server-only";
import { and, asc, count, eq, gte, inArray, lt, or, sql } from "drizzle-orm";
import type { DB } from "@/database";
import { orderMessage, type order } from "@/database/schema";
import { sendEmail, sendSms } from "@/backend/messaging/messaging";
import { STATUS_LABEL, type OrderStatus } from "@/shared/orders";

/**
 * Transactional outbox for customer SMS & email order updates.
 * Written inside the same DB transaction as the order mutation, then dispatched
 * asynchronously (either via `after()` or via the independent worker endpoint
 * `POST /api/internal/dispatch-messages`).
 */

type Tx = Parameters<Parameters<DB["transaction"]>[0]>[0];
type OrderRow = typeof order.$inferSelect;

export const TOLD: OrderStatus[] = ["placed", "confirmed", "shipped", "out_for_delivery", "delivered", "cancelled", "returned"];
export const MAX_ATTEMPTS = 5;

const siteUrl = () => (process.env.BETTER_AUTH_URL ?? "http://localhost:3000").replace(/\/$/, "");
const rs = (paise: number) => `Rs.${(paise / 100).toLocaleString("en-IN")}`;
const inr = (paise: number) => `₹${(paise / 100).toLocaleString("en-IN")}`;
const SIGN = "\n\nWith love,\nHoshitha Boutique";

function safeHttps(url: string | null | undefined): string | null {
  if (!url) return null;
  try {
    const u = new URL(url);
    return u.protocol === "https:" ? url : null;
  } catch {
    return null;
  }
}

export function wordsFor(o: OrderRow, event: OrderStatus, note?: string | null) {
  const link = `${siteUrl()}/account/orders/${o.number}`;
  const tracking = safeHttps(o.trackingUrl);
  const cashDue = o.paymentMethod === "cod" && o.paymentStatus !== "paid";
  const hi = `Namaste ${o.shipTo.fullName.split(" ")[0]},\n\n`;
  const n = o.number;
  const why = note ? `\n${note}` : "";
  switch (event) {
    case "placed":
      return {
        sms: `Hoshitha Boutique: thank you! Order ${n} is placed. Total ${rs(o.totalPaise)}${cashDue ? ", cash on delivery" : ""}. Follow it: ${link}`,
        subject: `Your Hoshitha order ${n} is placed`,
        email: `${hi}Thank you — your order ${n} is placed.\nTotal ${inr(o.totalPaise)}${cashDue ? ", to be paid in cash on delivery" : ""}.\n\nWe will call to confirm it, then write to you at every step — when it ships, when it is out for delivery and when it reaches you.\nFollow it any time: ${link}${SIGN}`,
      };
    case "confirmed":
      return {
        sms: `Hoshitha Boutique: order ${n} is confirmed. We are preparing your piece with care. ${link}`,
        subject: `Order ${n} is confirmed`,
        email: `${hi}Your order ${n} is confirmed, and we are preparing it with care.${why}\n\nFollow it: ${link}${SIGN}`,
      };
    case "shipped":
      return {
        sms: `Hoshitha Boutique: order ${n} is on its way! ${tracking ? `Track it: ${tracking}` : `Follow it: ${link}`}`,
        subject: `Order ${n} is on its way`,
        email: `${hi}Your order ${n} has left the boutique and is on its way to ${o.shipTo.city}.${tracking ? `\nTrack the parcel: ${tracking}` : ""}${why}\n\nFollow it: ${link}${SIGN}`,
      };
    case "out_for_delivery":
      return {
        sms: `Hoshitha Boutique: order ${n} is out for delivery today.${cashDue ? ` Please keep ${rs(o.totalPaise)} ready (cash on delivery).` : ""}`,
        subject: `Order ${n} is out for delivery today`,
        email: `${hi}Your order ${n} is out for delivery today and will reach you soon.${cashDue ? `\nPlease keep ${inr(o.totalPaise)} ready — it is cash on delivery.` : ""}${why}${SIGN}`,
      };
    case "delivered":
      return {
        sms: `Hoshitha Boutique: order ${n} is delivered. Thank you for choosing us - wear it in joy! ${link}`,
        subject: `Order ${n} is delivered`,
        email: `${hi}Your order ${n} has been delivered. We hope you love it — and that it is worn on many happy days.\n\nIf anything is not right, simply reply to this email.${SIGN}`,
      };
    case "cancelled":
      return {
        sms: `Hoshitha Boutique: order ${n} is cancelled.${note ? ` ${note}.` : ""} Any questions? ${link}`,
        subject: `Order ${n} is cancelled`,
        email: `${hi}Your order ${n} has been cancelled.${why}\n\nIf this is a surprise, or you would like help choosing again, simply reply to this email.${SIGN}`,
      };
    case "returned":
      return {
        sms: `Hoshitha Boutique: we have received the return of order ${n}. ${link}`,
        subject: `We have received your return of ${n}`,
        email: `${hi}We have received the return of your order ${n}.${o.paymentStatus === "refunded" ? " Your refund is on its way." : ""}${why}${SIGN}`,
      };
    default:
      return null;
  }
}

export async function queueOrderMessages(tx: Tx | DB, o: OrderRow, event: OrderStatus, note?: string | null) {
  if (!TOLD.includes(event)) return;
  const w = wordsFor(o, event, note);
  if (!w) return;
  const tracking = safeHttps(o.trackingUrl);
  const link = event === "shipped" && tracking ? tracking : `${siteUrl()}/account/orders/${o.number}`;
  const vars: Record<string, string> = {
    number: o.number,
    status: STATUS_LABEL[event].toLowerCase(),
    link,
    total: rs(o.totalPaise),
    ...(tracking ? { tracking } : {}),
  };
  const rows: (typeof orderMessage.$inferInsert)[] = [{ orderId: o.id, event, channel: "sms", to: o.contactPhone, body: w.sms, vars }];
  if (o.contactEmail) rows.push({ orderId: o.id, event, channel: "email", to: o.contactEmail, subject: w.subject, body: w.email });
  await tx.insert(orderMessage).values(rows).onConflictDoNothing();
}

export type Sender = {
  sms: (to: string, body: string, vars: Record<string, string>) => Promise<void>;
  email: (to: string, subject: string, body: string) => Promise<void>;
};
const providers: Sender = { sms: sendSms, email: (to, subject, body) => sendEmail(to, subject, body) };

const due = () =>
  or(
    eq(orderMessage.state, "pending"),
    and(
      eq(orderMessage.state, "failed"),
      lt(orderMessage.attempts, MAX_ATTEMPTS),
      sql`${orderMessage.lockedAt} < now() - interval '1 minute' * power(2, ${orderMessage.attempts})`,
    ),
    and(eq(orderMessage.state, "sending"), sql`${orderMessage.lockedAt} < now() - interval '10 minutes'`),
  );

/** Atomically claim and send due outbox messages using Postgres server clock (`now()`). */
export async function sendWaiting(db: DB, send: Sender = providers, limit = 25) {
  const waiting = await db.select({ id: orderMessage.id }).from(orderMessage).where(due()).orderBy(asc(orderMessage.createdAt)).limit(limit);
  let sent = 0;
  let failed = 0;
  for (const { id } of waiting) {
    const [m] = await db
      .update(orderMessage)
      .set({ state: "sending", lockedAt: sql`now()`, attempts: sql`${orderMessage.attempts} + 1` })
      .where(and(eq(orderMessage.id, id), due()))
      .returning();
    if (!m) continue;
    try {
      if (m.channel === "sms") await send.sms(m.to, m.body, m.vars);
      else await send.email(m.to, m.subject ?? "Hoshitha Boutique", m.body);
      await db.update(orderMessage).set({ state: "sent", sentAt: sql`now()`, lastError: null }).where(eq(orderMessage.id, m.id));
      sent++;
    } catch (e) {
      await db
        .update(orderMessage)
        .set({ state: "failed", lastError: (e instanceof Error ? e.message : String(e)).slice(0, 300) })
        .where(eq(orderMessage.id, m.id));
      failed++;
    }
  }
  return { sent, failed };
}

/** Operational snapshot of outbox queue health for monitoring and the admin overview. */
export async function notificationHealth(db: DB) {
  const [pending, sending, retrying, exhausted] = await Promise.all([
    db.select({ n: count() }).from(orderMessage).where(eq(orderMessage.state, "pending")),
    db.select({ n: count() }).from(orderMessage).where(eq(orderMessage.state, "sending")),
    db.select({ n: count() }).from(orderMessage).where(and(eq(orderMessage.state, "failed"), lt(orderMessage.attempts, MAX_ATTEMPTS))),
    db.select({ n: count() }).from(orderMessage).where(and(eq(orderMessage.state, "failed"), gte(orderMessage.attempts, MAX_ATTEMPTS))),
  ]);
  return {
    pending: pending[0]?.n ?? 0,
    sending: sending[0]?.n ?? 0,
    retrying: retrying[0]?.n ?? 0,
    exhausted: exhausted[0]?.n ?? 0,
  };
}

export async function messagesFor(db: DB, orderId: string) {
  const rows = await db.select().from(orderMessage).where(inArray(orderMessage.orderId, [orderId])).orderBy(asc(orderMessage.createdAt));
  return rows.map((m) => ({
    id: m.id,
    event: m.event,
    channel: m.channel,
    to: m.to,
    state: m.state,
    attempts: m.attempts,
    lastError: m.lastError,
    sentAt: m.sentAt?.toISOString() ?? null,
    createdAt: m.createdAt.toISOString(),
  }));
}
