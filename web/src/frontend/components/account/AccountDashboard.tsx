"use client";

import Link from "next/link";
import { useEffect, useState, useSyncExternalStore } from "react";
import { useRouter } from "next/navigation";
import { authClient } from "@/frontend/auth-client";
import { formatIndianMobile, normalizeIndianMobile } from "@/shared/phone";
import { MEASURES } from "@/shared/india";
import { STATUS_LABEL, deviceName, longDate, rupeesFromPaise, shortDateTime, type OrderStatus } from "@/shared/orders";
import { addEmailAndPassword, deleteAddress, deleteMeasurement, deleteMyAccount, getAccount } from "@/backend/actions/account";
import { Button, Field, Notice } from "@/frontend/components/ui/Form";
import { AddressForm, MeasurementForm, type AddressRow, type MeasurementRow } from "./Forms";
import PieceImage from "@/frontend/components/product/PieceImage";
import { useProductLookup } from "@/frontend/state/live";

type Account = {
  viewer: { name: string; email: string | null; phone: string | null; isStaff: boolean };
  hasPassword: boolean;
  addresses: AddressRow[];
  measurements: MeasurementRow[];
  orders: { number: string; status: OrderStatus; totalPaise: number; createdAt: string; pieces: number; firstSlug: string }[];
};

const TABS = [
  ["orders", "Orders"],
  ["addresses", "Addresses"],
  ["measurements", "Blouse measurements"],
  ["profile", "Profile & security"],
] as const;
type Tab = (typeof TABS)[number][0];

/** The customer's own room: orders, addresses, measurements, and how she signs in. */
export default function AccountDashboard({ initial }: { initial: Account }) {
  const [a, setA] = useState(initial);
  // the tab lives in the address (#addresses …), so a link or a refresh lands on it
  const hash = useSyncExternalStore(
    (cb) => (window.addEventListener("hashchange", cb), () => window.removeEventListener("hashchange", cb)),
    () => location.hash.slice(1),
    () => "",
  );
  const [chosen, setChosen] = useState<Tab | null>(null);
  const tab: Tab = chosen ?? (TABS.some(([k]) => k === hash) ? (hash as Tab) : "orders");
  const refresh = async () => {
    const r = await getAccount();
    if (r.ok) setA(r.data as Account);
  };
  const go = (t: Tab) => {
    setChosen(t);
    history.replaceState(null, "", `#${t}`);
  };
  const first = a.viewer.name.split(" ")[0];

  return (
    <main className="hb-room hb-room-umber min-h-screen px-5 pb-28 pt-32 md:px-[6vw] md:pt-40" data-tone="dark">
      <header className="flex flex-col gap-6 md:flex-row md:items-end md:justify-between">
        <div>
          <p className="text-[0.6rem] uppercase tracking-[0.45em] text-gold-light">Your account</p>
          <h1 className="font-royal mt-4 text-[clamp(2.4rem,5vw,4.4rem)] uppercase italic leading-[0.95] text-ivory">{first ? `Namaste, ${first}` : "Namaste"}</h1>
          <p className="mt-4 text-sm text-ivory/55">{[a.viewer.phone && formatIndianMobile(a.viewer.phone), a.viewer.email].filter(Boolean).join(" · ")}</p>
        </div>
        <div className="flex flex-wrap items-center gap-3 self-start md:self-auto">
          {a.viewer.isStaff && (
            <Link href="/admin" className="hb-oval border-gold/50 text-gold-light hover:bg-gold-light hover:text-noir">
              Open the back office
            </Link>
          )}
          <SignOut />
        </div>
      </header>

      <nav className="mt-12 flex gap-7 overflow-x-auto border-b border-ivory/10 [scrollbar-width:none]" role="tablist">
        {TABS.map(([k, label]) => (
          <button key={k} role="tab" aria-selected={tab === k} onClick={() => go(k)} className={`-mb-px shrink-0 border-b-2 pb-4 text-[0.66rem] uppercase tracking-[0.28em] transition-colors ${tab === k ? "border-gold-light text-gold-light" : "border-transparent text-ivory/50 hover:text-ivory"}`}>
            {label}
            {k === "orders" && a.orders.length > 0 && <span className="ml-2 text-ivory/40">{a.orders.length}</span>}
          </button>
        ))}
      </nav>

      <section className="mt-12">
        {tab === "orders" && <Orders orders={a.orders} />}
        {tab === "addresses" && <Addresses rows={a.addresses} viewer={a.viewer} onChange={refresh} />}
        {tab === "measurements" && <Measurements rows={a.measurements} onChange={refresh} />}
        {tab === "profile" && <Profile a={a} onChange={refresh} />}
      </section>
    </main>
  );
}

