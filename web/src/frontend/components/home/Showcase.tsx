"use client";

import { useEffect, useRef } from "react";
import gsap from "gsap";
import Media from "@/frontend/components/media/Media";
import { assetRatio, type AssetId } from "@/shared/assets";
import { SITE } from "@/shared/site";

/**
 * Shot 6 — ten moments in the royal world, gliding endlessly right to left.
 * It drifts on its own, quickens a little with the scroll, and slows under the cursor.
 */
const SHOTS: AssetId[] = ["M1", "M2", "M3", "M4", "M5", "M6", "M7", "M8", "M9", "M10"];

export default function Showcase() {
  const row = useRef<HTMLDivElement>(null);
  const hovering = useRef(false);

  useEffect(() => {
    const el = row.current;
    if (!el) return;
    const reduce = matchMedia("(prefers-reduced-motion: reduce)").matches;
    let x = 0;
    let speed = 0;
    let lastY = window.scrollY;
    let boost = 0;
    let visible = false;
    const io = new IntersectionObserver(([e]) => (visible = e.isIntersecting));
    io.observe(el);
    const tick = (_: number, dms: number) => {
      if (!visible || reduce) return;
      const dt = Math.min(0.05, dms / 1000);
      const y = window.scrollY;
      boost += (Math.min(900, Math.abs(y - lastY) / dt) * 0.12 - boost) * 0.08;
      lastY = y;
      const target = (hovering.current ? 12 : 46) + boost;
      speed += (target - speed) * Math.min(1, dt * 3);
      const half = el.scrollWidth / 2;
      if (half > 0) x = (x - speed * dt) % half;
      el.style.transform = `translate3d(${x}px,0,0)`;
    };
    gsap.ticker.add(tick);
    return () => {
      gsap.ticker.remove(tick);
      io.disconnect();
    };
  }, []);

  const handle = SITE.instagram;
  return (
    <section className="hb-paper relative overflow-hidden py-24 text-ink md:py-32" data-tone="light" aria-label="Moments">
      <header className="mb-12 flex flex-col items-center px-6 text-center md:mb-16">
        <h2 className="font-serif text-[clamp(2rem,3.6vw,3.2rem)] font-light leading-none">{handle ? `@${handle}` : "Moments in the palace"}</h2>
        {handle ? (
          <a href={`https://instagram.com/${handle}`} target="_blank" rel="noreferrer" className="hb-link mt-5 text-[0.78rem] tracking-[0.12em] text-ink/80">
            Follow on Instagram
          </a>
        ) : (
          <span className="mt-5 text-[0.62rem] uppercase tracking-[0.4em] text-ink/50">Worn by the women of Hoshitha</span>
        )}
      </header>
      <div onPointerEnter={() => (hovering.current = true)} onPointerLeave={() => (hovering.current = false)}>
        <div ref={row} className="flex w-max gap-[6px] will-change-transform">
          {[...SHOTS, ...SHOTS].map((id, k) => (
            <div key={k} className="group relative h-[clamp(320px,62vh,640px)] shrink-0 overflow-hidden bg-[#e7e3dc]" style={{ aspectRatio: assetRatio(id) }} aria-hidden={k >= SHOTS.length}>
              <div className="absolute inset-0 transition-transform duration-[1.6s] ease-[var(--ease-silk)] group-hover:scale-[1.05]">
                <Media id={id} className="absolute inset-0" tone="light" />
              </div>
            </div>
          ))}
        </div>
      </div>
    </section>
  );
}
