"use client";

import Link from "next/link";
import { inr, kindLine, type Product } from "@/shared/catalog";
import { useShop } from "@/frontend/state/shop";
import { useCurtain } from "@/frontend/components/chrome/Curtain";
import { useLivePiece } from "@/frontend/state/live";
import PieceImage from "@/frontend/components/product/PieceImage";

/**
 * A piece in a room of the palace: uses semantic <Link> navigation, respects server-provided
 * stock/hidden state before /api/catalog finishes loading, and overlays the wishlist toggle.
 */
export default function ProductTile({ product, showPrice = true, tone = "dark" }: { product: Product; showPrice?: boolean; tone?: "dark" | "light" }) {
  const dark = tone === "dark";
  const go = useCurtain((s) => s.go);
  const wish = useShop((s) => s.wishlist.includes(product.slug));
  const toggleWish = useShop((s) => s.toggleWish);
  const href = `/product/${product.slug}`;
  const live = useLivePiece(product.slug);
  const effectiveStock = live.known ? live.stock : product.stock;
  const effectiveActive = live.known ? live.active : !product.hidden;
  const effectivePrice = live.known ? live.price : product.price;
  const soldOut = !effectiveActive || effectiveStock < 1;

  const onNav = (e: React.MouseEvent) => {
    if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return;
    e.preventDefault();
    go(href);
  };

  return (
    <article className="group relative">
      <Link
        href={href}
        onClick={onNav}
        className={`relative block aspect-[4/5] cursor-pointer overflow-hidden bg-[#e7e3dc] outline outline-1 outline-offset-[7px] transition-[outline-color] duration-700 ${dark ? "outline-gold/0 group-hover:outline-gold/45" : "outline-ink/0 group-hover:outline-ink/25"}`}
        aria-label={`${product.name}${showPrice ? `, ${inr(effectivePrice)}` : ""}${soldOut ? ", sold out" : ""}`}
        data-cursor
      >
        <div className="absolute inset-0 transition-transform duration-[1.4s] ease-[var(--ease-silk)] group-hover:scale-[1.06]">
          <PieceImage p={product} className="absolute inset-0" />
        </div>
        {soldOut ? (
          <span className="absolute left-3 top-3 bg-noir/85 px-2.5 py-1 text-[0.6rem] uppercase tracking-[0.25em] text-ivory">Sold out</span>
        ) : (
          effectiveStock <= 1 && <span className="absolute left-3 top-3 bg-pearl/90 px-2.5 py-1 text-[0.6rem] uppercase tracking-[0.25em] text-maroon">One of one</span>
        )}
      </Link>
      <button
        type="button"
        onClick={() => toggleWish(product.slug)}
        aria-pressed={wish}
        aria-label={wish ? "Remove from wishlist" : "Save to wishlist"}
        className={`absolute right-3 top-3 grid h-9 w-9 place-items-center rounded-full bg-pearl/85 backdrop-blur transition ${wish ? "text-ruby" : "text-ink/60 opacity-0 hover:text-ink group-hover:opacity-100 focus:opacity-100 [@media(hover:none)]:opacity-100"}`}
      >
        <svg viewBox="0 0 24 24" className="h-4 w-4" fill={wish ? "currentColor" : "none"} stroke="currentColor" strokeWidth={1.3}>
          <path d="M12 20s-7-4.4-7-10a4 4 0 0 1 7-2.6A4 4 0 0 1 19 10c0 5.6-7 10-7 10z" />
        </svg>
      </button>
      <div className={`mt-4 flex flex-col gap-1.5 sm:mt-5 sm:flex-row sm:items-start sm:justify-between sm:gap-3 ${dark ? "text-ivory" : "text-ink"}`}>
        <div>
          <h3 className="font-serif text-[1.12rem] leading-tight sm:text-[1.35rem]">
            <Link href={href} onClick={onNav} className="hb-link-in text-left">
              {product.name}
            </Link>
          </h3>
          <p className={`mt-1 text-[0.6rem] uppercase tracking-[0.26em] ${dark ? "text-ivory/50" : "text-ink/50"}`}>{kindLine(product)}</p>
        </div>
        {showPrice && <p className={`shrink-0 text-sm sm:pt-1 ${dark ? "text-gold-light" : "text-ink/80"}`}>{inr(effectivePrice)}</p>}
      </div>
    </article>
  );
}
