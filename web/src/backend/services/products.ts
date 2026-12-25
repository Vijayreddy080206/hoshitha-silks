import "server-only";
import { and, desc, eq, isNotNull, isNull, ne, or } from "drizzle-orm";
import type { DB } from "@/database";
import { auditLog, cartItem, product, wishlistItem } from "@/database/schema";
import { LEHENGA_SIZES, productBySlug, type AssetId, type ColourFamily, type Occasion, type Product, type WeaveId } from "@/shared/catalog";
import { UserError } from "@/backend/result";
import { productInput } from "@/backend/validation";
import { photoExists } from "@/backend/storage/photos";

type Row = typeof product.$inferSelect;

const hasOwnWords = (r: Row) => r.added || r.blurb !== null;

function isSlugUniqueViolation(err: unknown): boolean {
  const e = err as { code?: string; cause?: { code?: string } } | null;
  return (e?.code ?? e?.cause?.code) === "23505";
}

export function toProduct(r: Row, built = productBySlug(r.slug)): Product {
  const base: Product = built ?? {
    slug: r.slug,
    name: r.name,
    category: r.category,
    price: 0,
    colour: "",
    colourFamily: "gold",
    occasions: [],
    blurb: "",
    details: [],
    stock: 0,
  };
  const own = hasOwnWords(r);
  const photos = r.photos?.length ? r.photos : undefined;
  return {
    ...base,
    name: r.name,
    price: Number(r.pricePaise) / 100,
    stock: r.stock,
    ...(own && {
      category: r.category,
      weave: r.category === "silk" ? ((r.weave as WeaveId | null) ?? undefined) : undefined,
      colour: r.colour ?? "",
      colourFamily: (r.colourFamily as ColourFamily | null) ?? base.colourFamily,
      occasions: (r.occasions ?? []) as Occasion[],
      blurb: r.blurb ?? "",
      details: r.details ?? [],
    }),
    sizes: (own ? r.category : base.category) === "lehenga" ? (own && r.sizes?.length ? r.sizes : (base.sizes ?? LEHENGA_SIZES)) : undefined,
    photos: photos ?? base.photos,
    image: photos ? undefined : base.image,
    added: r.added || undefined,
    edited: (!r.added && own) || undefined,
    hidden: !r.active || !!r.deletedAt,
  };
}

export async function catalogueChanges(db: DB) {
  const rows = await db
    .select()
    .from(product)
    .where(or(eq(product.added, true), isNotNull(product.blurb), isNotNull(product.deletedAt)))
    .orderBy(desc(product.createdAt));
  return {
    pieces: rows.filter((r) => !r.deletedAt).map((r) => toProduct(r)),
    gone: rows.filter((r) => r.deletedAt).map((r) => r.slug),
  };
}

export async function addedProducts(db: DB): Promise<Product[]> {
  const rows = await db.select().from(product).where(and(eq(product.added, true), isNull(product.deletedAt))).orderBy(desc(product.createdAt));
  return rows.map((r) => toProduct(r));
}

export async function findProduct(db: DB, slug: string, opts: { includeDeleted?: boolean } = {}): Promise<Product | null> {
  const [r] = await db.select().from(product).where(eq(product.slug, slug)).limit(1);
  if (!r) return productBySlug(slug) ?? null;
  if (r.deletedAt && !opts.includeDeleted) return null;
  if (!r.added && !productBySlug(slug)) return null;
  return toProduct(r);
}

export function slugify(name: string) {
  return (
    name
      .normalize("NFKD")
      .replace(/[\u0300-\u036f]/g, "")
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 60)
      .replace(/-+$/g, "") || "piece"
  );
}

/** Verify uploaded photo references actually exist on disk before linking them to a product. */
async function assertPhotosExist(photos: { src: string; thumb: string }[]) {
  if (process.env.SKIP_PHOTO_EXISTENCE_CHECK === "true") return;
  for (const ph of photos) {
    const [okSrc, okThumb] = await Promise.all([photoExists(ph.src), photoExists(ph.thumb)]);
    if (!okSrc || !okThumb) {
      throw new UserError("One of the uploaded photos could not be found. Please upload it again.", "photos");
    }
  }
}

/**
 * Add a new piece or edit an existing one. Slug creation is concurrency-safe via unique
 * constraint retry (no full-table scan or race condition).
 */
