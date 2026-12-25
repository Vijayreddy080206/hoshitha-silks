/**
 * The Hoshitha database (PostgreSQL, via Drizzle ORM).
 *
 * Conventions
 *  - Money is stored as whole paise in BIGINT (₹1 = 100 paise, mode: "number") — never floats
 *    and safe well beyond ₹2.14 crore.
 *  - Every table has created_at / updated_at with time zone.
 *  - An order keeps a snapshot of what was bought, at what price, sent where — so later
 *    edits to a product or an address never change history.
 *  - Check constraints guard the numbers (no negative stock, no negative money, no zero-qty lines).
 */
import { sql } from "drizzle-orm";
import {
  bigint,
  boolean,
  check,
  index,
  integer,
  jsonb,
  pgEnum,
  pgSequence,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
// relative, so drizzle-kit (which reads this file on its own) can find it
import { ORDER_STATUSES } from "../shared/orders";
import type { Photo } from "../shared/catalog";

const createdAt = () => timestamp("created_at", { withTimezone: true }).defaultNow().notNull();
const updatedAt = () =>
  timestamp("updated_at", { withTimezone: true })
    .defaultNow()
    .$onUpdate(() => new Date())
    .notNull();

/* ───────────────────────── sign-in (Better Auth) ───────────────────────── */

export const user = pgTable(
  "user",
  {
    id: text("id").primaryKey(),
    name: text("name").notNull(),
    email: text("email").notNull().unique(),
    emailVerified: boolean("email_verified").default(false).notNull(),
    image: text("image"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    phoneNumber: text("phone_number").unique(),
    phoneNumberVerified: boolean("phone_number_verified").default(false),
    role: text("role").default("customer"),
    banned: boolean("banned").default(false),
    banReason: text("ban_reason"),
    banExpires: timestamp("ban_expires", { withTimezone: true }),
  },
  (t) => [index("user_role_idx").on(t.role)],
);

export const session = pgTable(
  "session",
  {
    id: text("id").primaryKey(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    token: text("token").notNull().unique(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    ipAddress: text("ip_address"),
    userAgent: text("user_agent"),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    impersonatedBy: text("impersonated_by"),
  },
  (t) => [index("session_user_idx").on(t.userId)],
);

export const account = pgTable(
  "account",
  {
    id: text("id").primaryKey(),
    accountId: text("account_id").notNull(),
    providerId: text("provider_id").notNull(),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    accessToken: text("access_token"),
    refreshToken: text("refresh_token"),
    idToken: text("id_token"),
    accessTokenExpiresAt: timestamp("access_token_expires_at", { withTimezone: true }),
    refreshTokenExpiresAt: timestamp("refresh_token_expires_at", { withTimezone: true }),
    scope: text("scope"),
    password: text("password"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [index("account_user_idx").on(t.userId)],
);

export const verification = pgTable(
  "verification",
  {
    id: text("id").primaryKey(),
    identifier: text("identifier").notNull(),
    value: text("value").notNull(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [index("verification_identifier_idx").on(t.identifier)],
);

export const rateLimit = pgTable("rate_limit", {
  id: text("id").primaryKey(),
  key: text("key").notNull().unique(),
  count: integer("count").notNull(),
  lastRequest: bigint("last_request", { mode: "number" }).notNull(),
});

/* ───────────────────────── the customer ───────────────────────── */

export const address = pgTable(
  "address",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    label: text("label").default("Home").notNull(),
    fullName: text("full_name").notNull(),
    phone: text("phone").notNull(),
    line1: text("line1").notNull(),
    line2: text("line2"),
    landmark: text("landmark"),
    city: text("city").notNull(),
    state: text("state").notNull(),
    pincode: text("pincode").notNull(),
    isDefault: boolean("is_default").default(false).notNull(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    index("address_user_idx").on(t.userId),
    uniqueIndex("address_one_default_idx").on(t.userId).where(sql`${t.isDefault}`),
    check("address_pincode_chk", sql`${t.pincode} ~ '^[1-9][0-9]{5}$'`),
  ],
);

export const measurement = pgTable(
  "measurement",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    label: text("label").default("My blouse").notNull(),
    bust: integer("bust_tenths"),
    underBust: integer("under_bust_tenths"),
    waist: integer("waist_tenths"),
    shoulder: integer("shoulder_tenths"),
    blouseLength: integer("blouse_length_tenths"),
    sleeveLength: integer("sleeve_length_tenths"),
    armhole: integer("armhole_tenths"),
    frontNeck: integer("front_neck_tenths"),
    backNeck: integer("back_neck_tenths"),
    notes: text("notes"),
    isDefault: boolean("is_default").default(false).notNull(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    index("measurement_user_idx").on(t.userId),
    uniqueIndex("measurement_one_default_idx").on(t.userId).where(sql`${t.isDefault}`),
  ],
);

/* ───────────────────────── the catalogue ───────────────────────── */

export const categoryEnum = pgEnum("category", ["silk", "daily", "lehenga"]);

export const product = pgTable(
  "product",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    slug: text("slug").notNull().unique(),
    name: text("name").notNull(),
    category: categoryEnum("category").notNull(),
    pricePaise: bigint("price_paise", { mode: "number" }).notNull(),
    stock: integer("stock").default(0).notNull(),
    active: boolean("active").default(true).notNull(),
    sort: integer("sort").default(0).notNull(),
    added: boolean("added").default(false).notNull(),
    weave: text("weave"),
    colour: text("colour"),
    colourFamily: text("colour_family"),
    occasions: jsonb("occasions").$type<string[]>(),
    blurb: text("blurb"),
    details: jsonb("details").$type<string[]>(),
    sizes: jsonb("sizes").$type<string[]>(),
    photos: jsonb("photos").$type<Photo[]>(),
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    index("product_category_idx").on(t.category, t.active),
    index("product_added_idx").on(t.added, t.createdAt),
    check("product_price_chk", sql`${t.pricePaise} >= 0`),
    check("product_stock_chk", sql`${t.stock} >= 0`),
  ],
);

/* ───────────────────────── bag and wishlist ───────────────────────── */

export const cartItem = pgTable(
  "cart_item",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    productId: uuid("product_id")
      .notNull()
      .references(() => product.id, { onDelete: "cascade" }),
    qty: integer("qty").default(1).notNull(),
    options: jsonb("options").$type<LineOptions>().default({}).notNull(),
    optionsKey: text("options_key").default("").notNull(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    uniqueIndex("cart_item_line_idx").on(t.userId, t.productId, t.optionsKey),
    check("cart_item_qty_chk", sql`${t.qty} between 1 and 10`),
  ],
);

export const wishlistItem = pgTable(
  "wishlist_item",
  {
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    productId: uuid("product_id")
      .notNull()
      .references(() => product.id, { onDelete: "cascade" }),
    createdAt: createdAt(),
  },
  (t) => [primaryKey({ columns: [t.userId, t.productId] })],
);

/* ───────────────────────── orders ───────────────────────── */

export const orderStatusEnum = pgEnum("order_status", ORDER_STATUSES);
export const paymentMethodEnum = pgEnum("payment_method", ["cod", "online"]);
export const paymentStatusEnum = pgEnum("payment_status", ["pending", "paid", "refunded", "failed"]);

export const orderNumberSeq = pgSequence("order_number_seq", { startWith: 10001 });

export type LineOptions = { blouse?: "with" | "without"; stitching?: boolean; size?: string; giftWrap?: boolean };
export type AddressSnapshot = { fullName: string; phone: string; line1: string; line2?: string | null; landmark?: string | null; city: string; state: string; pincode: string };
export type MeasurementSnapshot = Record<string, number | string | null>;

export const order = pgTable(
  "order",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    number: text("number").notNull().unique(),
    userId: text("user_id").references(() => user.id, { onDelete: "set null" }),
    status: orderStatusEnum("status").default("placed").notNull(),
    paymentMethod: paymentMethodEnum("payment_method").default("cod").notNull(),
    paymentStatus: paymentStatusEnum("payment_status").default("pending").notNull(),
    subtotalPaise: bigint("subtotal_paise", { mode: "number" }).notNull(),
    extrasPaise: bigint("extras_paise", { mode: "number" }).default(0).notNull(),
    shippingPaise: bigint("shipping_paise", { mode: "number" }).default(0).notNull(),
    totalPaise: bigint("total_paise", { mode: "number" }).notNull(),
    contactEmail: text("contact_email"),
    contactPhone: text("contact_phone").notNull(),
    shipTo: jsonb("ship_to").$type<AddressSnapshot>().notNull(),
    note: text("note"),
    idempotencyKey: text("idempotency_key").notNull(),
    trackingUrl: text("tracking_url"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    index("order_user_idx").on(t.userId, t.createdAt),
    index("order_status_idx").on(t.status, t.createdAt),
    index("order_created_idx").on(t.createdAt),
    uniqueIndex("order_idempotency_idx").on(t.userId, t.idempotencyKey),
    check("order_subtotal_chk", sql`${t.subtotalPaise} >= 0`),
    check("order_extras_chk", sql`${t.extrasPaise} >= 0`),
    check("order_shipping_chk", sql`${t.shippingPaise} >= 0`),
    check("order_total_nonneg_chk", sql`${t.totalPaise} >= 0`),
    check("order_total_chk", sql`${t.totalPaise} = ${t.subtotalPaise} + ${t.extrasPaise} + ${t.shippingPaise}`),
  ],
);

export const orderItem = pgTable(
  "order_item",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    orderId: uuid("order_id")
      .notNull()
      .references(() => order.id, { onDelete: "cascade" }),
    productId: uuid("product_id").references(() => product.id, { onDelete: "set null" }),
    slug: text("slug").notNull(),
    name: text("name").notNull(),
    unitPricePaise: bigint("unit_price_paise", { mode: "number" }).notNull(),
    extrasPaise: bigint("extras_paise", { mode: "number" }).default(0).notNull(),
    qty: integer("qty").notNull(),
    options: jsonb("options").$type<LineOptions>().default({}).notNull(),
    measurements: jsonb("measurements").$type<MeasurementSnapshot>(),
  },
  (t) => [
    index("order_item_order_idx").on(t.orderId),
    index("order_item_product_idx").on(t.productId),
    check("order_item_qty_chk", sql`${t.qty} >= 1`),
    check("order_item_unit_price_chk", sql`${t.unitPricePaise} >= 0`),
    check("order_item_extras_chk", sql`${t.extrasPaise} >= 0`),
  ],
);

export const orderEvent = pgTable(
  "order_event",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    orderId: uuid("order_id")
      .notNull()
      .references(() => order.id, { onDelete: "cascade" }),
    status: orderStatusEnum("status"),
    note: text("note"),
    actorId: text("actor_id").references(() => user.id, { onDelete: "set null" }),
    createdAt: createdAt(),
  },
  (t) => [index("order_event_order_idx").on(t.orderId, t.createdAt)],
);

/* ───────────────────────── messages to customers ───────────────────────── */

export const messageChannelEnum = pgEnum("message_channel", ["sms", "email"]);
export const messageStateEnum = pgEnum("message_state", ["pending", "sending", "sent", "failed"]);

export const orderMessage = pgTable(
  "order_message",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    orderId: uuid("order_id")
      .notNull()
      .references(() => order.id, { onDelete: "cascade" }),
    event: orderStatusEnum("event").notNull(),
    channel: messageChannelEnum("channel").notNull(),
    to: text("to").notNull(),
    subject: text("subject"),
    body: text("body").notNull(),
    vars: jsonb("vars").$type<Record<string, string>>().default({}).notNull(),
    state: messageStateEnum("state").default("pending").notNull(),
    attempts: integer("attempts").default(0).notNull(),
    lastError: text("last_error"),
    lockedAt: timestamp("locked_at", { withTimezone: true }),
    sentAt: timestamp("sent_at", { withTimezone: true }),
    createdAt: createdAt(),
  },
  (t) => [
    uniqueIndex("order_message_once_idx").on(t.orderId, t.event, t.channel),
    index("order_message_due_idx").on(t.state, t.createdAt),
    index("order_message_retry_idx").on(t.state, t.lockedAt, t.attempts),
  ],
);

/* ───────────────────────── webhooks & coupons ───────────────────────── */

export const webhookEvent = pgTable(
  "webhook_event",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    provider: text("provider").notNull(),
    eventId: text("event_id").notNull(),
    eventType: text("event_type").notNull(),
    payload: jsonb("payload").$type<Record<string, unknown>>().notNull(),
    processedAt: timestamp("processed_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [uniqueIndex("webhook_provider_event_idx").on(t.provider, t.eventId)],
);

export const couponKindEnum = pgEnum("coupon_kind", ["percent", "flat"]);

export const coupon = pgTable(
  "coupon",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    code: text("code").notNull().unique(),
    kind: couponKindEnum("kind").notNull(),
    value: integer("value").notNull(),
    minOrderPaise: bigint("min_order_paise", { mode: "number" }).default(0).notNull(),
    maxDiscountPaise: bigint("max_discount_paise", { mode: "number" }),
    maxUses: integer("max_uses"),
    usedCount: integer("used_count").default(0).notNull(),
    expiresAt: timestamp("expires_at", { withTimezone: true }),
    active: boolean("active").default(true).notNull(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    check("coupon_value_chk", sql`${t.value} > 0`),
    check("coupon_min_order_chk", sql`${t.minOrderPaise} >= 0`),
    check("coupon_used_chk", sql`${t.usedCount} >= 0`),
  ],
);

/* ───────────────────────── audit & newsletter ───────────────────────── */

export const auditLog = pgTable(
  "audit_log",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    actorId: text("actor_id").references(() => user.id, { onDelete: "set null" }),
    action: text("action").notNull(),
    entity: text("entity").notNull(),
    entityId: text("entity_id"),
    data: jsonb("data"),
    createdAt: createdAt(),
  },
  (t) => [
    index("audit_log_entity_idx").on(t.entity, t.entityId),
    index("audit_log_created_idx").on(t.createdAt),
  ],
);

/** The newsletter list (the footer form). Unsubscribing keeps `unsubscribedAt` set; re-subscribing clears it. */
export const newsletterSubscriber = pgTable("newsletter_subscriber", {
  id: uuid("id").defaultRandom().primaryKey(),
  email: text("email").notNull().unique(),
  source: text("source").default("footer").notNull(),
  createdAt: createdAt(),
  unsubscribedAt: timestamp("unsubscribed_at", { withTimezone: true }),
});
