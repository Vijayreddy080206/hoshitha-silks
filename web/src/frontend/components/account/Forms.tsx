"use client";

import { useState } from "react";
import { INDIAN_STATES, MEASURES } from "@/shared/india";
import { saveAddress, saveMeasurement } from "@/backend/actions/account";
import { Button, Field, Notice, Select } from "@/frontend/components/ui/Form";

export type AddressRow = { id: string; label: string; fullName: string; phone: string; line1: string; line2: string | null; landmark: string | null; city: string; state: string; pincode: string; isDefault: boolean };
export type MeasurementRow = { id: string; label: string; notes: string | null; isDefault: boolean } & Partial<Record<(typeof MEASURES)[number]["key"], number | null>>;

type Tone = "dark" | "light";

/** A delivery address. Field names and autocomplete hints let the browser fill it in one tap. */
export function AddressForm({ initial, onSaved, onCancel, tone = "dark", defaultName, defaultPhone }: { initial?: AddressRow | null; onSaved: (row: AddressRow) => void; onCancel?: () => void; tone?: Tone; defaultName?: string; defaultPhone?: string | null }) {
  const [f, setF] = useState({
    label: initial?.label ?? "Home",
    fullName: initial?.fullName ?? defaultName ?? "",
    phone: (initial?.phone ?? defaultPhone ?? "").replace(/^\+91/, ""),
    line1: initial?.line1 ?? "",
    line2: initial?.line2 ?? "",
    landmark: initial?.landmark ?? "",
    city: initial?.city ?? "",
    state: initial?.state ?? "",
    pincode: initial?.pincode ?? "",
    isDefault: initial?.isDefault ?? false,
  });
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<{ msg: string; field?: string } | null>(null);
  const set = (k: keyof typeof f) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) => setF((s) => ({ ...s, [k]: e.target.type === "checkbox" ? (e.target as HTMLInputElement).checked : e.target.value }));
  const fe = (k: string) => (err?.field === k ? err.msg : null);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setErr(null);
    const r = await saveAddress(initial?.id ?? null, f);
    setBusy(false);
    if (!r.ok) return setErr({ msg: r.error, field: r.field });
    onSaved(r.data as AddressRow);
  };

  return (
    <form onSubmit={submit} className="grid gap-x-8 gap-y-7 sm:grid-cols-2" autoComplete="on">
      <div className="flex flex-wrap gap-2 sm:col-span-2" role="group" aria-label="Label">
        {["Home", "Work", "Family"].map((l) => (
          <button key={l} type="button" onClick={() => setF((s) => ({ ...s, label: l }))} aria-pressed={f.label === l} className={`border px-4 py-1.5 text-[0.62rem] uppercase tracking-[0.25em] transition ${f.label === l ? "border-gold-light text-gold-light" : tone === "dark" ? "border-ivory/20 text-ivory/60" : "border-ink/20 text-ink/60"}`}>
            {l}
          </button>
        ))}
      </div>
      <Field tone={tone} label="Full name" name="name" autoComplete="shipping name" value={f.fullName} onChange={set("fullName")} error={fe("fullName")} required />
      <Field tone={tone} label="Mobile for delivery" name="tel" type="tel" autoComplete="shipping tel-national" inputMode="tel" prefix="+91" value={f.phone} onChange={set("phone")} error={fe("phone")} required />
      <Field tone={tone} className="sm:col-span-2" label="House, building, street" name="address-line1" autoComplete="shipping address-line1" value={f.line1} onChange={set("line1")} error={fe("line1")} required />
      <Field tone={tone} label="Area, colony (optional)" name="address-line2" autoComplete="shipping address-line2" value={f.line2 ?? ""} onChange={set("line2")} error={fe("line2")} />
      <Field tone={tone} label="Landmark (optional)" name="landmark" value={f.landmark ?? ""} onChange={set("landmark")} error={fe("landmark")} />
      <Field tone={tone} label="PIN code" name="postal-code" autoComplete="shipping postal-code" inputMode="numeric" maxLength={6} value={f.pincode} onChange={(e) => setF((s) => ({ ...s, pincode: e.target.value.replace(/\D/g, "").slice(0, 6) }))} error={fe("pincode")} required />
      <Field tone={tone} label="City / town" name="address-level2" autoComplete="shipping address-level2" value={f.city} onChange={set("city")} error={fe("city")} required />
      <Select tone={tone} label="State" name="address-level1" autoComplete="shipping address-level1" value={f.state} onChange={set("state")} error={fe("state")} required className="sm:col-span-2">
        <option value="" disabled>
          Choose…
        </option>
        {INDIAN_STATES.map((s) => (
          <option key={s} value={s}>
            {s}
          </option>
        ))}
      </Select>
      <label className={`flex cursor-pointer items-center gap-3 text-sm sm:col-span-2 ${tone === "dark" ? "text-ivory/75" : "text-ink/75"}`}>
        <input type="checkbox" checked={f.isDefault} onChange={set("isDefault")} className="h-4 w-4 accent-[#c9a45c]" />
        Make this my usual address
      </label>
      {err && !err.field && (
        <div className="sm:col-span-2">
          <Notice tone={tone}>{err.msg}</Notice>
        </div>
      )}
      <div className="flex flex-wrap gap-3 sm:col-span-2">
        <Button busy={busy} variant={tone === "dark" ? "gold" : "ink"}>
          {initial ? "Save changes" : "Save address"}
        </Button>
        {onCancel && (
          <Button type="button" variant="line" onClick={onCancel}>
            Cancel
          </Button>
        )}
      </div>
    </form>
  );
}