/** "Sign out" — always at hand at the top of the account, not only under security. */
function SignOut() {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  return (
    <button
      type="button"
      disabled={busy}
      onClick={async () => {
        setBusy(true);
        await authClient.signOut().catch(() => {});
        router.refresh();
      }}
      className="hb-oval text-ivory/85 hover:bg-ivory hover:text-noir disabled:opacity-50"
    >
      {busy ? "Signing out…" : "Sign out"}
    </button>
  );
}

/* ───────────── orders ───────────── */

function Orders({ orders }: { orders: Account["orders"] }) {
  const find = useProductLookup();
  if (!orders.length)
    return (
      <div className="max-w-md">
        <p className="font-serif text-3xl italic text-ivory/80">No orders yet.</p>
        <p className="mt-3 text-sm text-ivory/55">When you order, you can follow every step of the journey here.</p>
        <Link href="/collection" className="hb-oval mt-8 inline-flex text-gold-light hover:bg-gold-light hover:text-noir">
          Enter the collection
        </Link>
      </div>
    );
  return (
    <ul className="divide-y divide-ivory/10 border-y border-ivory/10">
      {orders.map((o) => {
        const p = find(o.firstSlug);
        return (
          <li key={o.number}>
            <Link href={`/account/orders/${o.number}`} className="group flex items-center gap-5 py-5 md:gap-8">
              <span className="relative block h-20 w-16 shrink-0 overflow-hidden bg-[#e7e3dc] md:h-24 md:w-20">{p && <PieceImage p={p} className="absolute inset-0" />}</span>
              <span className="min-w-0 flex-1">
                <span className="block text-[0.62rem] uppercase tracking-[0.3em] text-gold-light">{o.number}</span>
                <span className="font-serif mt-1 block truncate text-xl text-ivory">
                  {p?.name ?? "Your order"}
                  {o.pieces > 1 && <span className="text-ivory/50"> and {o.pieces - 1} more</span>}
                </span>
                <span className="mt-1 block text-[0.78rem] text-ivory/50">{longDate(o.createdAt)}</span>
              </span>
              <span className="hidden text-right sm:block">
                <span className={`block text-[0.62rem] uppercase tracking-[0.25em] ${o.status === "cancelled" ? "text-ivory/40" : "text-ivory/80"}`}>{STATUS_LABEL[o.status]}</span>
                <span className="mt-1 block text-gold-light">{rupeesFromPaise(o.totalPaise)}</span>
              </span>
              <span className="text-gold-light/70 transition-transform group-hover:translate-x-1">→</span>
            </Link>
          </li>
        );
      })}
    </ul>
  );
}

/* ───────────── addresses ───────────── */

