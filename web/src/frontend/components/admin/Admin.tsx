"use client";

import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import PieceImage from "@/frontend/components/product/PieceImage";
import ProductEditor from "./ProductEditor";
import { Button, Field, Notice } from "@/frontend/components/ui/Form";
import { productBySlug } from "@/shared/catalog";
import { formatIndianMobile } from "@/shared/phone";
import { IN_PROGRESS, NEXT_STATUS, ORDER_STATUSES, STATUS_LABEL, longDate, rupeesFromPaise, shortDateTime, type OrderStatus } from "@/shared/orders";
import { MEASURES } from "@/shared/india";
import { getOrder } from "@/backend/actions/account";
import { adminAudit, adminCustomers, adminDeleteProduct, adminExportOrdersCsv, adminOrders, adminOverview, adminProducts, adminRestoreProduct, adminSetStatus, adminUpdateProduct } from "@/backend/actions/admin";
import { refreshCatalogue } from "@/frontend/state/live";

/**
 * The back office — made for three people running a boutique, often from a phone:
 * what needs doing first, every order in a tap, prices and stock in place.
 */

const NEXT = NEXT_STATUS;
const ACTION: Record<OrderStatus, string> = { placed: "Placed", confirmed: "Confirm", packed: "Mark packed", shipped: "Mark shipped", out_for_delivery: "Out for delivery", delivered: "Mark delivered", cancelled: "Cancel order", returned: "Mark returned" };
const inr = (n: number) => `₹${Math.round(n).toLocaleString("en-IN")}`;

function Pill({ s }: { s: OrderStatus }) {
  const c = s === "placed" ? "border-gold-light text-gold-light" : s === "cancelled" || s === "returned" ? "border-ivory/20 text-ivory/40" : s === "delivered" ? "border-emerald-300/50 text-emerald-200" : "border-ivory/40 text-ivory/80";
  return <span className={`inline-block whitespace-nowrap border px-2 py-0.5 text-[0.6rem] uppercase tracking-[0.22em] ${c}`}>{STATUS_LABEL[s]}</span>;
}

function useLoad<T>(fn: () => Promise<{ ok: true; data: T } | { ok: false; error: string }>) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [version, setVersion] = useState(0);
  useEffect(() => {
    let alive = true;
    fn().then((r) => {
      if (!alive) return;
      if (r.ok) {
        setData(r.data);
        setError(null);
      } else setError(r.error);
    });
    return () => {
      alive = false;
    };
  }, [fn, version]);
  return { data, error, reload: () => setVersion((v) => v + 1) };
}

/* ───────────── overview ───────────── */

