"use client";

import { create } from "zustand";
import { persist } from "zustand/middleware";
import { MAX_LINE_QTY, lineKey, type BagLine } from "@/shared/bag";

/**
 * The bag and wishlist in the browser. Lines are keyed by `lineKey` (slug + options) so two
 * variants of the same saree/lehenga (e.g. stitched vs unstitched) coexist without overwriting.
 */

export type { BagLine };
export { MAX_LINE_QTY, lineKey };
export { SHIPPING, STITCHING_PRICE, GIFT_WRAP_PRICE } from "@/shared/pricing";

type ShopState = {
  bag: BagLine[];
  wishlist: string[];
  bagOpen: boolean;
  /** Goes up by one each time she presses "Add to bag" — triggers the jasmine shower. */
  blessings: number;
  addToBag: (line: Omit<BagLine, "qty">) => void;
  removeFromBag: (keyOrSlug: string) => void;
  setQty: (keyOrSlug: string, qty: number) => void;
  toggleWish: (slug: string) => void;
  setBagOpen: (open: boolean) => void;
  replaceAll: (bag: BagLine[], wishlist: string[]) => void;
};

const matches = (b: BagLine, keyOrSlug: string) => lineKey(b) === keyOrSlug || b.slug === keyOrSlug;

export const useShop = create<ShopState>()(
  persist(
    (set) => ({
      bag: [],
      wishlist: [],
      bagOpen: false,
      blessings: 0,
      addToBag: (line) =>
        set((s) => {
          const normalized: Omit<BagLine, "qty"> = {
            ...line,
            blouse: line.size ? undefined : (line.blouse ?? "with"),
            stitching: line.size || line.blouse === "without" ? false : !!line.stitching,
            giftWrap: !!line.giftWrap,
          };
          const k = lineKey(normalized);
          const existing = s.bag.find((b) => lineKey(b) === k);
          const blessings = s.blessings + 1;
          if (existing) {
            return {
              bag: s.bag.map((b) => (lineKey(b) === k ? { ...b, qty: Math.min(MAX_LINE_QTY, b.qty + 1) } : b)),
              bagOpen: true,
              blessings,
            };
          }
          return { bag: [...s.bag, { ...normalized, qty: 1 }], bagOpen: true, blessings };
        }),
      removeFromBag: (keyOrSlug) => set((s) => ({ bag: s.bag.filter((b) => !matches(b, keyOrSlug)) })),
      setQty: (keyOrSlug, qty) =>
        set((s) => ({
          bag: s.bag.map((b) => (matches(b, keyOrSlug) ? { ...b, qty: Math.min(MAX_LINE_QTY, Math.max(1, qty)) } : b)),
        })),
      toggleWish: (slug) =>
        set((s) => ({ wishlist: s.wishlist.includes(slug) ? s.wishlist.filter((x) => x !== slug) : [...s.wishlist, slug] })),
      setBagOpen: (bagOpen) => set({ bagOpen }),
      replaceAll: (bag, wishlist) => set({ bag, wishlist }),
    }),
    { name: "hb-shop", skipHydration: true, partialize: (s) => ({ bag: s.bag, wishlist: s.wishlist }) },
  ),
);
