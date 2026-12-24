"use client";

import { useEffect, useMemo } from "react";
import { create } from "zustand";
import { PRODUCTS, type Product } from "@/shared/catalog";

/**
 * The shop's live catalogue, from /api/catalog — fetched once per visit and refreshed when the
 * tab comes back after a while (or immediately when the back office calls `refreshCatalogue()`).
 * Merges BOTH full `pieces` (added/edited) AND quick-edit `live` overrides (price/stock/active)
 * so filters, sorting, and SareeFinder always reflect database truth.
 */
type Live = Record<string, { price: number; stock: number; active: boolean }>;
type Catalogue = {
  live: Live | null;
  pieces: Product[];
  gone: string[];
  at: number;
  seq: number;
  load: (force?: boolean) => void;
};

const useStore = create<Catalogue>((set, get) => ({
  live: null,
  pieces: [],
  gone: [],
  at: 0,
  seq: 0,
  load: (force = false) => {
    if (!force && Date.now() - get().at < 60_000) return;
    const mySeq = get().seq + 1;
    set({ at: Date.now(), seq: mySeq });
    fetch("/api/catalog", force ? { cache: "no-store" } : undefined)
      .then((r) => {
        if (!r.ok) {
          if (get().seq === mySeq) set({ at: 0 });
          return null;
        }
        return r.json() as Promise<{ live: Live; pieces: Product[]; gone: string[] }>;
      })
      .then((d) => {
        // Ignore stale out-of-order responses
        if (d && get().seq === mySeq) set({ live: d.live, pieces: d.pieces, gone: d.gone });
      })
      .catch(() => {
        if (get().seq === mySeq) set({ at: 0 });
      });
  },
}));

/** fetch the newest catalogue now (the back office calls this after saving a piece) */
export const refreshCatalogue = () => useStore.getState().load(true);

export function useLiveCatalogue() {
  const load = useStore((s) => s.load);
  useEffect(() => {
    load();
    const onVis = () => document.visibilityState === "visible" && load();
    document.addEventListener("visibilitychange", onVis);
    return () => document.removeEventListener("visibilitychange", onVis);
  }, [load]);
  return useStore((s) => s.live);
}

/**
 * Every piece there is — added ones first (newest first), then the launch pieces with any
 * edits AND quick-edit live price/stock/active merged in — never deleted ones.
 */
export function useCatalogue(): Product[] {
  const live = useLiveCatalogue();
  const pieces = useStore((s) => s.pieces);
  const gone = useStore((s) => s.gone);
  return useMemo(() => {
    const changed = new Map(pieces.map((p) => [p.slug, p]));
    const out = new Set(gone);
    const applyLive = (p: Product): Product => {
      const l = live?.[p.slug];
      if (!l) return p;
      return { ...p, price: l.price, stock: l.stock, hidden: !l.active };
    };
    const launch = PRODUCTS.filter((p) => !out.has(p.slug)).map((p) => applyLive(changed.get(p.slug) ?? p));
    const added = pieces.filter((p) => p.added && !out.has(p.slug)).map(applyLive);
    return [...added, ...launch];
  }, [live, pieces, gone]);
}

/** The pieces a customer may browse: everything active (not hidden/deactivated/deleted). */
export function useShopPieces(): Product[] {
  const all = useCatalogue();
  return useMemo(() => all.filter((p) => !p.hidden), [all]);
}

/** A lookup by address, for lists of slugs (bag, wishlist, orders). */
export function useProductLookup() {
  const all = useCatalogue();
  return useMemo(() => {
    const map = new Map(all.map((p) => [p.slug, p]));
    return (slug: string) => map.get(slug);
  }, [all]);
}

/** Price (₹), stock and availability of one piece. */
export function useLivePiece(slug: string) {
  const live = useLiveCatalogue();
  const gone = useStore((s) => s.gone);
  const find = useProductLookup();
  if (gone.includes(slug)) {
    return { price: 0, stock: 0, active: false, known: true };
  }
  const p = find(slug);
  const l = live?.[slug];
  return {
    price: l?.price ?? p?.price ?? 0,
    stock: l?.stock ?? p?.stock ?? 0,
    active: l?.active ?? !p?.hidden,
    known: !!l,
  };
}
