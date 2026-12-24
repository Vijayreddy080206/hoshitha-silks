"use client";

import Link from "next/link";
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { useRouter } from "next/navigation";
import SignIn from "@/frontend/components/account/SignIn";
import { AddressForm, MeasurementForm, type AddressRow, type MeasurementRow } from "@/frontend/components/account/Forms";
import { Button, Notice } from "@/frontend/components/ui/Form";
import { useSession } from "@/frontend/auth-client";
import { useShop, lineKey } from "@/frontend/state/shop";
import { useLiveCatalogue, useProductLookup } from "@/frontend/state/live";
import { isSaree } from "@/shared/catalog";
import { lineExtras, shippingFor, SHIPPING } from "@/shared/pricing";
import { formatIndianMobile } from "@/shared/phone";
import { MEASURES } from "@/shared/india";
import { getCheckoutBook } from "@/backend/actions/account";
import { placeOrder } from "@/backend/actions/orders";
import PieceImage from "@/frontend/components/product/PieceImage";

type Book = { viewer: { name: string; phone: string | null; phoneVerified?: boolean; email: string | null }; addresses: AddressRow[]; measurements: MeasurementRow[] };
const inr = (n: number) => `₹${n.toLocaleString("en-IN")}`;

/** The checkout: where to, the blouse measurements (only if stitching), how to pay — and the bag, priced live. */
export default function CheckoutView() {
  const { data: session, isPending } = useSession();
  const router = useRouter();
  const bag = useShop((s) => s.bag);
  const replaceAll = useShop((s) => s.replaceAll);
  const live = useLiveCatalogue();
  const find = useProductLookup();
  // the bag is read from this browser's storage after load
  const hydrated = useSyncExternalStore(
    (cb) => useShop.persist.onFinishHydration(cb),
    () => useShop.persist.hasHydrated(),
    () => false,
  );
  const [book, setBook] = useState<Book | null>(null);
  const [addressId, setAddressId] = useState<string | null>(null);
  const [measurementId, setMeasurementId] = useState<string | null>(null);
  const [adding, setAdding] = useState<"address" | "measure" | null>(null);
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // one key per checkout, made at the first "Place order": a double tap or a retry can never place the same order twice
  const key = useRef<string | null>(null);

  const applyBook = useCallback((b: Book, pick?: { address?: string; measure?: string }) => {
    setBook(b);
    setAddressId((cur) => pick?.address ?? cur ?? b.addresses.find((a) => a.isDefault)?.id ?? b.addresses[0]?.id ?? null);
    setMeasurementId((cur) => pick?.measure ?? cur ?? b.measurements.find((m) => m.isDefault)?.id ?? b.measurements[0]?.id ?? null);
    if (!b.addresses.length) setAdding("address");
  }, []);
  const loadBook = async (pick?: { address?: string; measure?: string }) => {
    const r = await getCheckoutBook();
    if (r.ok) applyBook(r.data as Book, pick);
    else setError(r.error);
  };

  const signedIn = !!session?.user;
  useEffect(() => {
    if (!signedIn) return;
    let alive = true;
    getCheckoutBook().then((r) => alive && r.ok && applyBook(r.data as Book));
    return () => {
      alive = false;
    };
  }, [signedIn, applyBook]);

  const lines = useMemo(
    () =>
      bag
        .map((b) => ({ b, p: find(b.slug) }))
        .filter((x) => x.p)
        .map(({ b, p }) => {
          const l = live?.[b.slug];
          const price = l?.price ?? p!.price;
          const stitch = b.stitching && (b.blouse ?? "with") === "with";
          const extra = lineExtras({ stitching: stitch, giftWrap: b.giftWrap });
          return { ...b, stitching: stitch, p: p!, price, extra, soldOut: l ? !l.active || l.stock < b.qty : false, left: l?.stock };
        }),
    [bag, live, find],
  );
  const subtotal = lines.reduce((s, l) => s + (l.price + l.extra) * l.qty, 0);
  const shipping = shippingFor(subtotal);
  const total = subtotal + shipping;
  const needsMeasure = lines.some((l) => l.stitching && (l.blouse ?? "with") === "with");
  const blocked = lines.some((l) => l.soldOut);

  const submit = async () => {
    setError(null);
    if (!addressId) return setError("Please choose where to deliver.");
    if (needsMeasure && !measurementId) return setError("Please choose your blouse measurements for stitching.");
    const validLines = lines.map((l) => ({
      slug: l.slug,
      qty: l.qty,
      blouse: l.blouse,
      stitching: l.stitching,
      size: l.size,
      giftWrap: l.giftWrap,
    }));
    setBusy(true);
    key.current ??= crypto.randomUUID();
    const r = await placeOrder({ lines: validLines, addressId, measurementId: needsMeasure ? measurementId : null, note: note || null, idempotencyKey: key.current });
    if (!r.ok) {
      setBusy(false);
      return setError(r.error);
    }
    replaceAll([], useShop.getState().wishlist);
    router.push(`/account/orders/${r.data.number}?placed=1`);
  };

  if (!hydrated || isPending) return <main className="hb-room hb-room-umber min-h-screen" data-tone="dark" />;

  if (!lines.length && !busy)
    return (
      <main className="hb-room hb-room-umber flex min-h-[80vh] items-center justify-center px-6 text-center" data-tone="dark">
        <div>
          <p className="font-serif text-4xl italic text-ivory/85">Your bag is empty.</p>
          <Link href="/collection" className="hb-oval mt-8 inline-flex text-gold-light hover:bg-gold-light hover:text-noir">
            Enter the collection
          </Link>
        </div>
      </main>
    );

  return (
    <main className="hb-room hb-room-umber min-h-screen px-5 pb-28 pt-32 md:px-[6vw] md:pt-40" data-tone="dark">
      <p className="text-[0.6rem] uppercase tracking-[0.45em] text-gold-light">Checkout</p>
      <h1 className="font-royal mt-4 text-[clamp(2.4rem,5vw,4.4rem)] uppercase italic leading-[0.95] text-ivory">Almost yours</h1>

      <div className="mt-14 grid gap-16 lg:grid-cols-[1.35fr_1fr]">
        <div className="space-y-16">
          {!session?.user ? (
            <section className="max-w-md">
              <Step n="I" title="Sign in" />
              <p className="mt-4 text-sm leading-relaxed text-ivory/60">One code to your mobile and you are in — your bag comes with you. Cash on delivery is confirmed on the number you sign in with.</p>
              <div className="mt-2">
                <SignIn tone="dark" heading={false} />
              </div>
            </section>
          ) : !book ? (
            <p className="text-ivory/50">Loading your details…</p>
          ) : (
            <>
              <section>
                <Step n="I" title="Deliver to" />
                {adding === "address" ? (
                  <div className="mt-8 max-w-3xl">
                    <AddressForm
                      defaultName={book.viewer.name}
                      defaultPhone={book.viewer.phone}
                      onSaved={async (row) => {
                        setAdding(null);
                        await loadBook({ address: row.id });
                      }}
                      onCancel={book.addresses.length ? () => setAdding(null) : undefined}
                    />
                  </div>
                ) : (
                  <>
                    <div className="mt-8 grid gap-4 md:grid-cols-2" role="radiogroup" aria-label="Delivery address">
                      {book.addresses.map((a) => (
                        <Choice key={a.id} on={addressId === a.id} onClick={() => setAddressId(a.id)}>
                          <p className="text-[0.6rem] uppercase tracking-[0.3em] text-gold-light">{a.label}</p>
                          <p className="font-serif mt-2 text-lg text-ivory">{a.fullName}</p>
                          <p className="mt-1 text-[0.82rem] leading-relaxed text-ivory/60">
                            {a.line1}
                            {a.line2 && `, ${a.line2}`}, {a.city}, {a.state} {a.pincode}
                            <br />
                            {formatIndianMobile(a.phone)}
                          </p>
                        </Choice>
                      ))}
                    </div>
                    <button onClick={() => setAdding("address")} className="hb-link mt-6 text-[0.64rem] uppercase tracking-[0.3em] text-ivory/80">
                      + A new address
                    </button>
                  </>
                )}
              </section>

              {needsMeasure && (
                <section>
                  <Step n="II" title="Blouse measurements" />
                  <p className="mt-4 max-w-lg text-sm text-ivory/55">You chose blouse stitching. Our tailor will use these — in inches.</p>
                  {adding === "measure" || !book.measurements.length ? (
                    <div className="mt-8 max-w-4xl">
                      <MeasurementForm
                        onSaved={async (id) => {
                          setAdding(null);
                          await loadBook({ measure: id });
                        }}
                        onCancel={book.measurements.length ? () => setAdding(null) : undefined}
                      />
                    </div>
                  ) : (
                    <>
                      <div className="mt-8 grid gap-4 md:grid-cols-2" role="radiogroup" aria-label="Measurements">
                        {book.measurements.map((m) => (
                          <Choice key={m.id} on={measurementId === m.id} onClick={() => setMeasurementId(m.id)}>
                            <p className="font-serif text-lg text-ivory">{m.label}</p>
                            <p className="mt-1 text-[0.78rem] text-ivory/55">
                              {MEASURES.filter((x) => m[x.key] != null)
                                .slice(0, 4)
                                .map((x) => `${x.label} ${m[x.key]}″`)
                                .join(" · ")}
                            </p>
                          </Choice>
                        ))}
                      </div>
                      <button onClick={() => setAdding("measure")} className="hb-link mt-6 text-[0.64rem] uppercase tracking-[0.3em] text-ivory/80">
                        + New measurements
                      </button>
                    </>
                  )}
                </section>
              )}

              <section>
                <Step n={needsMeasure ? "III" : "II"} title="Payment" />
                <div className="mt-8 grid gap-4 md:grid-cols-2">
                  <Choice on onClick={() => {}}>
                    <p className="font-serif text-lg text-ivory">Cash on delivery</p>
                    <p className="mt-1 text-[0.8rem] text-ivory/55">Pay when it arrives — cash or UPI to the courier. No extra charge.</p>
                  </Choice>
                  <div className="border border-ivory/10 p-5 opacity-50">
                    <p className="font-serif text-lg text-ivory">Pay online</p>
                    <p className="mt-1 text-[0.8rem] text-ivory/55">UPI, cards and net banking — coming soon.</p>
                  </div>
                </div>
              </section>

              <section>
                <Step n={needsMeasure ? "IV" : "III"} title="A note for us" optional />
                <textarea value={note} onChange={(e) => setNote(e.target.value.slice(0, 500))} rows={3} placeholder="A gift message, a date it must arrive by, a time to call…" className="mt-6 w-full max-w-2xl resize-none border border-ivory/15 bg-black/20 p-4 text-[0.95rem] text-ivory outline-none placeholder:text-ivory/30 focus:border-gold" />
              </section>
            </>
          )}
        </div>

        {/* the bag, priced live */}
        <aside className="lg:sticky lg:top-28 lg:self-start">
          <div className="border border-gold/20 bg-black/25 p-6 md:p-8">
            <p className="text-[0.62rem] uppercase tracking-[0.35em] text-gold-light">Your bag</p>
            <ul className="mt-6 space-y-5">
              {lines.map((l) => (
                <li key={lineKey(l)} className="flex gap-4">
                  <span className="relative block h-20 w-16 shrink-0 overflow-hidden bg-[#e7e3dc]">
                    <PieceImage p={l.p} className="absolute inset-0" />
                  </span>
                  <div className="min-w-0 flex-1">
                    <p className="font-serif text-lg leading-tight text-ivory">{l.p.name}</p>
                    <p className="mt-1 text-[0.72rem] leading-relaxed text-ivory/50">
                      {[isSaree(l.p) ? (l.blouse === "without" ? "Without blouse" : "With blouse") : l.size && `Size ${l.size}`, l.stitching && "Stitched", l.giftWrap && "Gift wrap", l.qty > 1 && `× ${l.qty}`].filter(Boolean).join(" · ")}
                    </p>
                    {l.soldOut && <p className="mt-1 text-[0.75rem] text-[#f2a7ae]">{l.left ? `Only ${l.left} left` : "Sold out"} — please change your bag.</p>}
                  </div>
                  <p className="text-sm text-gold-light">{inr((l.price + l.extra) * l.qty)}</p>
                </li>
              ))}
            </ul>
            <dl className="mt-8 space-y-2 border-t border-ivory/10 pt-5 text-sm">
              <div className="flex justify-between">
                <dt className="text-ivory/55">Pieces</dt>
                <dd className="text-ivory/85">{inr(subtotal)}</dd>
              </div>
              <div className="flex justify-between">
                <dt className="text-ivory/55">Shipping</dt>
                <dd className="text-ivory/85">{shipping ? inr(shipping) : "Free"}</dd>
              </div>
              {shipping > 0 && <p className="text-[0.72rem] text-ivory/45">Add {inr(SHIPPING.freeAbove - subtotal)} more for free shipping.</p>}
              <div className="flex justify-between border-t border-ivory/15 pt-4 text-lg">
                <dt className="text-ivory">To pay on delivery</dt>
                <dd className="text-gold-light">{inr(total)}</dd>
              </div>
            </dl>
            {book && book.viewer.phoneVerified === false && (
              <div className="mt-6">
                <Notice kind="info">
                  Please verify your mobile number in{" "}
                  <Link href="/account#profile" className="hb-link text-gold-light">
                    Profile &amp; security
                  </Link>{" "}
                  before placing a cash-on-delivery order.
                </Notice>
              </div>
            )}
            {error && (
              <div className="mt-6">
                <Notice>{error}</Notice>
              </div>
            )}
            <Button className="mt-8 w-full" busy={busy} disabled={!session?.user || !book || !addressId || blocked || adding !== null} onClick={submit}>
              Place order · {inr(total)}
            </Button>
            <p className="mt-4 text-center text-[0.7rem] leading-relaxed text-ivory/45">We confirm every order by phone before it leaves. Unused pieces can be returned within 7 days.</p>
          </div>
        </aside>
      </div>
    </main>
  );
}

function Step({ n, title, optional }: { n: string; title: string; optional?: boolean }) {
  return (
    <h2 className="flex items-baseline gap-4 border-b border-ivory/10 pb-4">
      <span className="font-serif text-base italic text-gold">{n}</span>
      <span className="font-serif text-2xl text-ivory md:text-3xl">{title}</span>
      {optional && <span className="text-[0.6rem] uppercase tracking-[0.3em] text-ivory/40">optional</span>}
    </h2>
  );
}

function Choice({ on, onClick, children }: { on: boolean; onClick: () => void; children: React.ReactNode }) {
  return (
    <button type="button" role="radio" aria-checked={on} onClick={onClick} className={`relative border p-5 text-left transition duration-500 ${on ? "border-gold-light bg-gold/10" : "border-ivory/15 hover:border-ivory/40"}`}>
      <span className={`absolute right-4 top-4 h-3.5 w-3.5 rounded-full border ${on ? "border-gold-light bg-gold-light" : "border-ivory/30"}`} aria-hidden />
      {children}
    </button>
  );
}
