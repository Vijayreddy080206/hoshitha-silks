"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import gsap from "gsap";
import Media from "@/frontend/components/media/Media";
import ProductTile from "@/frontend/components/product/ProductTile";
import type { AssetId } from "@/shared/assets";
import { CARE, ROOM, categoryById, inr, isSaree, kindLine, weaveById, type Product } from "@/shared/catalog";
import { GIFT_WRAP_PRICE, STITCHING_PRICE, useShop } from "@/frontend/state/shop";
import { useT } from "@/frontend/i18n";
import { whatsappLink } from "@/shared/site";
import { useCurtain } from "@/frontend/components/chrome/Curtain";
import { useLivePiece, useShopPieces } from "@/frontend/state/live";
import { describePincodeServiceability } from "@/shared/india";
import PieceImage from "@/frontend/components/product/PieceImage";

function Option({ on, onClick, children }: { on: boolean; onClick: () => void; children: React.ReactNode }) {
  return (
    <button
      onClick={onClick}
      aria-pressed={on}
      className={`border px-4 py-2.5 text-[0.72rem] tracking-[0.06em] transition-colors duration-300 ${on ? "border-gold-light bg-gold-light text-noir" : "border-ivory/25 text-ivory/80 hover:border-gold-light/70 hover:text-ivory"}`}
    >
      {children}
    </button>
  );
}

function Fold({ title, children, open: initial = false }: { title: string; children: React.ReactNode; open?: boolean }) {
  const [open, setOpen] = useState(initial);
  return (
    <div className="border-t border-ivory/12">
      <button onClick={() => setOpen((o) => !o)} className="flex w-full items-center justify-between py-5 text-left" aria-expanded={open}>
        <span className="text-[0.66rem] uppercase tracking-[0.3em] text-ivory/85">{title}</span>
        <span className={`text-lg font-light text-gold-light/80 transition-transform duration-500 ${open ? "rotate-45" : ""}`}>+</span>
      </button>
      <div className={`grid transition-[grid-template-rows] duration-500 ease-[var(--ease-silk)] ${open ? "grid-rows-[1fr]" : "grid-rows-[0fr]"}`}>
        <div className="overflow-hidden">
          <div className="pb-6 text-sm leading-relaxed text-ivory/65">{children}</div>
        </div>
      </div>
    </div>
  );
}