function Addresses({ rows, viewer, onChange }: { rows: AddressRow[]; viewer: Account["viewer"]; onChange: () => Promise<void> }) {
  const [editing, setEditing] = useState<AddressRow | "new" | null>(rows.length ? null : "new");
  const [err, setErr] = useState<string | null>(null);
  if (editing)
    return (
      <div className="max-w-3xl">
        <p className="font-serif mb-8 text-2xl text-ivory">{editing === "new" ? "A new address" : "Edit address"}</p>
        <AddressForm
          initial={editing === "new" ? null : editing}
          defaultName={viewer.name}
          defaultPhone={viewer.phone}
          onSaved={async () => {
            await onChange();
            setEditing(null);
          }}
          onCancel={rows.length ? () => setEditing(null) : undefined}
        />
      </div>
    );
  return (
    <div>
      <div className="grid gap-5 md:grid-cols-2 xl:grid-cols-3">
        {rows.map((r) => (
          <article key={r.id} className="border border-ivory/12 bg-black/15 p-6">
            <p className="flex items-center gap-3 text-[0.6rem] uppercase tracking-[0.3em] text-gold-light">
              {r.label}
              {r.isDefault && <span className="border border-gold/40 px-2 py-0.5 text-[0.6rem]">Usual</span>}
            </p>
            <p className="font-serif mt-3 text-xl text-ivory">{r.fullName}</p>
            <p className="mt-2 text-sm leading-relaxed text-ivory/65">
              {r.line1}
              {r.line2 && `, ${r.line2}`}
              <br />
              {r.landmark && (
                <>
                  Near {r.landmark}
                  <br />
                </>
              )}
              {r.city}, {r.state} {r.pincode}
              <br />
              {formatIndianMobile(r.phone)}
            </p>
            <div className="mt-5 flex gap-5 text-[0.62rem] uppercase tracking-[0.28em]">
              <button onClick={() => setEditing(r)} className="hb-link text-ivory/80">
                Edit
              </button>
              <button
                onClick={async () => {
                  if (!confirm("Remove this address?")) return;
                  setErr(null);
                  const res = await deleteAddress(r.id);
                  if (!res.ok) return setErr(res.error);
                  await onChange();
                }}
                className="hb-link text-ivory/50"
              >
                Remove
              </button>
            </div>
          </article>
        ))}
      </div>
      {err && <div className="mt-5"><Notice>{err}</Notice></div>}
      <Button variant="line" className="mt-8 text-ivory" onClick={() => setEditing("new")}>
        Add an address
      </Button>
    </div>
  );
}

/* ───────────── measurements ───────────── */

function Measurements({ rows, onChange }: { rows: MeasurementRow[]; onChange: () => Promise<void> }) {
  const [editing, setEditing] = useState<MeasurementRow | "new" | null>(null);
  const [err, setErr] = useState<string | null>(null);
  if (editing)
    return (
      <div className="max-w-4xl">
        <p className="font-serif mb-8 text-2xl text-ivory">{editing === "new" ? "New measurements" : "Edit measurements"}</p>
        <MeasurementForm
          initial={editing === "new" ? null : editing}
          onSaved={async () => {
            await onChange();
            setEditing(null);
          }}
          onCancel={() => setEditing(null)}
        />
      </div>
    );
  return (
    <div>
      {!rows.length && (
        <div className="mb-8 max-w-lg">
          <p className="font-serif text-3xl italic text-ivory/80">Measure once, wear for years.</p>
          <p className="mt-3 text-sm leading-relaxed text-ivory/55">Save your blouse measurements here and choose blouse stitching on any saree — our tailors will use them. Ask someone to help, keep the tape snug but not tight, and measure in inches.</p>
        </div>
      )}
      <div className="grid gap-5 md:grid-cols-2 xl:grid-cols-3">
        {rows.map((r) => (
          <article key={r.id} className="border border-ivory/12 bg-black/15 p-6">
            <p className="flex items-center gap-3 text-[0.6rem] uppercase tracking-[0.3em] text-gold-light">
              {r.label}
              {r.isDefault && <span className="border border-gold/40 px-2 py-0.5 text-[0.6rem]">Default</span>}
            </p>
            <dl className="mt-4 grid grid-cols-2 gap-x-6 gap-y-2 text-sm">
              {MEASURES.filter((m) => r[m.key] != null).map((m) => (
                <div key={m.key} className="flex justify-between gap-3 border-b border-ivory/5 pb-1">
                  <dt className="text-ivory/55">{m.label}</dt>
                  <dd className="text-ivory">{r[m.key]}″</dd>
                </div>
              ))}
            </dl>
            {r.notes && <p className="mt-3 text-[0.8rem] italic text-ivory/55">{r.notes}</p>}
            <div className="mt-5 flex gap-5 text-[0.62rem] uppercase tracking-[0.28em]">
              <button onClick={() => setEditing(r)} className="hb-link text-ivory/80">
                Edit
              </button>
              <button
                onClick={async () => {
                  if (!confirm("Remove these measurements?")) return;
                  setErr(null);
                  const res = await deleteMeasurement(r.id);
                  if (!res.ok) return setErr(res.error);
                  await onChange();
                }}
                className="hb-link text-ivory/50"
              >
                Remove
              </button>
            </div>
          </article>
        ))}
      </div>
      {err && <div className="mt-5"><Notice>{err}</Notice></div>}
      <Button variant="line" className="mt-8 text-ivory" onClick={() => setEditing("new")}>
        {rows.length ? "Add another set" : "Add my measurements"}
      </Button>
    </div>
  );
}