export function Overview() {
  const { data: d, error } = useLoad(adminOverview);
  if (error) return <Notice>{error}</Notice>;
  if (!d) return <p className="text-ivory/50">Loading…</p>;
  const waitingTotal = Object.values(d.waiting).reduce((a, b) => a + b, 0);
  const needsAttention = (d.notifications?.retrying ?? 0) + (d.notifications?.exhausted ?? 0);
  const waitingLabel = (s: OrderStatus) =>
    s === "placed"
      ? "New — call to confirm"
      : s === "confirmed"
        ? "Confirmed — to pack"
        : s === "packed"
          ? "Packed — to ship"
          : s === "shipped"
            ? "Shipped — in transit"
            : "Out for delivery";
  return (
    <div className="space-y-14">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <p className="text-[0.65rem] uppercase tracking-[0.28em] text-ivory/45">
          Net revenue excludes cancelled &amp; returned orders · Calendar periods in IST ({d.timezone})
        </p>
        {needsAttention > 0 && (
          <p className="border border-rose-300/40 px-3 py-1 text-[0.65rem] uppercase tracking-[0.2em] text-rose-200">
            Notifications: {d.notifications.retrying} retrying · {d.notifications.exhausted} exhausted
          </p>
        )}
      </div>
      <div className="grid gap-4 sm:grid-cols-3">
        {(
          [
            ["Today (IST)", d.today],
            ["This week (Mon–Sun)", d.week],
            ["This month", d.month],
          ] as const
        ).map(([k, v]) => (
          <div key={k} className="border border-ivory/10 bg-black/20 p-6">
            <p className="text-[0.6rem] uppercase tracking-[0.3em] text-ivory/50">{k}</p>
            <p className="font-royal mt-3 text-4xl italic text-gold-light">{inr(v.netRevenue)}</p>
            <p className="mt-1 text-sm text-ivory/60">
              {v.orders} {v.orders === 1 ? "order" : "orders"} net · gross {inr(v.grossRevenue)}
            </p>
            {(v.returnedOrders > 0 || v.cancelledOrders > 0) && (
              <p className="mt-2 text-[0.72rem] text-ivory/45">
                {v.returnedOrders > 0 && `${v.returnedOrders} returned (${inr(v.returnsValue)})`}
                {v.returnedOrders > 0 && v.cancelledOrders > 0 && " · "}
                {v.cancelledOrders > 0 && `${v.cancelledOrders} cancelled (${inr(v.cancelledValue)})`}
              </p>
            )}
          </div>
        ))}
      </div>
      <div className="grid gap-10 lg:grid-cols-2">
        <section>
          <h2 className="text-[0.62rem] uppercase tracking-[0.35em] text-gold-light">Needs you · {waitingTotal}</h2>
          <ul className="mt-5 divide-y divide-ivory/10 border-y border-ivory/10">
            {IN_PROGRESS.map((s) => (
              <li key={s}>
                <Link href={`/admin/orders?status=${s}`} className="flex items-center justify-between py-4 hover:text-gold-light">
                  <span>{waitingLabel(s)}</span>
                  <span className="font-royal text-2xl italic">{d.waiting[s] ?? 0}</span>
                </Link>
              </li>
            ))}
          </ul>
        </section>
        <section>
          <h2 className="text-[0.62rem] uppercase tracking-[0.35em] text-gold-light">Running low</h2>
          {d.low.length ? (
            <ul className="mt-5 divide-y divide-ivory/10 border-y border-ivory/10">
              {d.low.map((p) => (
                <li key={p.slug}>
                  <Link href="/admin/products" className="flex items-center justify-between py-4 hover:text-gold-light">
                    <span>{p.name}</span>
                    <span className={p.stock === 0 ? "text-[#f2a7ae]" : "text-ivory/70"}>{p.stock === 0 ? "Sold out" : `${p.stock} left`}</span>
                  </Link>
                </li>
              ))}
            </ul>
          ) : (
            <p className="mt-5 text-sm text-ivory/50">Every piece has stock.</p>
          )}
          <p className="mt-8 text-sm text-ivory/50">{d.customers} customers have accounts.</p>
        </section>
      </div>
    </div>
  );
}

/* ───────────── orders ───────────── */

type OrderRow = { number: string; status: OrderStatus; totalPaise: number; createdAt: string; name: string; city: string; phone: string; payment: string };

/** The next steps of an order as buttons on its own line — no need to open it. */
function QuickSteps({ o, onMoved }: { o: OrderRow; onMoved: (to: OrderStatus) => void }) {
  const [busy, setBusy] = useState<OrderStatus | null>(null);
  const [error, setError] = useState<string | null>(null);
  const steps = NEXT[o.status];
  const move = async (to: OrderStatus) => {
    const undoable = to === "cancelled" || to === "returned";
    if (undoable && !confirm(`${ACTION[to]} ${o.number} for ${o.name}? The pieces go back into stock and she is told by SMS / email.`)) return;
    setBusy(to);
    setError(null);
    const r = await adminSetStatus({ number: o.number, status: to });
    setBusy(null);
    if (!r.ok) return setError(r.error);
    onMoved(to);
  };
  if (!steps.length) return <span className="order-4 col-span-2 text-[0.72rem] text-ivory/35 lg:order-none lg:col-span-1">Nothing more to do</span>;
  return (
    <div className="order-4 col-span-2 flex flex-wrap items-center gap-2 lg:order-none lg:col-span-1">
      {steps.map((s) => {
        const quiet = s === "cancelled" || s === "returned";
        return (
          <button
            key={s}
            disabled={!!busy}
            onClick={() => move(s)}
            className={`whitespace-nowrap border px-3 py-1.5 text-[0.6rem] uppercase tracking-[0.2em] transition-colors disabled:opacity-50 ${quiet ? "border-ivory/15 text-ivory/50 hover:border-[#f2a7ae]/60 hover:text-[#f2a7ae]" : "border-gold-light/70 bg-gold-light/10 text-gold-light hover:bg-gold-light hover:text-noir"}`}
          >
            {busy === s ? "…" : ACTION[s]}
          </button>
        );
      })}
      {error && <span className="w-full text-[0.72rem] text-[#f2a7ae]">{error}</span>}
    </div>
  );
}

