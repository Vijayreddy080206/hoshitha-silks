import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import sharp from "sharp";
import { eq } from "drizzle-orm";
import type { DB } from "@/database";
import { auditLog, cartItem, product, user, wishlistItem } from "@/database/schema";
import { addedProducts, catalogueChanges, deleteProduct, findProduct, restoreProduct, saveProduct, slugify } from "@/backend/services/products";
import { seedCatalogue } from "@/database/seed";
import { placeOrder } from "@/backend/services/orders";
import { readPhoto, savePhoto } from "@/backend/storage/photos";
import { UserError } from "@/backend/result";
import type { Photo } from "@/shared/catalog";
import { customer, freshShop, key } from "./support/db";

/** Adding pieces in the back office: their words, photos and address, and buying them. */

let db: DB;
let close: () => Promise<void>;
const staffId = "test-staff";
let dir: string;

beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), "hb-uploads-"));
  process.env.UPLOADS_DIR = dir;
  process.env.SKIP_PHOTO_EXISTENCE_CHECK = "true";
});
afterAll(async () => {
  delete process.env.UPLOADS_DIR;
  delete process.env.SKIP_PHOTO_EXISTENCE_CHECK;
  await rm(dir, { recursive: true, force: true });
});
beforeEach(async () => {
  ({ db, close } = await freshShop());
  await db.insert(user).values({ id: staffId, name: "Staff", email: "staff@example.com", role: "admin" });
});
afterEach(async () => close());