/* ───────────── profile & security ───────────── */

function Profile({ a, onChange }: { a: Account; onChange: () => Promise<void> }) {
  const router = useRouter();
  return (
    <div className="grid gap-16 lg:grid-cols-2">
      <div className="space-y-14">
        <NameCard name={a.viewer.name} onChange={onChange} />
        <PhoneCard phone={a.viewer.phone} onChange={onChange} />
        {a.viewer.email && a.hasPassword ? <PasswordCard email={a.viewer.email} /> : <AddEmailCard onChange={onChange} />}
      </div>
      <div className="space-y-14">
        <Devices />
        <div>
          <h2 className="text-[0.62rem] uppercase tracking-[0.35em] text-gold-light">Sign out</h2>
          <p className="mt-3 text-sm text-ivory/55">You stay signed in on this device for 60 days from your last visit. Sign out on a shared phone or computer.</p>
          <Button
            variant="line"
            className="mt-6 text-ivory"
            onClick={async () => {
              await authClient.signOut();
              router.refresh();
            }}
          >
            Sign out of this device
          </Button>
        </div>
        <DeleteAccount />
      </div>
    </div>
  );
}

/** Leaving Hoshitha — asked twice, explained plainly. */
function DeleteAccount() {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [word, setWord] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  return (
    <div>
      <h2 className="text-[0.62rem] uppercase tracking-[0.35em] text-ivory/50">Delete my account</h2>
      {!open ? (
        <button onClick={() => setOpen(true)} className="hb-link mt-4 text-[0.78rem] text-ivory/55">
          I want to delete my account
        </button>
      ) : (
        <div className="mt-4 space-y-5 border border-[#e88d96]/30 p-5">
          <p className="text-sm leading-relaxed text-ivory/70">This removes your sign-in, addresses, blouse measurements, bag and wishlist. Your past orders stay in our books, as the law asks of a shop, but are no longer linked to you. It cannot be undone.</p>
          <Field label="Type DELETE to confirm" value={word} onChange={(e) => setWord(e.target.value)} autoComplete="off" />
          {err && <Notice>{err}</Notice>}
          <div className="flex flex-wrap gap-3">
            <Button
              variant="line"
              className="border-[#e88d96]/60 text-[#f2c1c6]"
              busy={busy}
              disabled={word.trim().toUpperCase() !== "DELETE"}
              onClick={async () => {
                setBusy(true);
                setErr(null);
                const r = await deleteMyAccount();
                if (!r.ok) {
                  setBusy(false);
                  return setErr(r.error);
                }
                await authClient.signOut().catch(() => {});
                router.refresh();
              }}
            >
              Delete my account
            </Button>
            <Button type="button" variant="line" className="text-ivory" onClick={() => (setOpen(false), setWord(""))}>
              Keep it
            </Button>
          </div>
        </div>
      )}
    </div>
  );
}

function NameCard({ name, onChange }: { name: string; onChange: () => Promise<void> }) {
  const [v, setV] = useState(name);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; t: string } | null>(null);
  return (
    <form
      onSubmit={async (e) => {
        e.preventDefault();
        if (v.trim().length < 2) return setMsg({ ok: false, t: "Please enter your name." });
        setBusy(true);
        const { error } = await authClient.updateUser({ name: v.trim() });
        setBusy(false);
        setMsg(error ? { ok: false, t: error.message || "Could not save." } : { ok: true, t: "Saved." });
        if (!error) await onChange();
      }}
    >
      <h2 className="text-[0.62rem] uppercase tracking-[0.35em] text-gold-light">Your name</h2>
      <div className="mt-5 flex items-end gap-4">
        <Field label="Name" name="name" autoComplete="name" value={v} onChange={(e) => setV(e.target.value)} className="flex-1" required minLength={2} maxLength={60} />
        <Button busy={busy} variant="line" className="text-ivory">
          Save
        </Button>
      </div>
      {msg && (
        <div className="mt-4">
          <Notice kind={msg.ok ? "ok" : "error"}>{msg.t}</Notice>
        </div>
      )}
    </form>
  );
}