export function OrdersAdmin({ initialStatus }: { initialStatus?: string }) {
  const [status, setStatus] = useState(initialStatus ?? "");
  const [q, setQ] = useState("");
  const [page, setPage] = useState(0);
  const [rows, setRows] = useState<OrderRow[] | null>(null);
  const [more, setMore] = useState(false);
  const [open, setOpen] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [exporting, setExporting] = useState(false);
  const reqId = useRef(0);

  const load = useCallback(async () => {
    const id = ++reqId.current;
    const r = await adminOrders({ status: status || undefined, q: q || undefined, page });
    if (id !== reqId.current) return;
    if (!r.ok) return setError(r.error);
    setError(null);
    setRows(r.data.rows as OrderRow[]);
    setMore(r.data.more);
  }, [status, q, page]);
  useEffect(() => {
    const id = setTimeout(load, q ? 300 : 0);
    return () => clearTimeout(id);
  }, [load, q]);

  const exportCsv = async () => {
    setExporting(true);
    setError(null);
    const r = await adminExportOrdersCsv({ status: status || undefined });
    setExporting(false);
    if (!r.ok) return setError(r.error);
    const blob = new Blob([r.data], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `hoshitha-orders${status ? `-${status}` : ""}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <div>
      <div className="flex flex-col gap-5 md:flex-row md:items-end md:justify-between">
        <div className="flex flex-col gap-5 md:flex-row md:items-end">
          <Field label="Search" placeholder="Order number, name or phone" value={q} onChange={(e) => (setQ(e.target.value), setPage(0))} className="md:w-80" />
          <div className="flex flex-wrap gap-2">
            {["", ...ORDER_STATUSES].map((s) => (
              <button key={s || "all"} onClick={() => (setStatus(s), setPage(0))} className={`border px-3 py-1.5 text-[0.6rem] uppercase tracking-[0.22em] ${status === s ? "border-gold-light text-gold-light" : "border-ivory/15 text-ivory/55 hover:text-ivory"}`}>
                {s ? STATUS_LABEL[s as OrderStatus] : "All"}
              </button>
            ))}
          </div>
        </div>
        <Button variant="line" className="shrink-0 px-4 py-2 text-ivory" busy={exporting} onClick={exportCsv}>
          Export CSV
        </Button>
      </div>
      {error && (
        <div className="mt-6">
          <Notice>{error}</Notice>
        </div>
      )}
      <p className="mt-6 text-[0.75rem] text-ivory/40">Move an order on right here with its buttons — the customer gets her SMS / email by herself. Open an order for its pieces, measurements, a tracking link or a note.</p>
      <ul className="mt-4 divide-y divide-ivory/10 border-y border-ivory/10">
        {rows === null && <li className="py-6 text-ivory/50">Loading…</li>}
        {rows?.length === 0 && <li className="py-6 text-ivory/50">No orders here.</li>}
        {rows?.map((o) => (
          <li key={o.number} className="grid grid-cols-[1fr_auto] items-center gap-x-6 gap-y-3 py-4 lg:grid-cols-[7.5rem_minmax(0,1fr)_7.5rem_7rem_9.5rem_minmax(0,1.3fr)]">
            <button onClick={() => setOpen(o.number)} className="text-left text-[0.7rem] uppercase tracking-[0.2em] text-gold-light hover:underline">
              {o.number}
            </button>
            <button onClick={() => setOpen(o.number)} className="order-3 col-span-2 min-w-0 truncate text-left text-sm text-ivory hover:text-gold-light lg:order-none lg:col-span-1">
              {o.name} <span className="text-ivory/45">· {o.city}</span>
            </button>
            <span className="hidden text-[0.78rem] text-ivory/50 lg:block">{shortDateTime(o.createdAt)}</span>
            <span className="hidden text-ivory/85 lg:block">{rupeesFromPaise(o.totalPaise)}</span>
            <span className="justify-self-end lg:justify-self-start">
              <Pill s={o.status} />
            </span>
            <QuickSteps
              o={o}
              onMoved={(to) => {
                setRows((all) =>
                  all
                    ?.map((x) => (x.number === o.number ? { ...x, status: to } : x))
                    .filter((x) => !status || x.status === status) ?? null,
                );
              }}
            />
          </li>
        ))}
      </ul>
      <div className="mt-6 flex gap-3">
        {page > 0 && (
          <Button variant="line" className="text-ivory" onClick={() => setPage((p) => p - 1)}>
            Newer
          </Button>
        )}
        {more && (
          <Button variant="line" className="text-ivory" onClick={() => setPage((p) => p + 1)}>
            Older
          </Button>
        )}
      </div>
      {open && <OrderPanel number={open} onClose={() => setOpen(null)} onChanged={load} />}
    </div>
  );
}

type FullOrder = Extract<Awaited<ReturnType<typeof getOrder>>, { ok: true }>["data"];

function OrderPanel({ number, onClose, onChanged }: { number: string; onClose: () => void; onChanged: () => void }) {
  const [o, setO] = useState<FullOrder | null>(null);
  const [note, setNote] = useState("");
  const [tracking, setTracking] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [version, setVersion] = useState(0);
  useEffect(() => {
    let alive = true;
    getOrder(number).then((r) => {
      if (!alive) return;
      if (r.ok) {
        setO(r.data);
        setTracking(r.data.trackingUrl ?? "");
      } else setError(r.error);
    });
    return () => {
      alive = false;
    };
  }, [number, version]);
  useEffect(() => {
    const k = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", k);
    return () => window.removeEventListener("keydown", k);
  }, [onClose]);
  const load = () => setVersion((v) => v + 1);

  const move = async (to: OrderStatus) => {
    if ((to === "cancelled" || to === "returned") && !confirm(`${ACTION[to]} ${number}? The pieces go back into stock.`)) return;
    setBusy(to);
    setError(null);
    const r = await adminSetStatus({ number, status: to, note: note || undefined, trackingUrl: to === "shipped" ? tracking : undefined });
    setBusy(null);
    if (!r.ok) return setError(r.error);
    setNote("");
    load();
    onChanged();
  };

  return (
    <div className="fixed inset-0 z-[90]" role="dialog" aria-label={`Order ${number}`}>
      <div className="absolute inset-0 bg-black/60" onClick={onClose} />
      <aside className="hb-room hb-room-umber absolute inset-y-0 right-0 w-full max-w-xl overflow-y-auto p-6 md:p-10" data-lenis-prevent>
        <div className="flex items-start justify-between">
          <div>
            <p className="text-[0.62rem] uppercase tracking-[0.35em] text-gold-light">{number}</p>
            {o && <p className="mt-2 text-sm text-ivory/55">{longDate(o.createdAt)} · {o.paymentMethod === "cod" ? "Cash on delivery" : "Online"} · {o.paymentStatus}</p>}
          </div>
          <button onClick={onClose} className="text-[0.62rem] uppercase tracking-[0.3em] text-ivory/60 hover:text-ivory">
            Close
          </button>
        </div>
        {!o ? (
          <p className="mt-10 text-ivory/50">{error ?? "Loading…"}</p>
        ) : (
          <div className="mt-8 space-y-10">
            <div className="flex items-center gap-4">
              <Pill s={o.status as OrderStatus} />
              <span className="font-royal text-3xl italic text-gold-light">{rupeesFromPaise(o.totalPaise)}</span>
            </div>

            <section>
              <h3 className="text-[0.6rem] uppercase tracking-[0.3em] text-ivory/50">Customer</h3>
              <p className="font-serif mt-3 text-xl text-ivory">{o.shipTo.fullName}</p>
              <div className="mt-3 flex flex-wrap gap-4 text-[0.66rem] uppercase tracking-[0.25em]">
                <a href={`tel:${o.shipTo.phone}`} className="hb-link text-gold-light">
                  Call {formatIndianMobile(o.shipTo.phone)}
                </a>
                <a href={`https://wa.me/${o.shipTo.phone.replace(/\D/g, "")}?text=${encodeURIComponent(`Namaste ${o.shipTo.fullName.split(" ")[0]}! This is Hoshitha Boutique about your order ${o.number}.`)}`} target="_blank" rel="noreferrer" className="hb-link text-gold-light">
                  WhatsApp
                </a>
              </div>
              <p className="mt-3 text-sm leading-relaxed text-ivory/65">
                {o.shipTo.line1}
                {o.shipTo.line2 && `, ${o.shipTo.line2}`}
                {o.shipTo.landmark && ` (near ${o.shipTo.landmark})`}
                <br />
                {o.shipTo.city}, {o.shipTo.state} {o.shipTo.pincode}
              </p>
              {o.note && <p className="mt-3 border-l-2 border-gold/50 pl-3 text-sm italic text-ivory/80">“{o.note}”</p>}
            </section>

            <section>
              <h3 className="text-[0.6rem] uppercase tracking-[0.3em] text-ivory/50">Pieces</h3>
              <ul className="mt-3 divide-y divide-ivory/10">
                {o.items.map((it) => {
                  const opts = [it.options.size && `Size ${it.options.size}`, it.options.blouse && (it.options.blouse === "with" ? "With blouse" : "No blouse"), it.options.stitching && "Blouse stitched", it.options.giftWrap && "Gift wrap"].filter(Boolean);
                  return (
                    <li key={it.id} className="flex gap-4 py-4">
                      <span className="relative block h-16 w-12 shrink-0 overflow-hidden bg-[#e7e3dc]">{it.piece && <PieceImage p={it.piece} className="absolute inset-0" />}</span>
                      <div className="min-w-0 flex-1">
                        <p className="text-ivory">
                          {it.name} {it.qty > 1 && <span className="text-gold-light">× {it.qty}</span>}
                        </p>
                        <p className="mt-1 text-[0.75rem] text-ivory/55">{opts.join(" · ")}</p>
                        {it.measurements && (
                          <p className="mt-2 text-[0.75rem] leading-relaxed text-ivory/70">
                            {MEASURES.filter((m) => it.measurements?.[m.key] != null)
                              .map((m) => `${m.label} ${it.measurements?.[m.key]}″`)
                              .join(" · ")}
                            {it.measurements.notes ? ` · “${it.measurements.notes}”` : ""}
                          </p>
                        )}
                      </div>
                    </li>
                  );
                })}
              </ul>
            </section>

            {NEXT[o.status as OrderStatus].length > 0 && (
              <section className="space-y-5">
                <h3 className="text-[0.6rem] uppercase tracking-[0.3em] text-ivory/50">Next step</h3>
                {NEXT[o.status as OrderStatus].includes("shipped") && <Field label="Tracking link (optional)" type="url" placeholder="https://…" value={tracking} onChange={(e) => setTracking(e.target.value)} />}
                <Field label="Note for the history (optional)" value={note} onChange={(e) => setNote(e.target.value)} maxLength={300} placeholder="Confirmed on call, prefers evening delivery…" />
                {error && <Notice>{error}</Notice>}
                <div className="flex flex-wrap gap-3">
                  {NEXT[o.status as OrderStatus].map((s) => (
                    <Button key={s} variant={s === "cancelled" || s === "returned" ? "line" : "gold"} className={s === "cancelled" || s === "returned" ? "text-ivory" : ""} busy={busy === s} onClick={() => move(s)}>
                      {ACTION[s]}
                    </Button>
                  ))}
                </div>
              </section>
            )}

            {o.messages.length > 0 && (
              <section>
                <h3 className="text-[0.6rem] uppercase tracking-[0.3em] text-ivory/50">Messages to the customer</h3>
                <p className="mt-2 text-[0.75rem] text-ivory/40">Sent by themselves at each step. One that fails is tried again, up to five times.</p>
                <ul className="mt-3 space-y-2 text-sm">
                  {o.messages.map((m) => (
                    <li key={m.id} className="flex items-start gap-4" title={m.lastError ?? undefined}>
                      <span className="w-28 shrink-0 text-ivory/45">{shortDateTime(m.sentAt ?? m.createdAt)}</span>
                      <span className="min-w-0 flex-1 text-ivory/80">
                        {m.channel === "sms" ? "SMS" : "Email"} · {STATUS_LABEL[m.event as OrderStatus]}
                        <span className="block truncate text-[0.75rem] text-ivory/45">{m.to}</span>
                        {m.state === "failed" && m.lastError && <span className="block text-[0.72rem] text-rose-300/80">{m.lastError}</span>}
                      </span>
                      <span className={`shrink-0 text-[0.6rem] uppercase tracking-[0.2em] ${m.state === "sent" ? "text-emerald-200" : m.state === "failed" ? "text-rose-300" : "text-gold-light"}`}>
                        {m.state === "sent" ? "Sent" : m.state === "failed" ? `Not sent · ${m.attempts}/5` : "Sending…"}
                      </span>
                    </li>
                  ))}
                </ul>
              </section>
            )}

            <section>
              <h3 className="text-[0.6rem] uppercase tracking-[0.3em] text-ivory/50">History</h3>
              <ul className="mt-3 space-y-2 text-sm">
                {o.events.map((e, i) => (
                  <li key={i} className="flex gap-4">
                    <span className="w-28 shrink-0 text-ivory/45">{shortDateTime(e.at)}</span>
                    <span className="text-ivory/80">
                      {e.status ? STATUS_LABEL[e.status as OrderStatus] : "Note"}
                      {e.note && <span className="block text-[0.78rem] text-ivory/50">{e.note}</span>}
                    </span>
                  </li>
                ))}
              </ul>
            </section>
          </div>
        )}
      </aside>
    </div>
  );
}

