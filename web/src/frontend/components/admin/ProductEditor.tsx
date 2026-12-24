"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { Button, Field, Notice } from "@/frontend/components/ui/Form";
import { COLOURS, LEHENGA_SIZES, OCCASIONS, WEAVES, type CategoryId, type ColourFamily, type Occasion, type Photo, type WeaveId } from "@/shared/catalog";
import { adminDeleteProduct, adminProductForEditing, adminSaveProduct } from "@/backend/actions/admin";
import Media from "@/frontend/components/media/Media";
import type { AssetId } from "@/shared/assets";
import { refreshCatalogue } from "@/frontend/state/live";

/**
 * Add a new piece to the shop — or change one added before — in one panel, mostly by
 * tapping: drop the photos in, choose what it is, its colour and occasions, type the name,
 * price and a few words, and save. It appears in the collection straight away.
 */

type Draft = {
  name: string;
  category: CategoryId;
  weave: WeaveId | null;
  price: string;
  stock: string;
  colour: string;
  colourFamily: ColourFamily | null;
  occasions: Occasion[];
  blurb: string;
  details: string;
  sizes: string[];
  photos: Photo[];
  active: boolean;
};

const EMPTY: Draft = { name: "", category: "silk", weave: null, price: "", stock: "1", colour: "", colourFamily: null, occasions: ["festive"], blurb: "", details: "", sizes: LEHENGA_SIZES, photos: [], active: true };

const KINDS: { id: CategoryId; label: string }[] = [
  { id: "silk", label: "Silk saree" },
  { id: "daily", label: "Daily wear" },
  { id: "lehenga", label: "Lehenga" },
];

function Chip({ on, onClick, children }: { on: boolean; onClick: () => void; children: React.ReactNode }) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-pressed={on}
      className={`border px-4 py-2 text-[0.75rem] tracking-[0.04em] transition-colors ${on ? "border-gold-light bg-gold-light text-noir" : "border-ivory/25 text-ivory/75 hover:border-gold-light/70 hover:text-ivory"}`}
    >
      {children}
    </button>
  );
}

function Label({ children, hint }: { children: React.ReactNode; hint?: string }) {
  return (
    <p className="text-[0.6rem] uppercase tracking-[0.3em] text-ivory/55">
      {children}
      {hint && <span className="ml-2 normal-case tracking-normal text-ivory/35">{hint}</span>}
    </p>
  );
}

type Upload = { key: string; name: string; preview: string; error?: string };