/** Add (or change) the mobile number: proven by a code, then it can be used to sign in. */
function PhoneCard({ phone, onChange }: { phone: string | null; onChange: () => Promise<void> }) {
  const [open, setOpen] = useState(false);
  const [raw, setRaw] = useState("");
  const [sentTo, setSentTo] = useState<string | null>(null);
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  return (
    <div>
      <h2 className="text-[0.62rem] uppercase tracking-[0.35em] text-gold-light">Mobile number</h2>
      {phone && !open ? (
        <div className="mt-4 flex flex-wrap items-baseline gap-4">
          <p className="font-serif text-2xl text-ivory">{formatIndianMobile(phone)}</p>
          <span className="text-[0.6rem] uppercase tracking-[0.25em] text-gold-light/80">✓ Verified</span>
          <button onClick={() => setOpen(true)} className="hb-link text-[0.62rem] uppercase tracking-[0.25em] text-ivory/60">
            Change
          </button>
        </div>
      ) : !open ? (
        <div className="mt-4">
          <p className="text-sm text-ivory/55">Add your mobile to sign in with a code, and for delivery updates.</p>
          <Button variant="line" className="mt-5 text-ivory" onClick={() => setOpen(true)}>
            Add mobile number
          </Button>
        </div>
      ) : (
        <form
          className="mt-5 space-y-6"
          onSubmit={async (e) => {
            e.preventDefault();
            setErr(null);
            if (!sentTo) {
              const p = normalizeIndianMobile(raw);
              if (!p) return setErr("Please enter a 10-digit Indian mobile number.");
              setBusy(true);
              const { error } = await authClient.phoneNumber.sendOtp({ phoneNumber: p });
              setBusy(false);
              if (error) return setErr(error.status === 429 ? "Too many codes — please wait a minute." : error.message || "Could not send the code.");
              setSentTo(p);
              return;
            }
            setBusy(true);
            const { error } = await authClient.phoneNumber.verify({ phoneNumber: sentTo, code, updatePhoneNumber: true });
            setBusy(false);
            if (error) return setErr(error.message || "That code is not right.");
            setOpen(false);
            setSentTo(null);
            await onChange();
          }}
        >
          {!sentTo ? (
            <Field label="Mobile number" type="tel" autoComplete="tel-national" inputMode="tel" prefix="+91" value={raw} onChange={(e) => setRaw(e.target.value)} required autoFocus />
          ) : (
            <Field label={`Code sent to ${formatIndianMobile(sentTo)}`} autoComplete="one-time-code" inputMode="numeric" maxLength={6} value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, ""))} required autoFocus />
          )}
          {err && <Notice>{err}</Notice>}
          <div className="flex gap-3">
            <Button busy={busy}>{sentTo ? "Verify" : "Send code"}</Button>
            <Button type="button" variant="line" className="text-ivory" onClick={() => (setOpen(false), setSentTo(null))}>
              Cancel
            </Button>
          </div>
        </form>
      )}
    </div>
  );
}

function PasswordCard({ email }: { email: string }) {
  const [cur, setCur] = useState("");
  const [next, setNext] = useState("");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; t: string } | null>(null);
  return (
    <form
      onSubmit={async (e) => {
        e.preventDefault();
        setBusy(true);
        const { error } = await authClient.changePassword({ currentPassword: cur, newPassword: next, revokeOtherSessions: true });
        setBusy(false);
        setMsg(error ? { ok: false, t: error.code === "INVALID_PASSWORD" ? "Your current password is not right." : error.message || "Could not change the password." } : { ok: true, t: "Password changed. Other devices have been signed out." });
        if (!error) {
          setCur("");
          setNext("");
        }
      }}
      className="space-y-6"
    >
      <h2 className="text-[0.62rem] uppercase tracking-[0.35em] text-gold-light">Email & password</h2>
      <p className="font-serif text-2xl text-ivory">{email}</p>
      <input type="email" name="username" autoComplete="username" value={email} readOnly hidden />
      <Field label="Current password" type="password" autoComplete="current-password" value={cur} onChange={(e) => setCur(e.target.value)} required />
      <Field label="New password" type="password" autoComplete="new-password" minLength={8} maxLength={128} value={next} onChange={(e) => setNext(e.target.value)} required hint="At least 8 characters." />
      {msg && <Notice kind={msg.ok ? "ok" : "error"}>{msg.t}</Notice>}
      <Button busy={busy} variant="line" className="text-ivory">
        Change password
      </Button>
    </form>
  );
}

