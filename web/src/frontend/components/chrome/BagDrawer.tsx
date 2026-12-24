"use client";

import Link from "next/link";
import { useEffect } from "react";
import { GIFT_WRAP_PRICE, SHIPPING, STITCHING_PRICE, lineKey, useShop, type BagLine } from "@/frontend/state/shop";
import { inr, kindLine, type Product } from "@/shared/catalog";
import { shippingFor } from "@/shared/pricing";
import { useT } from "@/frontend/i18n";
import { getLenis } from "@/frontend/providers/Providers";
import { useLiveCatalogue, useProductLookup } from "@/frontend/state/live";
import PieceImage from "@/frontend/components/product/PieceImage";

export function linePrice(
  b: Pick<BagLine, "slug" | "blouse" | "stitching" | "giftWrap">,
  live: Record<string, { price: number }> | null | undefined,
  find: (slug: string) => Product | undefined,
) {
  const p = find(b.slug);
  if (!p) return 0;
  const stitch = b.stitching && (b.blouse ?? "with") === "with";
  return (live?.[b.slug]?.price ?? p.price) + (stitch ? STITCHING_PRICE : 0) + (b.giftWrap ? GIFT_WRAP_PRICE : 0);
}

/** The bag: an ivory side room with the pieces laid out, the total, and the way to free shipping. */
export default function BagDrawer() {
  const t = useT();
  const { bag, bagOpen, setBagOpen, removeFromBag, setQty } = useShop();
  const live = useLiveCatalogue();
  const find = useProductLookup();

  useEffect(() => {
    const l = getLenis();
    if (bagOpen) l?.stop();
    else if (!document.documentElement.classList.contains("hb-locked")) l?.start();
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && setBagOpen(false);
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [bagOpen, setBagOpen]);

  const lines = bag.filter((b) => find(b.slug));
  const subtotal = lines.reduce((s, b) => s + linePrice(b, live, find) * b.qty, 0);
  const shipping = shippingFor(subtotal);
  const toFree = Math.max(0, SHIPPING.freeAbove - subtotal);

  return (
    <div className={`fixed inset-0 z-[88] ${bagOpen ? "" : "pointer-events-none"}`} aria-hidden={!bagOpen}>
      <div
        onClick={() => setBagOpen(false)}
        className={`absolute inset-0 bg-noir/55 backdrop-blur-[3px] transition-opacity duration-500 ${bagOpen ? "opacity-100" : "opacity-0"}`}
      />
      <aside
        role="dialog"
        aria-modal="true"
        aria-label={t("nav.bag")}
        className={`absolute inset-y-0 right-0 flex w-full max-w-[28rem] flex-col hb-paper text-ink transition-[translate,box-shadow] duration-700 ease-[var(--ease-silk)] ${bagOpen ? "translate-x-0 shadow-[-30px_0_80px_rgba(0,0,0,0.35)]" : "translate-x-full"}`}
      >
        <div className="flex items-center justify-between border-b border-ink/10 px-7 py-6">
          <h2 className="font-serif text-3xl font-light">
            {t("nav.bag")} <span className="text-lg text-ink/45">({lines.reduce((n, b) => n + b.qty, 0)})</span>
          </h2>
          <button onClick={() => setBagOpen(false)} className="hb-link-in text-[0.66rem] uppercase tracking-[0.3em] text-ink/60 hover:text-ink">
            {t("nav.close")}
          </button>
        </div>

        {subtotal > 0 && (
          <div className="px-7 pt-5 text-xs text-ink/70">
            {toFree > 0 ? (
              <>
                Add <span className="text-maroon">{inr(toFree)}</span> more for free shipping.
              </>
            ) : (
              <span className="text-maroon">Free shipping is yours.</span>
            )}
            <div className="mt-3 h-px bg-ink/10">
              <div className="h-px bg-gold-deep transition-all duration-700" style={{ width: `${Math.min(100, (subtotal / SHIPPING.freeAbove) * 100)}%` }} />
            </div>
          </div>
        )}

        <div className="flex-1 space-y-6 overflow-y-auto px-7 py-6" data-lenis-prevent>
          {lines.length === 0 && (
            <div className="py-20 text-center">
              <p className="font-serif text-2xl italic text-ink/55">Your bag is waiting for its first piece.</p>
              <Link href="/collection" onClick={() => setBagOpen(false)} className="hb-link mt-6 inline-block text-[0.7rem] uppercase tracking-[0.3em]">
                Enter the collection
              </Link>
            </div>
          )}
          {lines.map((b) => {
            const p = find(b.slug)!;
            const key = lineKey(b);
            const blouse = b.blouse ?? "with";
            return (
              <div key={key} className="flex gap-5">
                <PieceImage p={p} className="aspect-[4/5] w-[5.5rem] shrink-0 bg-mist" />
                <div className="flex flex-1 flex-col">
                  <div className="flex items-start justify-between gap-3">
                    <Link href={`/product/${p.slug}`} onClick={() => setBagOpen(false)} className="font-serif text-xl leading-tight hover:text-maroon">
                      {p.name}
                    </Link>
                    <button onClick={() => removeFromBag(key)} className="text-ink/35 transition hover:text-ruby" aria-label={`Remove ${p.name}`}>
                      ×
                    </button>
                  </div>
                  <span className="mt-1 text-[0.6rem] uppercase tracking-[0.25em] text-ink/45">{kindLine(p)}</span>
                  <span className="mt-1 text-[0.72rem] text-ink/55">
                    {b.size ? `${t("product.size")} ${b.size}` : blouse === "with" ? t("product.withBlouse") : t("product.withoutBlouse")}
                    {b.stitching && blouse === "with" && ` · ${t("product.stitching")}`}
                    {b.giftWrap && ` · ${t("product.gift")}`}
                  </span>
                  <div className="mt-auto flex items-center justify-between pt-3">
                    <div className="flex items-center gap-4 text-sm">
                      <button onClick={() => setQty(key, b.qty - 1)} className="text-ink/50 hover:text-ink" aria-label="Decrease">
                        −
                      </button>
                      {b.qty}
                      <button onClick={() => setQty(key, b.qty + 1)} className="text-ink/50 hover:text-ink" aria-label="Increase">
                        +
                      </button>
                    </div>
                    <span className="text-sm">{inr(linePrice(b, live, find) * b.qty)}</span>
                  </div>
                </div>
              </div>
            );
          })}
        </div>

        <div className="space-y-2 border-t border-ink/10 px-7 py-6 text-sm">
          <div className="flex justify-between text-ink/65">
            <span>Subtotal</span>
            <span>{inr(subtotal)}</span>
          </div>
          <div className="flex justify-between text-ink/65">
            <span>Shipping</span>
            <span>{shipping === 0 ? (subtotal ? "Free" : "—") : inr(shipping)}</span>
          </div>
          <div className="font-serif flex justify-between pt-2 text-2xl">
            <span>Total</span>
            <span>{inr(subtotal + shipping)}</span>
          </div>
          <p className="text-[0.7rem] text-ink/45">{t("product.cod")} · pay in cash or UPI on delivery</p>
          <Link
            href="/checkout"
            onClick={() => setBagOpen(false)}
            aria-disabled={!lines.length}
            tabIndex={!lines.length ? -1 : undefined}
            className={`mt-4 block w-full bg-noir py-4 text-center text-[0.7rem] uppercase tracking-[0.4em] text-ivory transition hover:bg-emerald ${lines.length ? "" : "pointer-events-none opacity-35"}`}
          >
            Checkout
          </Link>
          <p className="text-center text-[0.6rem] uppercase tracking-[0.3em] text-ink/40">Cash on delivery · no minimum</p>
        </div>
      </aside>
    </div>
  );
}