/** The photo hangs like the silk itself: it unrolls from the top, and a hand-lens follows the cursor across the weave. */
function Gallery({ p, film }: { p: Product; film: AssetId }) {
  const frame = useRef<HTMLDivElement>(null);
  const inner = useRef<HTMLDivElement>(null);
  const [lens, setLens] = useState(false);
  // an added piece may have several photographs; the little ones beneath choose which hangs
  const [at, setAt] = useState(0);
  const photos = p.photos ?? [];
  const name = p.name;
  useEffect(() => {
    if (!frame.current || !inner.current) return;
    const tl = gsap.timeline({ delay: 0.25 });
    tl.fromTo(frame.current, { clipPath: "inset(0 0 100% 0)" }, { clipPath: "inset(0 0 0% 0)", duration: 1.7, ease: "expo.inOut" });
    tl.fromTo(inner.current, { scale: 1.25, yPercent: -6 }, { scale: 1, yPercent: 0, duration: 2.2, ease: "expo.out" }, 0.2);
    return () => {
      tl.kill();
    };
  }, [p.slug]);
  const move = (e: React.PointerEvent<HTMLDivElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    if (inner.current) inner.current.style.transformOrigin = `${((e.clientX - r.left) / r.width) * 100}% ${((e.clientY - r.top) / r.height) * 100}%`;
  };
  return (
    <div className="space-y-5 md:space-y-6">
      {/* the photograph, mounted like a painting: a fine gold line around a warm grey mat */}
      <div className="border border-gold/30 p-2.5 md:p-3.5">
      <div
        ref={frame}
        className={`relative aspect-[4/5] overflow-hidden bg-[#e7e3dc] ${lens ? "cursor-zoom-out" : "cursor-zoom-in"}`}
        onClick={() => setLens((l) => !l)}
        onPointerMove={move}
        onPointerLeave={() => setLens(false)}
        role="button"
        aria-label={`Look closer at ${name}`}
      >
        <div ref={inner} className={`absolute inset-0 transition-[scale] duration-700 ease-[var(--ease-silk)] ${lens ? "scale-[2.1]" : ""}`}>
          <PieceImage p={p} index={at} large priority className="absolute inset-0" />
        </div>
        <span className="pointer-events-none absolute bottom-4 left-4 bg-pearl/85 px-3 py-1.5 text-[0.6rem] uppercase tracking-[0.3em] text-ink/70 backdrop-blur">
          {lens ? "Move to look closer" : "Tap to look closer"}
        </span>
      </div>
      </div>
      {photos.length > 1 && (
        <div className="flex flex-wrap gap-3" role="group" aria-label="More photographs">
          {photos.map((ph, k) => (
            <button
              key={ph.src}
              onClick={() => setAt(k)}
              aria-pressed={at === k}
              aria-label={`Photograph ${k + 1} of ${photos.length}`}
              className={`relative h-24 w-[4.8rem] overflow-hidden border transition-colors ${at === k ? "border-gold-light" : "border-ivory/15 hover:border-gold/60"}`}
            >
              <PieceImage p={p} index={k} className="absolute inset-0" />
            </button>
          ))}
        </div>
      )}
      <div className="relative aspect-[4/5] overflow-hidden bg-noir md:aspect-[16/11]">
        <Media id={film} className="absolute inset-0" align="top-left" />
        <div className="pointer-events-none absolute inset-0 bg-[linear-gradient(180deg,transparent_55%,rgba(11,9,7,0.7))]" />
        <span className="font-serif absolute bottom-5 left-6 text-2xl italic text-ivory/90">In the palace</span>
      </div>
    </div>
  );
}