/** A phone-only customer adds an email and password as a second way in. */
function AddEmailCard({ onChange }: { onChange: () => Promise<void> }) {
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; t: string } | null>(null);
  return (
    <form
      onSubmit={async (e) => {
        e.preventDefault();
        setBusy(true);
        const r = await addEmailAndPassword({ email, password });
        setBusy(false);
        setMsg(r.ok ? { ok: true, t: "Added. You can now also sign in with your email and password." } : { ok: false, t: r.error });
        if (r.ok) await onChange();
      }}
      className="space-y-6"
    >
      <h2 className="text-[0.62rem] uppercase tracking-[0.35em] text-gold-light">Email & password</h2>
      <p className="text-sm text-ivory/55">Optional: add an email and password as a second way to sign in, and to receive your receipts.</p>
      <Field label="Email" type="email" autoComplete="username email" value={email} onChange={(e) => setEmail(e.target.value.trim())} required />
      <Field label="Choose a password" type="password" autoComplete="new-password" minLength={8} maxLength={128} value={password} onChange={(e) => setPassword(e.target.value)} required hint="At least 8 characters." />
      {msg && <Notice kind={msg.ok ? "ok" : "error"}>{msg.t}</Notice>}
      <Button busy={busy} variant="line" className="text-ivory">
        Add email & password
      </Button>
    </form>
  );
}

/** Where she is signed in — and a way to sign out of the others (a lost phone, a shared computer). */
function Devices() {
  const [list, setList] = useState<{ id: string; token: string; userAgent?: string | null; updatedAt: Date; createdAt: Date }[] | null>(null);
  const [current, setCurrent] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [version, setVersion] = useState(0);
  useEffect(() => {
    let alive = true;
    Promise.all([authClient.listSessions(), authClient.getSession()])
      .then(([{ data, error }, s]) => {
        if (!alive) return;
        if (error) {
          setErr("Could not load your active devices right now.");
          setList([]);
          return;
        }
        setErr(null);
        setList((data as typeof list) ?? []);
        setCurrent(s.data?.session.token ?? null);
      })
      .catch(() => {
        if (!alive) return;
        setErr("Could not load your active devices right now.");
        setList([]);
      });
    return () => {
      alive = false;
    };
  }, [version]);
  return (
    <div>
      <h2 className="text-[0.62rem] uppercase tracking-[0.35em] text-gold-light">Signed in on</h2>
      {err && <div className="mt-4"><Notice>{err}</Notice></div>}
      <ul className="mt-5 divide-y divide-ivory/10 border-y border-ivory/10">
        {list === null && <li className="py-4 text-sm text-ivory/50">Loading…</li>}
        {list?.map((s) => (
          <li key={s.id} className="flex items-baseline justify-between gap-4 py-4">
            <span className="text-ivory">
              {deviceName(s.userAgent)}
              {s.token === current && <span className="ml-3 text-[0.6rem] uppercase tracking-[0.25em] text-gold-light">This device</span>}
            </span>
            <span className="shrink-0 text-[0.75rem] text-ivory/45">last seen {shortDateTime(s.updatedAt)}</span>
          </li>
        ))}
      </ul>
      {list && list.length > 1 && (
        <Button
          variant="line"
          busy={busy}
          className="mt-6 text-ivory"
          onClick={async () => {
            setBusy(true);
            await authClient.revokeOtherSessions();
            setBusy(false);
            setVersion((v) => v + 1);
          }}
        >
          Sign out of all other devices
        </Button>
      )}
    </div>
  );
}
