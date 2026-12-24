"use client";

import { useEffect, useRef } from "react";
import { useSession } from "@/frontend/auth-client";
import { MAX_LINE_QTY, lineKey, useShop, type BagLine } from "@/frontend/state/shop";
import { getSavedBag, saveBag, saveWishlist } from "@/backend/actions/cart";

/**
 * Keeps the bag and wishlist in this browser and on the server in step:
 *  - on sign-in, the two are merged by canonical `lineKey` (distinct options never collide);
 *  - bag and wishlist use INDEPENDENT debounce timers so changing one never cancels the other;
 *  - on sign-out the bag and wishlist leave this device with her.
 */
function merge(local: BagLine[], saved: BagLine[]) {
  const out = new Map<string, BagLine>();
  for (const l of saved) out.set(lineKey(l), l);
  for (const l of local) {
    const k = lineKey(l);
    const s = out.get(k);
    out.set(k, s ? { ...l, qty: Math.min(MAX_LINE_QTY, Math.max(l.qty, s.qty)) } : { ...l, qty: Math.min(MAX_LINE_QTY, l.qty) });
  }
  return [...out.values()].slice(0, 30);
}

export default function CartSync() {
  const { data, isPending } = useSession();
  const userId = data?.user?.id ?? null;
  const synced = useRef<string | null>(null);
  const lastUser = useRef<string | null>(null);

  useEffect(() => {
    if (isPending) return;
    if (!userId) {
      if (lastUser.current) useShop.getState().replaceAll([], []);
      lastUser.current = null;
      synced.current = null;
      return;
    }
    lastUser.current = userId;
    if (synced.current === userId) return;
    let cancelled = false;
    let unsub: (() => void) | undefined;
    let bagTimer: ReturnType<typeof setTimeout> | undefined;
    let wishTimer: ReturnType<typeof setTimeout> | undefined;

    const start = async () => {
      if (!useShop.persist.hasHydrated()) await new Promise<void>((r) => useShop.persist.onFinishHydration(() => r()));
      const res = await getSavedBag();
      if (cancelled || !res.ok) return;
      const s = useShop.getState();
      const bag = merge(s.bag, res.data.bag);
      const wishlist = [...new Set([...res.data.wishlist, ...s.wishlist])].slice(0, 100);
      s.replaceAll(bag, wishlist);
      await Promise.allSettled([saveBag(bag), saveWishlist(wishlist)]);
      if (cancelled) return;
      synced.current = userId;

      let prev = { bag: useShop.getState().bag, wishlist: useShop.getState().wishlist };
      unsub = useShop.subscribe((st) => {
        if (st.bag !== prev.bag) {
          prev = { ...prev, bag: st.bag };
          clearTimeout(bagTimer);
          const snapshot = st.bag;
          bagTimer = setTimeout(() => {
            saveBag(snapshot).catch(() => {});
          }, 700);
        }
        if (st.wishlist !== prev.wishlist) {
          prev = { ...prev, wishlist: st.wishlist };
          clearTimeout(wishTimer);
          const snapshot = st.wishlist;
          wishTimer = setTimeout(() => {
            saveWishlist(snapshot).catch(() => {});
          }, 700);
        }
      });
    };
    start();
    return () => {
      cancelled = true;
      clearTimeout(bagTimer);
      clearTimeout(wishTimer);
      unsub?.();
    };
  }, [userId, isPending]);

  return null;
}
