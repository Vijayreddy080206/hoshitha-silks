import { Suspense } from "react";
import Link from "next/link";
import { notFound } from "next/navigation";
import type { Metadata } from "next";
import Footer from "@/frontend/components/chrome/Footer";
import { formatIndianMobile } from "@/shared/phone";
import { CUSTOMER_CAN_CANCEL, JOURNEY, STATUS_LABEL, longDate, rupeesFromPaise, shortDateTime, type OrderStatus } from "@/shared/orders";
import { whatsappLink } from "@/shared/site";
import { getViewer } from "@/backend/auth/session";
import { getOrder } from "@/backend/actions/account";
import CancelOrder from "@/frontend/components/account/CancelOrder";
import PieceImage from "@/frontend/components/product/PieceImage";

export const metadata: Metadata = { title: "Your order", robots: { index: false } };

function safeHttps(url: string | null | undefined): string | null {
  if (!url) return null;
  try {
    const u = new URL(url);
    return u.protocol === "https:" ? url : null;
  } catch {
    return null;
  }
}

export default function Page({ params, searchParams }: PageProps<"/account/orders/[number]">) {
  return (
    <>
      <Suspense fallback={<main className="hb-room hb-room-umber min-h-screen" data-tone="dark" />}>
        <OrderView params={params} searchParams={searchParams} />
      </Suspense>
      <Footer />
    </>
  );
}