export default function ProductView({ product: p }: { product: Product }) {
  const slug = p.slug;
  const pieces = useShopPieces();
  const c = categoryById(p.category);
  const t = useT();
  const release = useCurtain((s) => s.release);
  const { addToBag, toggleWish } = useShop();
  const wished = useShop((s) => s.wishlist.includes(slug));
  const saree = isSaree(p);
  const [blouse, setBlouse] = useState<"with" | "without">("with");
  const [stitching, setStitching] = useState(false);
  const [size, setSize] = useState<string | null>(null);
  const [gift, setGift] = useState(false);
  const [pin, setPin] = useState("");
  const [needSize, setNeedSize] = useState(false);

  useEffect(() => {
    release();
    window.scrollTo(0, 0);
  }, [release, slug]);

  // today's price and stock, falling back to server-rendered piece data until /api/catalog resolves
  const live = useLivePiece(slug);
  const effectiveStock = live.known ? live.stock : p.stock;
  const effectiveActive = live.known ? live.active : !p.hidden;
  const effectivePrice = live.known ? live.price : p.price;
  const soldOut = !effectiveActive || effectiveStock < 1;
  const activeStitching = saree && blouse === "with" && stitching;
  const total = effectivePrice + (activeStitching ? STITCHING_PRICE : 0) + (gift ? GIFT_WRAP_PRICE : 0);
  const pinInfo = describePincodeServiceability(pin);
  const film: AssetId = p.category === "lehenga" ? "V2" : p.category === "daily" ? "K2" : "V1";
  const also = [...pieces.filter((x) => x.slug !== slug && x.category === p.category), ...pieces.filter((x) => x.category !== p.category)].slice(0, 4);

  const add = () => {
    if (!saree && !size) {
      setNeedSize(true);
      return;
    }
    addToBag(saree ? { slug, blouse, stitching: activeStitching, giftWrap: gift } : { slug, size: size!, giftWrap: gift });
  };

  return (
    <main className={`hb-room hb-room-${ROOM[p.category]} relative`} data-tone="dark">
      <div className="px-4 pb-24 pt-24 md:px-[5vw] md:pt-32">
        <nav className="mb-8 flex flex-wrap items-center gap-2 text-[0.62rem] uppercase tracking-[0.25em] text-ivory/45" aria-label="Breadcrumb">
          <Link href="/collection" className="hb-link-in hover:text-ivory">
            Collection
          </Link>
          <span className="text-gold/60">/</span>
          <Link href={`/collection?category=${p.category}`} className="hb-link-in hover:text-ivory">
            {c.plural}
          </Link>
          <span className="text-gold/60">/</span>
          <span className="text-ivory/75">{p.name}</span>
        </nav>

        <div className="grid gap-10 lg:grid-cols-[1.25fr_1fr] lg:gap-[5vw]">
          <Gallery p={p} film={film} />

          <div className="lg:sticky lg:top-28 lg:self-start">
            <p className="text-[0.62rem] uppercase tracking-[0.35em] text-gold-light">{kindLine(p)}</p>
            <h1 className="font-royal mt-4 text-[clamp(2.4rem,4.2vw,4.2rem)] uppercase italic leading-[0.95] text-ivory">{p.name}</h1>
            <div className="mt-6 flex items-center gap-4">
              <p className="text-xl text-gold-light">{inr(total)}</p>
              {soldOut ? (
                <p className="border-l border-ivory/20 pl-4 text-[0.6rem] uppercase tracking-[0.28em] text-[#f2a7ae]">Sold out</p>
              ) : (
                effectiveStock <= 2 && <p className="border-l border-ivory/20 pl-4 text-[0.6rem] uppercase tracking-[0.28em] text-ivory/70">{effectiveStock === 1 ? "One of one" : `Only ${effectiveStock} left`}</p>
              )}
            </div>
            <span className="mt-7 block h-px w-16 bg-gold/50" />
            <p className="font-serif mt-7 max-w-md text-[1.35rem] leading-snug text-ivory/85">{p.blurb}</p>
            <p className="mt-3 text-sm text-ivory/55">{p.colour}</p>

            {saree ? (
              <div className="mt-9 space-y-6">
                <div>
                  <p className="mb-3 text-[0.62rem] uppercase tracking-[0.3em] text-ivory/55">{t("product.blouse")}</p>
                  <div className="flex flex-wrap gap-2">
                    <Option on={blouse === "with"} onClick={() => setBlouse("with")}>
                      {t("product.withBlouse")}
                    </Option>
                    <Option
                      on={blouse === "without"}
                      onClick={() => {
                        setBlouse("without");
                        setStitching(false);
                      }}
                    >
                      {t("product.withoutBlouse")}
                    </Option>
                  </div>
                </div>
                <label className={`flex items-center gap-3 text-sm ${blouse === "without" ? "cursor-not-allowed text-ivory/40" : "cursor-pointer text-ivory/80"}`}>
                  <input
                    type="checkbox"
                    disabled={blouse === "without"}
                    checked={activeStitching}
                    onChange={(e) => setStitching(e.target.checked)}
                    className="h-4 w-4 accent-[#c9a45c]"
                  />
                  {t("product.stitching")} <span className="text-ivory/45">+{inr(STITCHING_PRICE)}</span>
                </label>
              </div>
            ) : (
              <div className="mt-9">
                <p className="mb-3 text-[0.62rem] uppercase tracking-[0.3em] text-ivory/55">{t("product.size")}</p>
                <div className="flex flex-wrap gap-2">
                  {p.sizes?.map((s) => (
                    <Option
                      key={s}
                      on={size === s}
                      onClick={() => {
                        setSize(s);
                        setNeedSize(false);
                      }}
                    >
                      {s}
                    </Option>
                  ))}
                </div>
                {needSize && <p className="mt-3 text-sm text-[#f2a7ae]">Please choose a size first.</p>}
              </div>
            )}
            <label className="mt-5 flex cursor-pointer items-center gap-3 text-sm text-ivory/80">
              <input type="checkbox" checked={gift} onChange={(e) => setGift(e.target.checked)} className="h-4 w-4 accent-[#c9a45c]" />
              {t("product.gift")} <span className="text-ivory/45">+{inr(GIFT_WRAP_PRICE)}</span>
            </label>

            <div className="mt-9 grid gap-3">
              {soldOut ? (
                <a href={whatsappLink(`Namaste! ${p.name} is sold out — can you tell me when it, or something like it, is back?`)} target="_blank" rel="noreferrer" className="border border-gold-light/60 py-4 text-center text-[0.7rem] uppercase tracking-[0.38em] text-gold-light transition duration-500 hover:bg-gold-light hover:text-noir">
                  Sold out · Ask us on WhatsApp
                </a>
              ) : (
                <button onClick={add} className="bg-gold-light py-4 text-[0.7rem] uppercase tracking-[0.38em] text-noir transition duration-500 hover:bg-ivory">
                  {t("product.add")} · {inr(total)}
                </button>
              )}
              <button onClick={() => toggleWish(slug)} aria-pressed={wished} className={`border py-4 text-[0.7rem] uppercase tracking-[0.38em] transition duration-500 ${wished ? "border-gold-light text-gold-light" : "border-ivory/30 text-ivory/85 hover:border-ivory"}`}>
                {wished ? t("product.wished") : t("product.wish")}
              </button>
            </div>

            <div className="mt-8 flex items-center gap-3 border-b border-ivory/20 pb-3">
              <input
                inputMode="numeric"
                maxLength={6}
                value={pin}
                onChange={(e) => setPin(e.target.value.replace(/\D/g, ""))}
                placeholder="Check delivery — pincode"
                className="min-w-0 flex-1 bg-transparent text-sm text-ivory outline-none placeholder:text-ivory/40"
                aria-label="Pincode"
              />
              <span className={`text-[0.7rem] ${pinInfo.valid ? "text-gold-light/80" : "text-[#f2a7ae]"}`}>{pinInfo.message}</span>
            </div>
            {/* the promises, at a glance */}
            <div className="mt-6 grid grid-cols-3 border-y border-ivory/10 text-center">
              {[
                ["Free shipping", "above ₹4,000"],
                ["Cash on", "delivery"],
                ["Gift wrapped", "on request"],
              ].map(([a, b], i) => (
                <p key={a} className={`py-4 text-[0.6rem] uppercase leading-relaxed tracking-[0.22em] text-ivory/60 ${i > 0 ? "border-l border-ivory/10" : ""}`}>
                  <span className="block text-ivory/85">{a}</span>
                  {b}
                </p>
              ))}
            </div>
            <a href={whatsappLink(`Namaste! I'd like to know more about ${p.name} (${kindLine(p)}).`)} target="_blank" rel="noreferrer" className="hb-link mt-6 inline-block text-[0.66rem] uppercase tracking-[0.3em] text-gold-light">
              Enquire on WhatsApp
            </a>

            <div className="mt-10">
              <Fold title={t("product.details")} open>
                <ul className="space-y-1.5">
                  {p.details.map((d) => (
                    <li key={d}>— {d}</li>
                  ))}
                  {p.weave && <li>— {weaveById(p.weave).line}</li>}
                </ul>
              </Fold>
              <Fold title={t("product.care")}>{CARE[p.category]}</Fold>
              <Fold title={t("product.shipping")}>
                Shipped across India in a padded ivory box. Free above ₹4,000, otherwise ₹250. Cash on delivery with no minimum. Unused pieces can be returned within 7 days; stitched blouses and made-to-measure lehengas are final.
              </Fold>
            </div>
          </div>
        </div>
      </div>

      <section className="relative bg-[rgba(0,0,0,0.3)] px-4 py-20 md:px-[5vw] md:py-28">
        <p className="text-center text-[0.6rem] uppercase tracking-[0.45em] text-gold-light">From the same house</p>
        <h2 className="font-royal mt-4 text-center text-[clamp(2rem,3.4vw,3.2rem)] uppercase italic text-ivory">{t("product.more")}</h2>
        <div className="mt-14 grid grid-cols-2 gap-x-4 gap-y-14 md:grid-cols-4 md:gap-x-8">
          {also.map((x) => (
            <ProductTile key={x.slug} product={x} />
          ))}
        </div>
      </section>
    </main>
  );
}