/** Blouse measurements in inches — kept once, used for every saree she has stitched. */
export function MeasurementForm({ initial, onSaved, onCancel, tone = "dark" }: { initial?: MeasurementRow | null; onSaved: (id: string) => void; onCancel?: () => void; tone?: Tone }) {
  const [label, setLabel] = useState(initial?.label ?? "My blouse");
  const [notes, setNotes] = useState(initial?.notes ?? "");
  const [isDefault, setDefault] = useState(initial?.isDefault ?? false);
  const [values, setValues] = useState<Record<string, string>>(Object.fromEntries(MEASURES.map((m) => [m.key, initial?.[m.key] != null ? String(initial[m.key]) : ""])));
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<{ msg: string; field?: string } | null>(null);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setErr(null);
    const nums = Object.fromEntries(MEASURES.map((m) => [m.key, values[m.key] === "" ? null : Number(values[m.key])]));
    const r = await saveMeasurement(initial?.id ?? null, { label, notes: notes || null, isDefault, ...nums });
    setBusy(false);
    if (!r.ok) return setErr({ msg: r.error, field: r.field });
    onSaved(r.data.id);
  };

  return (
    <form onSubmit={submit} className="space-y-8">
      <Field tone={tone} label="Name these measurements" value={label} onChange={(e) => setLabel(e.target.value)} maxLength={30} hint="e.g. “My blouse”, “Amma”, “Fitted”" required />
      <div className="grid grid-cols-2 gap-x-8 gap-y-7 md:grid-cols-3">
        {MEASURES.map((m) => (
          <Field
            key={m.key}
            tone={tone}
            label={`${m.label} (in)`}
            inputMode="decimal"
            type="number"
            step="0.1"
            min={4}
            max={70}
            value={values[m.key]}
            onChange={(e) => setValues((v) => ({ ...v, [m.key]: e.target.value }))}
            hint={m.hint}
            error={err?.field === m.key ? err.msg : null}
          />
        ))}
      </div>
      <Field tone={tone} label="Anything else for the tailor (optional)" value={notes} onChange={(e) => setNotes(e.target.value)} maxLength={300} placeholder="Deep back neck with tassels, padded…" />
      <label className={`flex cursor-pointer items-center gap-3 text-sm ${tone === "dark" ? "text-ivory/75" : "text-ink/75"}`}>
        <input type="checkbox" checked={isDefault} onChange={(e) => setDefault(e.target.checked)} className="h-4 w-4 accent-[#c9a45c]" />
        Use these for stitching by default
      </label>
      {err && !MEASURES.some((m) => m.key === err.field) && <Notice tone={tone}>{err.msg}</Notice>}
      <div className="flex flex-wrap gap-3">
        <Button busy={busy} variant={tone === "dark" ? "gold" : "ink"}>
          {initial ? "Save changes" : "Save measurements"}
        </Button>
        {onCancel && (
          <Button type="button" variant="line" onClick={onCancel}>
            Cancel
          </Button>
        )}
      </div>
    </form>
  );
}