const photo = (n = 1): Photo => {
  const id = `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
  return { src: `/uploads/${id}.webp`, thumb: `/uploads/${id}-sm.webp`, w: 1200, h: 1500 };
};
const piece = (over: Record<string, unknown> = {}) => ({
  name: "Mayil Neelam",
  category: "silk",
  weave: "kanchipuram",
  price: 18500,
  stock: 2,
  colour: "Peacock blue with a gold border",
  colourFamily: "blue",
  occasions: ["festive", "reception"],
  blurb: "Peacock-blue Kanchipuram silk with a gold border of small mayil motifs.",
  details: ["Pure mulberry silk", "6.3 m including blouse piece"],
  photos: [photo(1), photo(2)],
  ...over,
});

describe("adding a piece", () => {
  it("stores its words, photos, price and stock, and the shop can find it", async () => {
    const r = await saveProduct(db, staffId, piece());
    expect(r).toEqual({ slug: "mayil-neelam", created: true });
    const p = await findProduct(db, "mayil-neelam");
    expect(p).toMatchObject({ name: "Mayil Neelam", category: "silk", weave: "kanchipuram", price: 18500, stock: 2, added: true, hidden: false });
    expect(p?.photos).toHaveLength(2);
    expect(await addedProducts(db)).toHaveLength(1);
    // and staff can see who added it
    expect((await db.select().from(auditLog).where(eq(auditLog.action, "product.add"))).length).toBe(1);
  });

  it("gives every piece its own address, even with the same name as another", async () => {
    expect(slugify("Rani's Kanjivaram — Gold & Ruby!")).toBe("rani-s-kanjivaram-gold-ruby");
    await saveProduct(db, staffId, piece());
    expect((await saveProduct(db, staffId, piece())).slug).toBe("mayil-neelam-2");
    // a launch piece's name is taken too
    expect((await saveProduct(db, staffId, piece({ name: "Rajmahal Emerald" }))).slug).toBe("rajmahal-emerald-2");
  });

  it("offers lehenga sizes, and never sizes for a saree", async () => {
    const { slug } = await saveProduct(db, staffId, piece({ name: "Gulabi Lehenga", category: "lehenga", weave: "mysore", sizes: [] }));
    const p = await findProduct(db, slug);
    expect(p?.sizes).toContain("M");
    expect(p?.weave).toBeUndefined(); // a weave belongs to silk sarees
  });

  it("asks for what it needs: a photo, a price, a colour, an occasion", async () => {
    await expect(saveProduct(db, staffId, piece({ photos: [] }))).rejects.toThrow("at least one photo");
    await expect(saveProduct(db, staffId, piece({ price: undefined }))).rejects.toThrow();
    await expect(saveProduct(db, staffId, piece({ colourFamily: undefined }))).rejects.toThrow();
    await expect(saveProduct(db, staffId, piece({ occasions: [] }))).rejects.toThrow("occasion");
  });

  it("accepts only photos this site stored itself", async () => {
    const evil = { src: "/uploads/../../.env.local", thumb: "/uploads/x-sm.webp", w: 1, h: 1 };
    await expect(saveProduct(db, staffId, piece({ photos: [evil] }))).rejects.toThrow();
    await expect(saveProduct(db, staffId, piece({ photos: [{ ...photo(), src: "https://elsewhere.example/a.webp" }] }))).rejects.toThrow();
  });

  it("changes an added piece in place, keeping its address", async () => {
    const { slug } = await saveProduct(db, staffId, piece());
    await saveProduct(db, staffId, piece({ slug, name: "Mayil Neelam (new border)", price: 19900, photos: [photo(3)] }));
    const p = await findProduct(db, slug);
    expect(p).toMatchObject({ slug: "mayil-neelam", name: "Mayil Neelam (new border)", price: 19900 });
    expect(p?.photos?.[0].src).toBe(photo(3).src);
  });

  it("edits a launch piece: new words win, its photo stays until new ones are uploaded", async () => {
    await saveProduct(db, staffId, piece({ slug: "rajmahal-emerald", name: "Rajmahal Emerald", blurb: "Our own words for the emerald.", photos: [] }));
    let p = await findProduct(db, "rajmahal-emerald");
    expect(p).toMatchObject({ blurb: "Our own words for the emerald.", price: 18500, edited: true, image: "P1" });
    await saveProduct(db, staffId, piece({ slug: "rajmahal-emerald", name: "Rajmahal Emerald", photos: [photo(7)] }));
    p = await findProduct(db, "rajmahal-emerald");
    expect(p?.image).toBeUndefined();
    expect(p?.photos?.[0].src).toBe(photo(7).src);
    // the storefront hears about it
    expect((await catalogueChanges(db)).pieces.map((x) => x.slug)).toContain("rajmahal-emerald");
  });

  it("hides a switched-off piece from the shop but keeps it for old orders", async () => {
    const { slug } = await saveProduct(db, staffId, piece({ active: false }));
    expect((await findProduct(db, slug))?.hidden).toBe(true);
  });
});

describe("deleting a piece", () => {
  it("takes it out of the shop, bags and wishlists, keeps it for old orders, and can bring it back", async () => {
    const c = await customer(db);
    const [row] = await db.select().from(product).where(eq(product.slug, "kesari-cotton"));
    await db.insert(cartItem).values({ userId: c.buyer.id, productId: row.id, qty: 1 });
    await db.insert(wishlistItem).values({ userId: c.buyer.id, productId: row.id });
    await placeOrder(db, c.buyer, { lines: [{ slug: "kesari-cotton", qty: 1 }], addressId: c.addressId, idempotencyKey: key() });

    await deleteProduct(db, staffId, "kesari-cotton");
    expect(await findProduct(db, "kesari-cotton")).toBeNull();
    expect((await findProduct(db, "kesari-cotton", { includeDeleted: true }))?.name).toBe("Kesari Cotton");
    expect((await catalogueChanges(db)).gone).toEqual(["kesari-cotton"]);
    expect(await db.select().from(cartItem).where(eq(cartItem.productId, row.id))).toHaveLength(0);
    expect(await db.select().from(wishlistItem).where(eq(wishlistItem.productId, row.id))).toHaveLength(0);
    await expect(placeOrder(db, c.buyer, { lines: [{ slug: "kesari-cotton", qty: 1 }], addressId: c.addressId, idempotencyKey: key() })).rejects.toThrow("no longer available");

    // restarting the site does not bring a deleted launch piece back
    await seedCatalogue(db);
    expect(await findProduct(db, "kesari-cotton")).toBeNull();

    await restoreProduct(db, staffId, "kesari-cotton");
    expect((await findProduct(db, "kesari-cotton"))?.hidden).toBe(false);
    expect((await db.select().from(auditLog).where(eq(auditLog.entityId, "kesari-cotton"))).map((a) => a.action).sort()).toEqual(["product.delete", "product.restore"]);
  });

  it("deletes an added piece too", async () => {
    const { slug } = await saveProduct(db, staffId, piece());
    await deleteProduct(db, staffId, slug);
    expect(await addedProducts(db)).toHaveLength(0);
    await expect(deleteProduct(db, staffId, slug)).rejects.toBeInstanceOf(UserError);
  });
});

describe("buying an added piece", () => {
  it("works like any other piece: priced from the database, stock taken", async () => {
    const { slug } = await saveProduct(db, staffId, piece({ name: "Gulabi Lehenga", category: "lehenga", price: 52000, stock: 1, sizes: ["S", "M"] }));
    const c = await customer(db);
    await expect(placeOrder(db, c.buyer, { lines: [{ slug, qty: 1 }], addressId: c.addressId, idempotencyKey: key() })).rejects.toThrow("size");
    const r = await placeOrder(db, c.buyer, { lines: [{ slug, qty: 1, size: "M" }], addressId: c.addressId, idempotencyKey: key() });
    expect(r.total).toBe(52000_00);
    expect((await db.select().from(product).where(eq(product.slug, slug)))[0].stock).toBe(0);
  });

  it("cannot be bought once switched off", async () => {
    const { slug } = await saveProduct(db, staffId, piece({ active: false }));
    const c = await customer(db);
    await expect(placeOrder(db, c.buyer, { lines: [{ slug, qty: 1 }], addressId: c.addressId, idempotencyKey: key() })).rejects.toThrow("no longer available");
  });
});

describe("photo uploads", () => {
  it("turns a big phone photo into a large and a small WebP", async () => {
    const jpeg = await sharp({ create: { width: 3000, height: 4000, channels: 3, background: "#0c5a3c" } }).jpeg().toBuffer();
    const ph = await savePhoto(new Blob([new Uint8Array(jpeg)]));
    expect(ph.w).toBeLessThanOrEqual(1600);
    expect(ph.h).toBeLessThanOrEqual(2000);
    expect(ph.src).toMatch(/^\/uploads\/[a-f0-9-]{36}\.webp$/);
    const big = await readPhoto(ph.src.replace("/uploads/", ""));
    const small = await readPhoto(ph.thumb.replace("/uploads/", ""));
    expect((await sharp(big!).metadata()).format).toBe("webp");
    expect((await sharp(small!).metadata()).width).toBeLessThanOrEqual(640);
    expect(await readdir(dir)).toHaveLength(2);
  });

  it("refuses files that are not photos, and names that are not ours", async () => {
    await expect(savePhoto(new Blob(["not a picture"]))).rejects.toThrow("not a photo");
    expect(await readPhoto("../../.env.local")).toBeNull();
    expect(await readPhoto("00000000-0000-4000-8000-000000000999.webp")).toBeNull();
  });
});