/* ───────────── products ───────────── */

type ProductRow = { slug: string; name: string; category: string; pricePaise: number; stock: number; active: boolean; sold: number; added: boolean; edited: boolean; thumb: string | null; deletedAt: string | null };

export function ProductsAdmin() {
  const { data, error, reload } = useLoad(adminProducts);
  // "new" → the Add form; a slug → editing that piece
  const [editing, setEditing] = useState<string | null>(null);
  const [restoring, setRestoring] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  if (error) return <Notice>{error}</Notice>;
  if (!data) return <p className="text-ivory/50">Loading…</p>;
  const { live: rows, deleted } = data as { live: ProductRow[]; deleted: ProductRow[] };
  const changed = () => {
    refreshCatalogue();
    reload();
  };
  return (
    <div>
      <div className="flex flex-col gap-5 md:flex-row md:items-end md:justify-between">
        <p className="max-w-2xl text-sm text-ivory/55">
          Add a new piece with its photos; change a price or the stock right here and press Save; or open <span className="text-gold-light">Edit</span> for its photos and words. Turning “On sale” off shows it as sold out; <span className="text-gold-light">Delete</span> takes it out of the shop. Every change is kept in Activity.
        </p>
        <Button className="shrink-0" onClick={() => setEditing("new")}>
          + Add a new piece
        </Button>
      </div>
      <p className="mt-6 text-[0.72rem] uppercase tracking-[0.25em] text-ivory/40">
        {rows.length} pieces in the shop{deleted.length ? ` · ${deleted.length} deleted` : ""}
      </p>
      <ul className="mt-3 divide-y divide-ivory/10 border-y border-ivory/10">
        {rows.map((p) => (
          <ProductLine key={`${p.slug}-${p.pricePaise}-${p.stock}-${p.active}`} p={p} onSaved={changed} onEdit={() => setEditing(p.slug)} />
        ))}
      </ul>

      {deleted.length > 0 && (
        <section className="mt-14">
          <h3 className="text-[0.6rem] uppercase tracking-[0.3em] text-ivory/50">Deleted pieces</h3>
          <p className="mt-2 text-[0.75rem] text-ivory/40">Not in the shop. Old orders still show them. Restore puts one back on sale.</p>
          <ul className="mt-4 divide-y divide-ivory/10 border-y border-ivory/10">
            {deleted.map((p) => (
              <li key={p.slug} className="flex items-center justify-between gap-4 py-3">
                <span className="text-ivory/60">
                  {p.name} <span className="text-[0.7rem] uppercase tracking-[0.2em] text-ivory/35">· deleted {p.deletedAt ? longDate(p.deletedAt) : ""}</span>
                </span>
                <Button
                  variant="line"
                  className="px-4 py-2 text-ivory"
                  busy={restoring === p.slug}
                  onClick={async () => {
                    setRestoring(p.slug);
                    setActionError(null);
                    const r = await adminRestoreProduct(p.slug);
                    setRestoring(null);
                    if (r.ok) changed();
                    else setActionError(r.error);
                  }}
                >
                  Restore
                </Button>
              </li>
            ))}
          </ul>
          {actionError && <div className="mt-4"><Notice>{actionError}</Notice></div>}
        </section>
      )}
      {editing && <ProductEditor slug={editing === "new" ? undefined : editing} onClose={() => setEditing(null)} onSaved={changed} />}
    </div>
  );
}