export default function ProductEditor({ slug, onClose, onSaved }: { slug?: string; onClose: () => void; onSaved: () => void }) {
  const [d, setD] = useState<Draft>(EMPTY);
  const [loading, setLoading] = useState(!!slug);
  const [uploads, setUploads] = useState<Upload[]>([]);
  const [drag, setDrag] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState<string | null>(null);
  /** a launch piece's generated photo, shown until uploads replace it */
  const [launchImage, setLaunchImage] = useState<AssetId | null>(null);
  const [isLaunch, setIsLaunch] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const previewUrls = useRef<Set<string>>(new Set());
  const set = <K extends keyof Draft>(k: K, v: Draft[K]) => setD((x) => ({ ...x, [k]: v }));

  // Release object URLs on unmount to avoid leaking memory
  useEffect(() => {
    const urls = previewUrls.current;
    return () => {
      for (const u of urls) URL.revokeObjectURL(u);
      urls.clear();
    };
  }, []);

  // editing: fill the form with the piece as it is
  useEffect(() => {
    if (!slug) return;
    let alive = true;
    adminProductForEditing(slug).then((r) => {
      if (!alive) return;
      setLoading(false);
      if (!r.ok) return setError(r.error);
      const p = r.data;
      setLaunchImage(p.launchImage);
      setIsLaunch(!p.added);
      setD({
        name: p.name,
        category: p.category,
        weave: p.weave ?? null,
        price: String(p.price),
        stock: String(p.stock),
        colour: p.colour,
        colourFamily: p.colourFamily,
        occasions: p.occasions,
        blurb: p.blurb,
        details: p.details.join("\n"),
        sizes: p.sizes.length ? p.sizes : LEHENGA_SIZES,
        photos: p.photos ?? [],
        active: p.active,
      });
    });
    return () => {
      alive = false;
    };
  }, [slug]);

  useEffect(() => {
    const k = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", k);
    return () => window.removeEventListener("keydown", k);
  }, [onClose]);

  /** Each photo uploads on its own; enforces the 8-photo limit BEFORE uploading and revokes object URLs. */
  const addFiles = (files: FileList | File[]) => {
    const list = [...files].filter((f) => f.type.startsWith("image/") || /\.(jpe?g|png|webp|heic|avif)$/i.test(f.name));
    if (!list.length) return setError("Those files are not photos. Please choose JPG, PNG or WebP pictures.");
    const pendingCount = uploads.filter((u) => !u.error).length;
    const remaining = Math.max(0, 8 - d.photos.length - pendingCount);
    if (remaining === 0) return setError("You can add up to 8 photos per piece.");
    const selected = list.slice(0, remaining);
    if (list.length > remaining) setError(`Only ${remaining} more photo${remaining === 1 ? "" : "s"} can be added (max 8).`);
    else setError(null);

    for (const f of selected) {
      const key = `${f.name}-${f.size}-${Math.random()}`;
      const preview = URL.createObjectURL(f);
      previewUrls.current.add(preview);
      setUploads((u) => [...u, { key, name: f.name, preview }]);
      const body = new FormData();
      body.append("photo", f);
      fetch("/api/admin/photos", { method: "POST", body })
        .then(async (r) => {
          const j = await r.json().catch(() => ({ error: "The upload did not finish." }));
          if (!r.ok) throw new Error(j.error ?? "The upload did not finish.");
          setD((x) => ({ ...x, photos: [...x.photos, j as Photo].slice(0, 8) }));
          URL.revokeObjectURL(preview);
          previewUrls.current.delete(preview);
          setUploads((u) => u.filter((x) => x.key !== key));
        })
        .catch((e: Error) => setUploads((u) => u.map((x) => (x.key === key ? { ...x, error: e.message } : x))));
    }
  };

  const move = (from: number, to: number) =>
    setD((x) => {
      const photos = [...x.photos];
      const [p] = photos.splice(from, 1);
      photos.splice(to, 0, p);
      return { ...x, photos };
    });

  const save = async () => {
    setBusy(true);
    setError(null);
    const r = await adminSaveProduct({
      slug,
      name: d.name,
      category: d.category,
      weave: d.category === "silk" ? d.weave : null,
      price: d.price === "" ? undefined : Number(d.price),
      stock: d.stock === "" ? undefined : Number(d.stock),
      colour: d.colour,
      colourFamily: d.colourFamily ?? undefined,
      occasions: d.occasions,
      blurb: d.blurb,
      details: d.details
        .split("\n")
        .map((l) => l.trim())
        .filter(Boolean),
      sizes: d.category === "lehenga" ? d.sizes : [],
      photos: d.photos,
      active: d.active,
    });
    setBusy(false);
    if (!r.ok) return setError(r.error);
    setSaved(r.data.slug);
    refreshCatalogue();
    onSaved();
  };

  const waiting = uploads.some((u) => !u.error);

  return (
    <div className="fixed inset-0 z-[90]" role="dialog" aria-label={slug ? "Edit piece" : "Add a new piece"}>
      <div className="absolute inset-0 bg-black/60" onClick={onClose} />
      <aside className="hb-room hb-room-umber absolute inset-y-0 right-0 w-full max-w-2xl overflow-y-auto p-6 md:p-10" data-lenis-prevent>
        <div className="flex items-start justify-between">
          <div>
            <p className="text-[0.62rem] uppercase tracking-[0.35em] text-gold-light">Products</p>
            <h2 className="font-royal mt-2 text-3xl uppercase italic text-ivory">{slug ? (d.name ? `Edit · ${d.name}` : "Edit piece") : "A new piece"}</h2>
          </div>
          <button onClick={onClose} className="text-[0.62rem] uppercase tracking-[0.3em] text-ivory/60 hover:text-ivory">
            Close
          </button>
        </div>

        {saved ? (
          <div className="mt-12 space-y-6">
            <p className="font-serif text-3xl italic text-ivory">{slug ? "Saved." : "It is in the shop."}</p>
            <p className="text-sm text-ivory/60">{d.active ? "Customers can see it in the collection now." : "It is saved but switched off, so customers do not see it yet."}</p>
            <div className="flex flex-wrap gap-3">
              {d.active && (
                <Link href={`/product/${saved}`} target="_blank" className="hb-oval text-gold-light hover:bg-gold-light hover:text-noir">
                  View it in the shop ↗
                </Link>
              )}
              {!slug && (
                <Button
                  variant="line"
                  className="text-ivory"
                  onClick={() => {
                    for (const u of previewUrls.current) URL.revokeObjectURL(u);
                    previewUrls.current.clear();
                    setUploads([]);
                    setD(EMPTY);
                    setSaved(null);
                  }}
                >
                  Add another piece
                </Button>
              )}
              <Button variant="line" className="text-ivory" onClick={onClose}>
                Done
              </Button>
            </div>
          </div>
        ) : loading ? (
          <p className="mt-10 text-ivory/50">Loading…</p>
        ) : (
          <div className="mt-8 space-y-9">
            {/* 1 · photos */}
            <section className="space-y-4">
              <Label hint="the first one is the main photo · up to 8">Photos</Label>
              {launchImage && d.photos.length === 0 && (
                <div className="flex items-center gap-4">
                  <span className="relative block aspect-[4/5] w-24 shrink-0 overflow-hidden border border-ivory/15">
                    <Media id={launchImage} className="absolute inset-0" tone="light" />
                  </span>
                  <p className="text-[0.78rem] leading-relaxed text-ivory/55">The current photo. Upload real photographs below and they replace it.</p>
                </div>
              )}
              <div
                onDragOver={(e) => {
                  e.preventDefault();
                  setDrag(true);
                }}
                onDragLeave={() => setDrag(false)}
                onDrop={(e) => {
                  e.preventDefault();
                  setDrag(false);
                  addFiles(e.dataTransfer.files);
                }}
                onClick={() => input.current?.click()}
                role="button"
                tabIndex={0}
                onKeyDown={(e) => (e.key === "Enter" || e.key === " ") && input.current?.click()}
                className={`grid cursor-pointer place-items-center border border-dashed px-6 py-9 text-center transition-colors ${drag ? "border-gold-light bg-gold/10" : "border-ivory/30 hover:border-gold-light/70"}`}
              >
                <span className="text-3xl font-light text-gold-light">+</span>
                <span className="mt-2 text-sm text-ivory/80">Drop photos here, or click to choose them</span>
                <span className="mt-1 text-[0.72rem] text-ivory/40">JPG, PNG or WebP · straight from the phone is fine — we resize them</span>
                <input
                  ref={input}
                  type="file"
                  accept="image/jpeg,image/png,image/webp,image/avif"
                  multiple
                  className="hidden"
                  onChange={(e) => {
                    if (e.target.files) addFiles(e.target.files);
                    e.target.value = "";
                  }}
                />
              </div>
              {(d.photos.length > 0 || uploads.length > 0) && (
                <ul className="grid grid-cols-3 gap-3 sm:grid-cols-4">
                  {d.photos.map((ph, k) => (
                    <li key={ph.src} className="group relative aspect-[4/5] overflow-hidden border border-ivory/15 bg-[#e7e3dc]">
                      {/* eslint-disable-next-line @next/next/no-img-element */}
                      <img src={ph.thumb} alt="" className="absolute inset-0 h-full w-full object-cover" />
                      {k === 0 && <span className="absolute left-1.5 top-1.5 bg-gold-light px-1.5 py-0.5 text-[0.6rem] uppercase tracking-[0.2em] text-noir">Main</span>}
                      <div className="absolute inset-x-0 bottom-0 flex justify-between bg-noir/75 px-1.5 py-1 text-[0.7rem] text-ivory">
                        <button type="button" disabled={k === 0} onClick={() => move(k, k - 1)} className="px-1 disabled:opacity-25" aria-label="Move left">
                          ←
                        </button>
                        {k > 0 ? (
                          <button type="button" onClick={() => move(k, 0)} className="text-[0.6rem] uppercase tracking-[0.15em] hover:text-gold-light">
                            Make main
                          </button>
                        ) : (
                          <span />
                        )}
                        <button type="button" disabled={k === d.photos.length - 1} onClick={() => move(k, k + 1)} className="px-1 disabled:opacity-25" aria-label="Move right">
                          →
                        </button>
                      </div>
                      <button
                        type="button"
                        onClick={() => set("photos", d.photos.filter((x) => x.src !== ph.src))}
                        className="absolute right-1.5 top-1.5 grid h-6 w-6 place-items-center rounded-full bg-noir/80 text-ivory hover:bg-ruby"
                        aria-label="Remove this photo"
                      >
                        ×
                      </button>
                    </li>
                  ))}
                  {uploads.map((u) => (
                    <li key={u.key} className="relative aspect-[4/5] overflow-hidden border border-ivory/15 bg-noir">
                      {/* eslint-disable-next-line @next/next/no-img-element */}
                      <img src={u.preview} alt="" className="absolute inset-0 h-full w-full object-cover opacity-40" />
                      <span className="absolute inset-0 grid place-items-center p-2 text-center text-[0.65rem] text-ivory">
                        {u.error ? (
                          <span>
                            <span className="block text-[#f2a7ae]">{u.error}</span>
                            <button
                              type="button"
                              onClick={() => {
                                URL.revokeObjectURL(u.preview);
                                previewUrls.current.delete(u.preview);
                                setUploads((x) => x.filter((y) => y.key !== u.key));
                              }}
                              className="mt-2 underline"
                            >
                              Dismiss
                            </button>
                          </span>
                        ) : (
                          "Uploading…"
                        )}
                      </span>
                    </li>
                  ))}
                </ul>
              )}
            </section>

            {/* 2 · what it is */}
            <section className="space-y-4">
              <Label>What is it?</Label>
              <div className="flex flex-wrap gap-2">
                {KINDS.map((k) => (
                  <Chip key={k.id} on={d.category === k.id} onClick={() => set("category", k.id)}>
                    {k.label}
                  </Chip>
                ))}
              </div>
              {d.category === "silk" && (
                <div className="flex flex-wrap gap-2">
                  {WEAVES.map((w) => (
                    <Chip key={w.id} on={d.weave === w.id} onClick={() => set("weave", d.weave === w.id ? null : w.id)}>
                      {w.name}
                    </Chip>
                  ))}
                  <Chip on={!d.weave} onClick={() => set("weave", null)}>
                    Other silk
                  </Chip>
                </div>
              )}
            </section>

            {/* 3 · name, price, stock */}
            <section className="grid gap-6 sm:grid-cols-[1fr_9rem_7rem]">
              <Field label="Name" value={d.name} onChange={(e) => set("name", e.target.value)} placeholder="Rajmahal Emerald" maxLength={60} />
              <Field label="Price" prefix="₹" inputMode="numeric" value={d.price} onChange={(e) => set("price", e.target.value.replace(/\D/g, ""))} placeholder="12500" />
              <Field label="In stock" inputMode="numeric" value={d.stock} onChange={(e) => set("stock", e.target.value.replace(/\D/g, ""))} />
            </section>

            {/* 4 · colour */}
            <section className="space-y-4">
              <Label>Main colour</Label>
              <div className="flex flex-wrap gap-3">
                {COLOURS.map((c) => (
                  <button
                    key={c.id}
                    type="button"
                    onClick={() => set("colourFamily", c.id)}
                    aria-pressed={d.colourFamily === c.id}
                    className={`flex items-center gap-2 border px-3 py-1.5 text-[0.75rem] transition-colors ${d.colourFamily === c.id ? "border-gold-light text-ivory" : "border-ivory/20 text-ivory/65 hover:border-ivory/50"}`}
                  >
                    <span className="h-4 w-4 rounded-full border border-ivory/30" style={{ background: c.hex }} />
                    {c.name}
                  </button>
                ))}
              </div>
              <Field label="Colours in words (optional)" value={d.colour} onChange={(e) => set("colour", e.target.value)} placeholder="Deep emerald with an antique-gold zari border" maxLength={120} />
            </section>

            {/* 5 · occasions */}
            <section className="space-y-4">
              <Label hint="tap all that fit">Occasions</Label>
              <div className="flex flex-wrap gap-2">
                {OCCASIONS.map((o) => (
                  <Chip key={o.id} on={d.occasions.includes(o.id)} onClick={() => set("occasions", d.occasions.includes(o.id) ? d.occasions.filter((x) => x !== o.id) : [...d.occasions, o.id])}>
                    {o.label}
                  </Chip>
                ))}
              </div>
            </section>

            {/* 6 · sizes, for lehengas */}
            {d.category === "lehenga" && (
              <section className="space-y-4">
                <Label>Sizes offered</Label>
                <div className="flex flex-wrap gap-2">
                  {LEHENGA_SIZES.map((s) => (
                    <Chip key={s} on={d.sizes.includes(s)} onClick={() => set("sizes", d.sizes.includes(s) ? d.sizes.filter((x) => x !== s) : LEHENGA_SIZES.filter((x) => x === s || d.sizes.includes(x)))}>
                      {s}
                    </Chip>
                  ))}
                </div>
              </section>
            )}

            {/* 7 · words */}
            <section className="space-y-6">
              <label className="block">
                <Label>Description</Label>
                <textarea
                  value={d.blurb}
                  onChange={(e) => set("blurb", e.target.value)}
                  rows={3}
                  maxLength={600}
                  placeholder="Deep emerald Kanchipuram silk with a broad antique-gold border and a grand pallu of peacocks."
                  className="mt-2 w-full resize-y border-b border-ivory/25 bg-transparent py-2 text-[0.98rem] text-ivory outline-none placeholder:text-ivory/30 focus:border-gold"
                />
              </label>
              <label className="block">
                <Label hint="one per line (optional)">Details</Label>
                <textarea
                  value={d.details}
                  onChange={(e) => set("details", e.target.value)}
                  rows={3}
                  placeholder={"Pure mulberry silk\nReal zari border\n6.3 m including blouse piece"}
                  className="mt-2 w-full resize-y border-b border-ivory/25 bg-transparent py-2 text-[0.98rem] text-ivory outline-none placeholder:text-ivory/30 focus:border-gold"
                />
              </label>
            </section>

            {/* 8 · on sale */}
            <label className="flex cursor-pointer items-center gap-3 text-sm text-ivory/80">
              <input type="checkbox" checked={d.active} onChange={(e) => set("active", e.target.checked)} className="h-4 w-4 accent-[#c9a45c]" />
              Show it in the shop
            </label>

            {error && <Notice>{error}</Notice>}
            <div className="flex flex-wrap items-center gap-4 border-t border-ivory/10 pt-6">
              <Button busy={busy} disabled={waiting} onClick={save}>
                {slug ? "Save changes" : "Add to the shop"}
              </Button>
              {waiting && <span className="text-[0.75rem] text-ivory/50">Waiting for the photos to finish…</span>}
              {slug && (
                <Button
                  variant="line"
                  className="ml-auto text-ivory/60 hover:border-[#f2a7ae] hover:text-[#f2a7ae]"
                  busy={deleting}
                  onClick={async () => {
                    if (!confirm(`Delete “${d.name}”?\n\nIt leaves the shop, bags and wishlists. Old orders keep it, and you can restore it from “Deleted pieces” on the Products page.`)) return;
                    setDeleting(true);
                    const r = await adminDeleteProduct(slug);
                    setDeleting(false);
                    if (!r.ok) return setError(r.error);
                    refreshCatalogue();
                    onSaved();
                    onClose();
                  }}
                >
                  Delete this piece
                </Button>
              )}
            </div>
            {isLaunch && <p className="text-[0.72rem] text-ivory/40">This is one of the launch pieces — your changes here replace its original words and photo.</p>}
          </div>
        )}
      </aside>
    </div>
  );
}