async function OrderView({ params, searchParams }: { params: Promise<{ number: string }>; searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const [{ number }, sp] = await Promise.all([params, searchParams]);
  const viewer = await getViewer();
  if (!viewer)
    return (
      <main className="hb-room hb-room-umber flex min-h-screen items-center justify-center px-6 text-center" data-tone="dark">
        <div>
          <p className="font-serif text-3xl text-ivory">Please sign in to see this order.</p>
          <Link href="/account" className="hb-oval mt-8 inline-flex text-gold-light hover:bg-gold-light hover:text-noir">
            Sign in
          </Link>
        </div>
      </main>
    );
  const r = await getOrder(number.toUpperCase());
  if (!r.ok) notFound();
  const o = r.data;
  const status = o.status as OrderStatus;
  const step = JOURNEY.indexOf(status);
  const stopped = status === "cancelled" || status === "returned";
  const placed = sp.placed === "1" && !stopped;
  const safeTrackingUrl = safeHttps(o.trackingUrl);

  return (
    <main className="hb-room hb-room-umber min-h-screen px-5 pb-28 pt-32 md:px-[6vw] md:pt-40" data-tone="dark">
      <Link href="/account#orders" className="hb-link-in text-[0.62rem] uppercase tracking-[0.3em] text-ivory/50 hover:text-ivory">
        ← Your orders
      </Link>

      <header className="mt-8">
        <p className="text-[0.6rem] uppercase tracking-[0.45em] text-gold-light">{o.number}</p>
        <h1 className="font-royal mt-4 text-[clamp(2.4rem,5vw,4.6rem)] uppercase italic leading-[0.95] text-ivory">{placed ? `Thank you${viewer.name ? `, ${viewer.name.split(" ")[0]}` : ""}` : STATUS_LABEL[status]}</h1>
        <p className="font-serif mt-5 max-w-2xl text-xl leading-snug text-ivory/80">
          {placed
            ? "Your order is placed, and a confirmation is on its way to your phone. We will call to confirm it, then message you at every step — shipped, out for delivery, delivered. You pay in cash when it arrives."
            : `Placed on ${longDate(o.createdAt)} · ${o.paymentMethod === "cod" ? "Cash on delivery" : "Paid online"}${o.paymentStatus === "paid" ? " · Paid" : ""}`}
        </p>
      </header>

      {!stopped ? (
        <ol className="mt-14 grid gap-2" style={{ gridTemplateColumns: `repeat(${JOURNEY.length}, minmax(0, 1fr))` }} aria-label="Order progress">
          {JOURNEY.map((s, i) => (
            <li key={s}>
              <span className={`block h-px ${i <= step ? "bg-gold-light" : "bg-ivory/15"}`} />
              <span className={`mt-3 block text-[0.6rem] uppercase leading-snug tracking-[0.2em] md:text-[0.62rem] ${i === step ? "text-gold-light" : i < step ? "text-ivory/70" : "text-ivory/35"}`}>{STATUS_LABEL[s]}</span>
            </li>
          ))}
        </ol>
      ) : (
        <p className="mt-14 border-l-2 border-ivory/20 pl-4 text-ivory/70">This order was {status}. {status === "cancelled" ? "Nothing will be charged." : ""}</p>
      )}
      {safeTrackingUrl && (
        <a href={safeTrackingUrl} target="_blank" rel="noopener noreferrer" className="hb-oval mt-8 inline-flex text-gold-light hover:bg-gold-light hover:text-noir">
          Track the parcel
        </a>
      )}

      <div className="mt-16 grid gap-14 lg:grid-cols-[1.4fr_1fr]">
        <section aria-label="Pieces">
          <ul className="divide-y divide-ivory/10 border-y border-ivory/10">
            {o.items.map((it) => {
              const opts = [it.options.size && `Size ${it.options.size}`, it.options.blouse && (it.options.blouse === "with" ? "With blouse piece" : "Without blouse piece"), it.options.stitching && "Blouse stitched to measure", it.options.giftWrap && "Gift wrapped"].filter(Boolean);
              return (
                <li key={it.id} className="flex gap-5 py-6">
                  <span className="relative block h-28 w-[5.6rem] shrink-0 overflow-hidden bg-[#e7e3dc]">{it.piece && <PieceImage p={it.piece} className="absolute inset-0" />}</span>
                  <div className="min-w-0 flex-1">
                    <p className="font-serif text-2xl leading-tight text-ivory">{it.name}</p>
                    <p className="mt-2 text-[0.8rem] leading-relaxed text-ivory/55">{opts.join(" · ")}</p>
                    {it.measurements && <p className="mt-1 text-[0.75rem] text-ivory/45">Measurements: {String(it.measurements.label ?? "saved set")}</p>}
                  </div>
                  <div className="text-right">
                    <p className="text-gold-light">{rupeesFromPaise((it.unitPricePaise + it.extrasPaise) * it.qty)}</p>
                    {it.qty > 1 && <p className="mt-1 text-[0.75rem] text-ivory/50">× {it.qty}</p>}
                  </div>
                </li>
              );
            })}
          </ul>
          <dl className="mt-6 space-y-2 text-sm">
            <Row k="Pieces" v={rupeesFromPaise(o.subtotalPaise)} />
            {o.extrasPaise > 0 && <Row k="Stitching & gift wrap" v={rupeesFromPaise(o.extrasPaise)} />}
            <Row k="Shipping" v={o.shippingPaise ? rupeesFromPaise(o.shippingPaise) : "Free"} />
            <div className="flex justify-between border-t border-ivory/15 pt-3 text-lg">
              <dt className="text-ivory">Total</dt>
              <dd className="text-gold-light">{rupeesFromPaise(o.totalPaise)}</dd>
            </div>
          </dl>
        </section>

        <aside className="space-y-12">
          <div>
            <h2 className="text-[0.62rem] uppercase tracking-[0.35em] text-gold-light">Delivering to</h2>
            <p className="font-serif mt-4 text-xl text-ivory">{o.shipTo.fullName}</p>
            <p className="mt-2 text-sm leading-relaxed text-ivory/65">
              {o.shipTo.line1}
              {o.shipTo.line2 && `, ${o.shipTo.line2}`}
              <br />
              {o.shipTo.landmark && <>Near {o.shipTo.landmark}<br /></>}
              {o.shipTo.city}, {o.shipTo.state} {o.shipTo.pincode}
              <br />
              {formatIndianMobile(o.shipTo.phone)}
            </p>
          </div>
          <div>
            <h2 className="text-[0.62rem] uppercase tracking-[0.35em] text-gold-light">History</h2>
            <ul className="mt-4 space-y-3">
              {o.events.map((e, i) => (
                <li key={i} className="flex gap-4 text-sm">
                  <span className="w-28 shrink-0 text-ivory/45">{shortDateTime(e.at)}</span>
                  <span className="text-ivory/80">
                    {e.status ? STATUS_LABEL[e.status as OrderStatus] : "Note"}
                    {e.note && <span className="block text-[0.8rem] text-ivory/50">{e.note}</span>}
                  </span>
                </li>
              ))}
            </ul>
          </div>
          {o.isOwner && CUSTOMER_CAN_CANCEL.includes(status) && (
            <div>
              <h2 className="text-[0.62rem] uppercase tracking-[0.35em] text-gold-light">Changed your mind?</h2>
              <p className="mb-5 mt-3 text-sm text-ivory/55">You can cancel until we call to confirm your order.</p>
              <CancelOrder number={o.number} />
            </div>
          )}
          <div>
            <h2 className="text-[0.62rem] uppercase tracking-[0.35em] text-gold-light">Need anything?</h2>
            <a href={whatsappLink(`Namaste! I have a question about my order ${o.number}.`)} target="_blank" rel="noopener noreferrer" className="hb-link mt-4 inline-block text-ivory">
              Message us on WhatsApp
            </a>
          </div>
        </aside>
      </div>
    </main>
  );
}

function Row({ k, v }: { k: string; v: string }) {
  return (
    <div className="flex justify-between">
      <dt className="text-ivory/55">{k}</dt>
      <dd className="text-ivory/85">{v}</dd>
    </div>
  );
}