function ProductLine({ p, onSaved, onEdit }: { p: ProductRow; onSaved: () => void; onEdit: () => void }) {
  const info = productBySlug(p.slug);
  const [price, setPrice] = useState(String(p.pricePaise / 100));
  const [stock, setStock] = useState(String(p.stock));
  const [active, setActive] = useState(p.active);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; t: string } | null>(null);

  const dirty = Number(price) !== p.pricePaise / 100 || Number(stock) !== p.stock || active !== p.active;
  return (
    <li className="grid grid-cols-[3rem_1fr] items-center gap-x-5 gap-y-4 py-4 md:grid-cols-[3rem_1fr_8rem_6rem_7rem_7rem]">
      <span className="relative block h-16 w-12 overflow-hidden bg-[#e7e3dc]">
        {p.thumb ? (
          // Prefer uploaded thumbnail so edited launch pieces display their new photo
          // eslint-disable-next-line @next/next/no-img-element
          <img src={p.thumb} alt="" className="absolute inset-0 h-full w-full object-cover" />
        ) : (
          info && <PieceImage p={info} className="absolute inset-0" />
        )}
      </span>
      <span>
        <span className="block text-ivory">
          {p.name}
          {p.added && <span className="ml-2 align-middle text-[0.6rem] uppercase tracking-[0.25em] text-gold-light">Added</span>}
          {p.edited && <span className="ml-2 align-middle text-[0.6rem] uppercase tracking-[0.25em] text-ivory/45">Edited</span>}
        </span>
        <span className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[0.7rem] uppercase tracking-[0.2em] text-ivory/45">
          <span>
            {p.category} · {p.sold} sold
          </span>
          <button onClick={onEdit} className="hb-link normal-case tracking-normal text-gold-light">
            Edit
          </button>
          <button
            onClick={async () => {
              if (!confirm(`Delete “${p.name}”?\n\nIt leaves the shop, bags and wishlists. Old orders keep it, and you can restore it from “Deleted pieces” at the bottom of this page.`)) return;
              const r = await adminDeleteProduct(p.slug);
              if (!r.ok) return setMsg({ ok: false, t: r.error });
              onSaved();
            }}
            className="normal-case tracking-normal text-ivory/45 underline-offset-4 hover:text-[#f2a7ae] hover:underline"
          >
            Delete
          </button>
        </span>
      </span>
      <label className="col-start-2 flex items-center gap-2 border-b border-ivory/20 md:col-start-auto">
        <span className="text-ivory/50">₹</span>
        <input aria-label={`Price of ${p.name}`} inputMode="numeric" value={price} onChange={(e) => setPrice(e.target.value.replace(/\D/g, ""))} className="w-full bg-transparent py-2 text-ivory outline-none" />
      </label>
      <label className="col-start-2 flex items-center gap-2 border-b border-ivory/20 md:col-start-auto">
        <span className="text-[0.6rem] uppercase tracking-[0.2em] text-ivory/50">Stock</span>
        <input aria-label={`Stock of ${p.name}`} inputMode="numeric" value={stock} onChange={(e) => setStock(e.target.value.replace(/\D/g, ""))} className={`w-full bg-transparent py-2 outline-none ${Number(stock) === 0 ? "text-[#f2a7ae]" : "text-ivory"}`} />
      </label>
      <label className="col-start-2 flex cursor-pointer items-center gap-2 text-sm text-ivory/75 md:col-start-auto">
        <input type="checkbox" checked={active} onChange={(e) => setActive(e.target.checked)} className="h-4 w-4 accent-[#c9a45c]" />
        On sale
      </label>
      <span className="col-start-2 md:col-start-auto">
        <Button
          variant={dirty ? "gold" : "line"}
          className={`px-4 py-2.5 ${dirty ? "" : "text-ivory/50"}`}
          disabled={!dirty || price === "" || stock === ""}
          busy={busy}
          onClick={async () => {
            setBusy(true);
            const r = await adminUpdateProduct({ slug: p.slug, price: Number(price), stock: Number(stock), active });
            setBusy(false);
            setMsg(r.ok ? { ok: true, t: "Saved" } : { ok: false, t: r.error });
            if (r.ok) onSaved();
          }}
        >
          Save
        </Button>
        {msg && <span className={`ml-3 text-[0.72rem] ${msg.ok ? "text-gold-light" : "text-[#f2a7ae]"}`}>{msg.t}</span>}
      </span>
    </li>
  );
}