export async function saveProduct(db: DB, staffId: string, input: unknown) {
  const d = productInput.parse(input);
  await assertPhotosExist(d.photos);

  const values = {
    name: d.name,
    category: d.category,
    weave: d.category === "silk" ? d.weave : null,
    pricePaise: d.price * 100,
    stock: d.stock,
    active: d.active,
    colour: d.colour,
    colourFamily: d.colourFamily,
    occasions: d.occasions,
    blurb: d.blurb,
    details: d.details,
    sizes: d.category === "lehenga" ? (d.sizes.length ? d.sizes : LEHENGA_SIZES) : [],
    photos: d.photos,
  };

  if (d.slug) {
    const slugToUpdate = d.slug;
    await db.transaction(async (tx) => {
      const [before] = await tx.select().from(product).where(eq(product.slug, slugToUpdate)).limit(1).for("update");
      if (!before || before.deletedAt) throw new UserError("That piece no longer exists.");
      if (before.added && !d.photos.length) throw new UserError("Please add at least one photo.", "photos");
      const updated = await tx
        .update(product)
        .set(values)
        .where(and(eq(product.id, before.id), isNull(product.deletedAt)))
        .returning({ id: product.id });
      if (!updated.length) throw new UserError("That piece no longer exists.");
      await tx.insert(auditLog).values({
        actorId: staffId,
        action: "product.edit",
        entity: "product",
        entityId: slugToUpdate,
        data: { name: d.name, price: d.price, stock: d.stock, active: d.active, photos: d.photos.length },
      });
    });
    return { slug: slugToUpdate, created: false };
  }

  if (!d.photos.length) throw new UserError("Please add at least one photo.", "photos");

  const base = slugify(d.name);
  const [last] = await db.select({ sort: product.sort }).from(product).where(ne(product.slug, "")).orderBy(desc(product.sort)).limit(1);
  const nextSort = (last?.sort ?? 0) + 1;

  for (let attempt = 1; attempt <= 25; attempt++) {
    const candidate = attempt === 1 ? base : `${base}-${attempt}`;
    if (productBySlug(candidate)) continue;
    try {
      await db.transaction(async (tx) => {
        await tx.insert(product).values({ ...values, slug: candidate, added: true, sort: nextSort });
        await tx.insert(auditLog).values({
          actorId: staffId,
          action: "product.add",
          entity: "product",
          entityId: candidate,
          data: { name: d.name, price: d.price, stock: d.stock, category: d.category },
        });
      });
      return { slug: candidate, created: true };
    } catch (err) {
      if (isSlugUniqueViolation(err)) continue;
      throw err;
    }
  }
  throw new UserError("Could not generate a unique web address for this piece. Please try a slightly different name.");
}

export async function productForEditing(db: DB, slug: string) {
  const [r] = await db.select().from(product).where(eq(product.slug, slug)).limit(1);
  if (!r || r.deletedAt) throw new UserError("That piece no longer exists.");
  const p = toProduct(r);
  return {
    ...p,
    active: r.active,
    sizes: p.sizes ?? [],
    photos: r.photos ?? [],
    launchImage: (r.photos?.length ? null : (productBySlug(slug)?.image ?? null)) as AssetId | null,
    added: r.added,
  };
}

export async function deleteProduct(db: DB, staffId: string, slug: string) {
  await db.transaction(async (tx) => {
    const [r] = await tx.select().from(product).where(eq(product.slug, slug)).limit(1).for("update");
    if (!r || r.deletedAt) throw new UserError("That piece is already deleted.");
    await tx.update(product).set({ deletedAt: new Date(), active: false }).where(eq(product.id, r.id));
    await tx.delete(cartItem).where(eq(cartItem.productId, r.id));
    await tx.delete(wishlistItem).where(eq(wishlistItem.productId, r.id));
    await tx.insert(auditLog).values({ actorId: staffId, action: "product.delete", entity: "product", entityId: slug, data: { name: r.name } });
  });
}

export async function restoreProduct(db: DB, staffId: string, slug: string) {
  await db.transaction(async (tx) => {
    const [r] = await tx.select().from(product).where(eq(product.slug, slug)).limit(1).for("update");
    if (!r?.deletedAt) throw new UserError("That piece is not deleted.");
    await tx.update(product).set({ deletedAt: null, active: true }).where(eq(product.id, r.id));
    await tx.insert(auditLog).values({ actorId: staffId, action: "product.restore", entity: "product", entityId: slug, data: { name: r.name } });
  });
}
