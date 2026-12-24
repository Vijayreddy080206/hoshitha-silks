"use client";

import Link from "next/link";
import { useState } from "react";
import Media from "@/frontend/components/media/Media";
import { assetFile } from "@/shared/assets";
import { Crest } from "@/frontend/components/brand/Logo";
import { LANGS, useLang, useT } from "@/frontend/i18n";
import { SITE, whatsappLink } from "@/shared/site";
import { subscribe } from "@/backend/actions/newsletter";

const COLS: { title: string; links: { label: string; href: string; external?: boolean }[] }[] = [
  {
    title: "Shop",
    links: [
      { label: "Silk Sarees", href: "/collection?category=silk" },
      { label: "Daily Wear", href: "/collection?category=daily" },
      { label: "Lehengas", href: "/collection?category=lehenga" },
      { label: "The whole collection", href: "/collection" },
    ],
  },
  {
    title: "Help",
    links: [
      { label: "Shipping & cash on delivery", href: "/collection#help" },
      { label: "Blouse stitching", href: "/collection#help" },
      { label: "Ask on WhatsApp", href: whatsappLink("Namaste Hoshitha Boutique!"), external: true },
      { label: SITE.email, href: `mailto:${SITE.email}`, external: true },
    ],
  },
  {
    title: "The House",
    links: [
      { label: "Our story", href: "/#story" },
      { label: "Wishlist", href: "/wishlist" },
      { label: "Your account", href: "/account" },
    ],
  },
];

/** The footer: a dark royal room lit by the breathing embroidered silk (O4). */
export default function Footer() {
  const t = useT();
  const { lang, setLang } = useLang();
  const [email, setEmail] = useState("");
  const [sent, setSent] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const o4 = assetFile("O4");
  return (
    <footer className="relative overflow-hidden bg-noir text-ivory" data-tone="dark">
      <div className="absolute inset-0 opacity-30">
        {o4?.poster ? (
          // Use the lightweight poster image in the footer instead of downloading a 13 MB looping video on every page
          // eslint-disable-next-line @next/next/no-img-element
          <img src={o4.poster} alt="" aria-hidden className="h-full w-full object-cover" loading="lazy" decoding="async" />
        ) : (
          <Media id="O4" className="absolute inset-0" align="bottom-right" />
        )}
      </div>
      <div className="absolute inset-0 bg-[linear-gradient(180deg,rgba(11,9,7,0.92),rgba(11,9,7,0.7)_45%,rgba(11,9,7,0.95))]" />

      <div className="relative px-6 pb-20 pt-24 md:px-[5vw] md:pb-12 md:pt-32">
        <div className="flex flex-col items-center text-center">
          <Crest className="h-24 md:h-32" foil />
          <p className="font-serif mt-8 max-w-xl text-[clamp(1.6rem,2.6vw,2.4rem)] font-light italic leading-snug text-ivory/90">{t("footer.tagline")}</p>
        </div>

        <div className="mx-auto mt-20 grid max-w-6xl gap-12 border-t border-gold/20 pt-14 sm:grid-cols-2 lg:grid-cols-[1fr_1fr_1fr_1.4fr]">
          {COLS.map((c) => (
            <div key={c.title}>
              <p className="text-[0.62rem] uppercase tracking-[0.4em] text-gold">{c.title}</p>
              <ul className="mt-6 space-y-3 text-[0.95rem] text-ivory/75">
                {c.links.map((l) => (
                  <li key={l.label}>
                    {l.external ? (
                      <a href={l.href} target="_blank" rel="noreferrer" className="hb-link-in transition hover:text-ivory">
                        {l.label}
                      </a>
                    ) : (
                      <Link href={l.href} className="hb-link-in transition hover:text-ivory">
                        {l.label}
                      </Link>
                    )}
                  </li>
                ))}
              </ul>
            </div>
          ))}
          <div>
            <p className="text-[0.62rem] uppercase tracking-[0.4em] text-gold">{t("footer.newsletter")}</p>
            <p className="font-serif mt-6 text-lg leading-snug text-ivory/70">New pieces, festival edits and stories from the looms. A few letters a year, never more.</p>
            {sent ? (
              <p className="font-serif mt-6 text-lg italic text-gold-light">Thank you — your first letter is on its way.</p>
            ) : (
              <form
                className="mt-6 flex border-b border-ivory/30 focus-within:border-gold"
                onSubmit={async (e) => {
                  e.preventDefault();
                  const company = (new FormData(e.currentTarget).get("company") as string) ?? "";
                  setBusy(true);
                  setError(null);
                  const r = await subscribe({ email, company });
                  setBusy(false);
                  if (r.ok) setSent(true);
                  else setError(r.error);
                }}
              >
                {/* left empty by people, filled by bots */}
                <input name="company" tabIndex={-1} autoComplete="off" aria-hidden className="absolute -left-[9999px] h-0 w-0 opacity-0" />
                <input
                  type="email"
                  required
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder={t("footer.email")}
                  className="min-w-0 flex-1 bg-transparent py-3 text-sm text-ivory outline-none placeholder:text-ivory/40"
                  aria-label={t("footer.email")}
                />
                <button disabled={busy} className="py-3 pl-4 text-[0.66rem] uppercase tracking-[0.3em] text-gold-light transition hover:text-ivory disabled:opacity-50">
                  {t("footer.subscribe")}
                </button>
              </form>
            )}
            {error && <p className="mt-3 text-[0.8rem] text-[#f2a7ae]">{error}</p>}
          </div>
        </div>

        {/* the name, carved across the foot of the page */}
        <p
          className="font-royal pointer-events-none mt-24 select-none text-center text-[15vw] leading-[0.8] tracking-[0.04em] text-transparent md:mt-28"
          style={{ WebkitTextStroke: "1px rgba(201,164,92,0.35)" }}
          aria-hidden
        >
          HOSHITHA
        </p>

        <div className="mt-10 flex flex-col items-center justify-between gap-5 border-t border-ivory/10 pt-6 text-[0.7rem] text-ivory/45 md:flex-row">
          <p>Hoshitha Boutique · Handwoven in India · Prices in INR · Cash on delivery</p>
          <div className="flex flex-wrap justify-center gap-4">
            {LANGS.map((l) => (
              <button key={l.code} onClick={() => setLang(l.code)} className={`transition hover:text-ivory ${l.code === lang ? "text-gold-light" : ""}`}>
                {l.native}
              </button>
            ))}
          </div>
        </div>
      </div>
    </footer>
  );
}