/* ───────────── customers ───────────── */

type CustomerRow = { id: string; name: string; email: string | null; phone: string | null; role: string | null; createdAt: string; orders: number; total: number; last: string | null };

export function CustomersAdmin() {
  const [q, setQ] = useState("");
  const [page, setPage] = useState(0);
  const [rows, setRows] = useState<CustomerRow[] | null>(null);
  const [more, setMore] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const reqId = useRef(0);
  useEffect(() => {
    const id = setTimeout(async () => {
      const mine = ++reqId.current;
      const r = await adminCustomers({ q: q || undefined, page });
      if (mine !== reqId.current) return;
      if (r.ok) {
        setError(null);
        setRows(r.data.rows as CustomerRow[]);
        setMore(r.data.more);
      } else setError(r.error);
    }, q ? 300 : 0);
    return () => clearTimeout(id);
  }, [q, page]);
  return (
    <div>
      <Field label="Search" placeholder="Name, email or phone" value={q} onChange={(e) => (setQ(e.target.value), setPage(0))} className="md:w-80" />
      {error && <div className="mt-6"><Notice>{error}</Notice></div>}
      <ul className="mt-8 divide-y divide-ivory/10 border-y border-ivory/10">
        {rows === null && <li className="py-6 text-ivory/50">Loading…</li>}
        {rows?.map((c) => (
          <li key={c.id} className="grid grid-cols-[1fr_auto] gap-x-6 gap-y-1 py-4 md:grid-cols-[1.2fr_1fr_8rem_8rem_8rem]">
            <span className="text-ivory">
              {c.name || <span className="text-ivory/40">No name yet</span>}
              {c.role === "admin" && <span className="ml-2 text-[0.6rem] uppercase tracking-[0.25em] text-gold-light">Staff</span>}
            </span>
            <span className="text-sm text-ivory/60">{[c.phone && formatIndianMobile(c.phone), c.email].filter(Boolean).join(" · ")}</span>
            <span className="text-sm text-ivory/60">
              {c.orders} {c.orders === 1 ? "order" : "orders"}
            </span>
            <span className="text-sm text-gold-light">{c.total ? rupeesFromPaise(c.total) : "—"}</span>
            <span className="hidden text-[0.78rem] text-ivory/45 md:block">since {longDate(c.createdAt)}</span>
          </li>
        ))}
      </ul>
      <div className="mt-6 flex gap-3">
        {page > 0 && (
          <Button variant="line" className="text-ivory" onClick={() => setPage((p) => p - 1)}>
            Newer
          </Button>
        )}
        {more && (
          <Button variant="line" className="text-ivory" onClick={() => setPage((p) => p + 1)}>
            Older
          </Button>
        )}
      </div>
    </div>
  );
}

