import "server-only";
import { z } from "zod";
import { INDIAN_STATES } from "@/shared/india";
import { normalizeIndianMobile } from "@/shared/phone";
import { COLOURS, OCCASIONS, WEAVES } from "@/shared/catalog";
import { ORDER_STATUSES } from "@/shared/orders";

/** Everything the browser sends is checked here before it touches the database. */

const text = (min: number, max: number, what: string) =>
  z
    .string()
    .trim()
    .min(min, { error: `Please enter ${what}.` })
    .max(max, { error: `${what[0].toUpperCase()}${what.slice(1)} is too long.` });

/** Escape SQL LIKE / ILIKE wildcards so user search terms match literally. */
export const escapeLike = (s: string) => s.replace(/[\\%_]/g, "\\$&");

/** Allow only HTTPS URLs without embedded credentials (blocks javascript:, data:, vbscript:, http://). */
export function isSafeHttpsUrl(raw: string): boolean {
  try {
    const u = new URL(raw);
    return u.protocol === "https:" && u.hostname.length > 0 && !u.username && !u.password;
  } catch {
    return false;
  }
}

export const orderNumberInput = z
  .string()
  .trim()
  .toUpperCase()
  .regex(/^[A-Z0-9-]{3,20}$/, { error: "Invalid order number." });

export const mobile = z.string().transform((v, ctx) => {
  const n = normalizeIndianMobile(v);
  if (!n) {
    ctx.addIssue({ code: "custom", message: "Please enter a 10-digit Indian mobile number." });
    return z.NEVER;
  }
  return n;
});

export const uuidId = z.uuid({ error: "Invalid identifier." });

export const addressInput = z.object({
  label: z.string().trim().max(20).default("Home"),
  fullName: text(2, 80, "the full name"),
  phone: mobile,
  line1: text(3, 120, "the house and street"),
  line2: z.string().trim().max(120).optional().nullable(),
  landmark: z.string().trim().max(80).optional().nullable(),
  city: text(2, 60, "the city"),
  state: z.enum(INDIAN_STATES, { error: "Please choose the state." }),
  pincode: z
    .string()
    .trim()
    .regex(/^[1-9][0-9]{5}$/, { error: "A PIN code has 6 digits and does not start with 0." }),
  isDefault: z.boolean().default(false),
});
export type AddressInput = z.infer<typeof addressInput>;

/** inches with up to one decimal (e.g. 34.5), stored as tenths */
const inches = z
  .number()
  .min(4, { error: "That measurement looks too small." })
  .max(70, { error: "That measurement looks too large." })
  .optional()
  .nullable();
export const measurementInput = z.object({
  label: z.string().trim().min(1).max(30).default("My blouse"),
  bust: inches,
  underBust: inches,
  waist: inches,
  shoulder: inches,
  blouseLength: inches,
  sleeveLength: inches,
  armhole: inches,
  frontNeck: inches,
  backNeck: inches,
  notes: z.string().trim().max(300).optional().nullable(),
  isDefault: z.boolean().default(false),
});
export type MeasurementInput = z.infer<typeof measurementInput>;

/** a piece's address (rajmahal-emerald); whether it exists is checked against the database */
const slug = z.string().regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/, { error: "Unknown piece." }).max(80);
export const bagLine = z.object({
  slug,
  qty: z.number().int().min(1).max(10),
  blouse: z.enum(["with", "without"]).optional(),
  stitching: z.boolean().optional(),
  size: z.string().max(30).optional(),
  giftWrap: z.boolean().default(false),
});
export const bagInput = z.array(bagLine).max(30);
export const wishlistInput = z.array(slug).max(100);

export const checkoutInput = z.object({
  lines: bagInput.min(1, { error: "Your bag is empty." }),
  addressId: z.uuid({ error: "Please choose where to deliver." }),
  measurementId: z.uuid().optional().nullable(),
  note: z.string().trim().max(500).optional().nullable(),
  idempotencyKey: z.string().min(8).max(80),
});

export const profileInput = z.object({ name: text(2, 60, "your name") });
export const emailPasswordInput = z.object({
  email: z.email({ error: "Please enter a valid email address." }).max(120).transform((e) => e.toLowerCase()),
  password: z.string().min(8, { error: "Use at least 8 characters." }).max(128),
});

/** a staff member moves an order on */
export const statusInput = z.object({
  number: z.string().min(3).max(20),
  status: z.enum(ORDER_STATUSES),
  note: z.string().trim().max(300).optional(),
  trackingUrl: z
    .string()
    .trim()
    .max(300)
    .refine((v) => v === "" || isSafeHttpsUrl(v), { error: "The tracking link must start with https://" })
    .optional(),
});

export const newsletterInput = z.object({
  email: z.email({ error: "Please enter a valid email address." }).max(120).transform((e) => e.toLowerCase()),
  /** a field real people never see or fill; bots usually do */
  company: z.string().max(200).optional(),
});

/* ───────────── a piece added in the back office ───────────── */

const ids = <T extends { id: string }>(list: T[]) => list.map((x) => x.id) as [T["id"], ...T["id"][]];
const UUID_RE = "[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}";
const SRC_RE = new RegExp(`^\\/uploads\\/(${UUID_RE})\\.webp$`);
const THUMB_RE = new RegExp(`^\\/uploads\\/(${UUID_RE})-sm\\.webp$`);
/** only photos this site stored itself, with matching canonical UUID for full and thumbnail */
const photo = z
  .object({
    src: z.string().regex(SRC_RE),
    thumb: z.string().regex(THUMB_RE),
    w: z.number().int().positive().max(20_000),
    h: z.number().int().positive().max(20_000),
  })
  .refine(
    (p) => {
      const a = p.src.match(SRC_RE)?.[1];
      const b = p.thumb.match(THUMB_RE)?.[1];
      return Boolean(a && b && a === b);
    },
    { error: "Photo and thumbnail must refer to the same upload." },
  );
const line = z.string().trim().min(1).max(120);

export const productInput = z.object({
  /** set when changing a piece that already exists */
  slug: slug.optional(),
  name: z.string().trim().min(2, { error: "Please give the piece a name." }).max(60, { error: "Keep the name under 60 letters." }),
  category: z.enum(["silk", "daily", "lehenga"], { error: "Choose silk saree, daily wear or lehenga." }),
  weave: z.enum(ids(WEAVES)).nullable().default(null),
  price: z
    .number({ error: "Please enter the price." })
    .int({ error: "Price in whole rupees, please." })
    .min(1, { error: "Please enter the price." })
    .max(10_00_000),
  stock: z.number({ error: "How many do you have?" }).int().min(0).max(10_000),
  colour: z.string().trim().max(120).default(""),
  colourFamily: z.enum(ids(COLOURS), { error: "Choose the main colour." }),
  occasions: z.array(z.enum(ids(OCCASIONS))).min(1, { error: "Choose at least one occasion." }).max(OCCASIONS.length),
  blurb: z.string().trim().min(10, { error: "Describe the piece in a sentence or two." }).max(600),
  details: z.array(line).max(12).default([]),
  sizes: z.array(z.string().trim().min(1).max(30)).max(12).default([]),
  photos: z.array(photo).max(8, { error: "Up to 8 photos per piece." }),
  active: z.boolean().default(true),
});
export type ProductInput = z.infer<typeof productInput>;

/** quick price/stock/on-sale update in the back office */
export const quickProductUpdateInput = z.object({
  slug,
  price: z.number().int().min(1, { error: "Price must be at least ₹1." }).max(1_000_000).optional(),
  stock: z.number().int().min(0).max(10_000).optional(),
  active: z.boolean().optional(),
});
