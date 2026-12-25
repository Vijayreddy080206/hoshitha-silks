import { connection } from "next/server";
import { asc, isNull } from "drizzle-orm";
import { getDb } from "@/database";
import { product } from "@/database/schema";
import { catalogueChanges } from "@/backend/services/products";

/**
 * The shop's live catalogue: today's price, stock and on-sale for non-deleted pieces,
 * as the back office set them; added/edited pieces (words and photos); and the addresses
 * of deleted pieces so the storefront removes them immediately.
 */
export async function GET() {
  await connection();
  const db = await getDb();
  const [rows, changes] = await Promise.all([
    db
      .select({
        slug: product.slug,
        pricePaise: product.pricePaise,
        stock: product.stock,
        active: product.active,
      })
      .from(product)
      .where(isNull(product.deletedAt))
      .orderBy(asc(product.sort)),
    catalogueChanges(db),
  ]);
  return Response.json(
    {
      live: Object.fromEntries(
        rows.map((r) => [r.slug, { price: r.pricePaise / 100, stock: r.stock, active: r.active }]),
      ),
      ...changes,
    },
    { headers: { "cache-control": "private, no-store" } },
  );
}