/* ───────────── activity ───────────── */

export function ActivityAdmin() {
  const { data, error } = useLoad(adminAudit);
  if (error) return <Notice>{error}</Notice>;
  if (!data) return <p className="text-ivory/50">Loading…</p>;
  const say = (r: (typeof data)[number]) => {
    const d = (r.data ?? {}) as Record<string, unknown>;
    if (r.action === "order.status") return `${r.entityId}: ${String(d.from)} → ${String(d.to)}${d.note ? ` (“${String(d.note)}”)` : ""}`;
    if (r.action === "product.update") {
      const a = (d.after ?? {}) as Record<string, unknown>;
      const b = (d.before ?? {}) as Record<string, unknown>;
      return `${r.entityId}: ${["price", "stock", "active"]
        .filter((k) => a[k] !== undefined && a[k] !== b[k])
        .map((k) => `${k} ${String(b[k])} → ${String(a[k])}`)
        .join(", ") || "saved"}`;
    }
    if (r.action === "product.add") return `Added piece “${String(d.name ?? r.entityId)}” (${r.entityId}) · ₹${String(d.price ?? "")} · stock ${String(d.stock ?? "")}`;
    if (r.action === "product.edit") return `Edited piece “${String(d.name ?? r.entityId)}” (${r.entityId}) · ₹${String(d.price ?? "")} · stock ${String(d.stock ?? "")}`;
    if (r.action === "product.delete") return `Deleted piece “${String(d.name ?? r.entityId)}” (${r.entityId})`;
    if (r.action === "product.restore") return `Restored piece “${String(d.name ?? r.entityId)}” (${r.entityId})`;
    if (r.action === "account.deleted") return `Customer account deleted (${r.entityId ?? ""})`;
    if (r.action.startsWith("staff.")) return r.action === "staff.granted" ? "Given staff access (settings list)" : "Staff access removed (settings list)";
    return `${r.action} ${r.entityId ?? ""}`;
  };
  return (
    <ul className="divide-y divide-ivory/10 border-y border-ivory/10">
      {data.length === 0 && <li className="py-6 text-ivory/50">Nothing yet.</li>}
      {data.map((r, i) => (
        <li key={i} className="grid gap-1 py-3 text-sm md:grid-cols-[9rem_10rem_1fr]">
          <span className="text-ivory/45">{shortDateTime(r.at)}</span>
          <span className="text-gold-light/90">{r.by || (r.byPhone ? formatIndianMobile(r.byPhone) : "System")}</span>
          <span className="text-ivory/80">{say(r)}</span>
        </li>
      ))}
    </ul>
  );
}
