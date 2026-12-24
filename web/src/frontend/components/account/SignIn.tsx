"use client";

import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { authClient } from "@/frontend/auth-client";
import { formatIndianMobile, normalizeIndianMobile } from "@/shared/phone";
import { Button, Field, Notice } from "@/frontend/components/ui/Form";

type Mode = "phone" | "email";
type EmailMode = "signin" | "create" | "forgot";
type Tone = "dark" | "light";

const isDev = process.env.NODE_ENV === "development";

/** Better Auth's errors, in the customer's words */
function say(err: { status?: number; code?: string; message?: string } | null | undefined, fallback: string) {
  if (!err) return fallback;
  if (err.status === 429) return "Too many tries — please wait a minute and try again.";
  switch (err.code) {
    case "INVALID_EMAIL_OR_PASSWORD":
      return "That email and password do not match. Try again, or reset your password.";
    case "USER_ALREADY_EXISTS":
    case "USER_ALREADY_EXISTS_USE_ANOTHER_EMAIL":
      return "There is already an account with this email — sign in instead.";
    case "INVALID_OTP":
    case "OTP_NOT_FOUND":
      return "That code is not right. Please check the SMS and try again.";
    case "OTP_EXPIRED":
      return "That code has expired — send a new one.";
    case "TOO_MANY_ATTEMPTS":
      return "Too many wrong codes — please send a new one.";
    case "PASSWORD_TOO_SHORT":
      return "Use at least 8 characters for the password.";
    case "INVALID_PHONE_NUMBER":
      return "Please enter a 10-digit Indian mobile number.";
  }
  return err.message || fallback;
}

/** Ask the browser to remember these details (Chrome's password manager), where it can. */
function remember(id: string, password: string, name?: string) {
  try {
    const w = window as unknown as { PasswordCredential?: new (d: { id: string; password: string; name?: string }) => Credential };
    if (w.PasswordCredential) navigator.credentials.store(new w.PasswordCredential({ id, password, name })).catch(() => {});
  } catch {}
}

function safeNext(next?: string): string | null {
  if (!next) return null;
  if (!next.startsWith("/") || next.startsWith("//") || /[\r\n\\]/.test(next)) return null;
  return next;
}

export default function SignIn({ tone = "light", next, onDone, heading = true, compact = false }: { tone?: Tone; next?: string; onDone?: () => void; heading?: boolean; compact?: boolean }) {
  const [mode, setMode] = useState<Mode>("phone");
  const dark = tone === "dark";
  const router = useRouter();

  const done = () => {
    onDone?.();
    const target = safeNext(next);
    if (target) router.push(target);
    router.refresh();
  };

  return (
    <div className={dark ? "text-ivory" : "text-ink"}>
      {heading &&
        (compact ? (
          <div className="text-center">
            <h1 className="font-royal text-[2.1rem] uppercase italic leading-none">Welcome</h1>
            <p className={`mx-auto mt-3 max-w-[18rem] text-[0.8rem] leading-relaxed ${dark ? "text-ivory/60" : "text-ink/60"}`}>Sign in once — this device will remember you.</p>
          </div>
        ) : (
          <>
            <h1 className="font-royal text-[clamp(2.2rem,4vw,3.2rem)] uppercase italic leading-none">Welcome</h1>
            <p className={`mt-4 text-sm leading-relaxed ${dark ? "text-ivory/60" : "text-ink/60"}`}>Sign in once and stay signed in on this device. Your bag, wishlist, addresses and blouse measurements are kept for you.</p>
          </>
        ))}
      <div role="tablist" aria-label="How to sign in" className={`${compact ? "mt-6" : "mt-8"} grid grid-cols-2 border-b ${dark ? "border-ivory/15" : "border-ink/15"}`}>
        {(["phone", "email"] as const).map((m) => (
          <button
            key={m}
            role="tab"
            aria-selected={mode === m}
            onClick={() => setMode(m)}
            className={`-mb-px border-b-2 pb-3 text-[0.66rem] uppercase tracking-[0.3em] transition-colors ${mode === m ? (dark ? "border-gold-light text-gold-light" : "border-ink text-ink") : `border-transparent ${dark ? "text-ivory/45 hover:text-ivory" : "text-ink/45 hover:text-ink"}`}`}
          >
            {m === "phone" ? "Mobile number" : "Email"}
          </button>
        ))}
      </div>
      <div className={compact ? "mt-6" : "mt-8"}>{mode === "phone" ? <PhoneFlow tone={tone} onDone={done} /> : <EmailFlow tone={tone} onDone={done} />}</div>
    </div>
  );
}

/* ───────────────────────── phone + one-time code ───────────────────────── */

function PhoneFlow({ tone, onDone }: { tone: Tone; onDone: () => void }) {
  const [step, setStep] = useState<"number" | "code" | "name">("number");
  const [raw, setRaw] = useState("");
  const [phone, setPhone] = useState<string | null>(null);
  const [code, setCode] = useState("");
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [wait, setWait] = useState(0);
  const [devCode, setDevCode] = useState<string | null>(null);
  const codeRef = useRef<HTMLInputElement>(null);
  const webOtp = useRef<AbortController | null>(null);
  const verifyingRef = useRef(false);

  useEffect(() => {
    if (wait <= 0) return;
    const id = setTimeout(() => setWait((w) => w - 1), 1000);
    return () => clearTimeout(id);
  }, [wait]);
  useEffect(() => () => webOtp.current?.abort(), []);

  const send = async (e?: React.FormEvent) => {
    e?.preventDefault();
    const p = normalizeIndianMobile(raw);
    if (!p) return setError("Please enter a 10-digit Indian mobile number.");
    setBusy(true);
    setError(null);
    const { error: err } = await authClient.phoneNumber.sendOtp({ phoneNumber: p });
    setBusy(false);
    if (err) return setError(say(err, "We could not send the code. Please try again."));
    setPhone(p);
    setStep("code");
    setWait(30);
    setCode("");
    setTimeout(() => codeRef.current?.focus(), 50);
    listenForSms(p);
    if (isDev)
      fetch(`/api/dev/outbox?to=${encodeURIComponent(p)}`)
        .then((r) => r.json())
        .then((m: { code?: string }[]) => setDevCode(m[0]?.code ?? null))
        .catch(() => {});
  };

  /** Android Chrome can read the code from the SMS itself (WebOTP) — the customer just taps "Allow". */
  const listenForSms = (p: string) => {
    if (!("OTPCredential" in window)) return;
    webOtp.current?.abort();
    const ac = new AbortController();
    webOtp.current = ac;
    navigator.credentials
      .get({ otp: { transport: ["sms"] }, signal: ac.signal } as CredentialRequestOptions)
      .then((cred) => {
        const c = (cred as unknown as { code?: string } | null)?.code;
        if (c) {
          setCode(c);
          verify(c, p);
        }
      })
      .catch(() => {});
  };

  const verify = async (c = code, p = phone) => {
    if (!p || verifyingRef.current) return;
    if (!/^\d{6}$/.test(c)) return setError("The code has 6 digits.");
    verifyingRef.current = true;
    setBusy(true);
    setError(null);
    const { data, error: err } = await authClient.phoneNumber.verify({ phoneNumber: p, code: c });
    verifyingRef.current = false;
    setBusy(false);
    if (err) return setError(say(err, "We could not check that code. Please try again."));
    webOtp.current?.abort();
    if (!data?.user?.name) setStep("name");
    else onDone();
  };

  const saveName = async (e: React.FormEvent) => {
    e.preventDefault();
    if (name.trim().length < 2) return setError("Please enter your name.");
    setBusy(true);
    const { error: err } = await authClient.updateUser({ name: name.trim() });
    setBusy(false);
    if (err) return setError(say(err, "We could not save your name. Please try again."));
    onDone();
  };

  if (step === "name")
    return (
      <form onSubmit={saveName} className="space-y-7">
        <p className="font-serif text-2xl">You are in. What should we call you?</p>
        <Field tone={tone} label="Your name" name="name" autoComplete="name" value={name} onChange={(e) => setName(e.target.value)} required minLength={2} maxLength={60} autoFocus />
        {error && <Notice tone={tone}>{error}</Notice>}
        <Button busy={busy} variant={tone === "dark" ? "gold" : "ink"} className="w-full">
          Continue
        </Button>
      </form>
    );

  if (step === "code")
    return (
      <form
        onSubmit={(e) => {
          e.preventDefault();
          verify();
        }}
        className="space-y-7"
      >
        <p className={`text-sm ${tone === "dark" ? "text-ivory/70" : "text-ink/70"}`}>
          We sent a 6-digit code to <span className="whitespace-nowrap font-medium">{phone && formatIndianMobile(phone)}</span>.{" "}
          <button type="button" onClick={() => setStep("number")} className="hb-link">
            Change
          </button>
        </p>
        <Field
          ref={codeRef}
          tone={tone}
          label="Code"
          name="one-time-code"
          autoComplete="one-time-code"
          inputMode="numeric"
          pattern="\d{6}"
          maxLength={6}
          value={code}
          onChange={(e) => {
            const c = e.target.value.replace(/\D/g, "").slice(0, 6);
            setCode(c);
            if (c.length === 6) verify(c);
          }}
          className="[&_input]:text-2xl [&_input]:tracking-[0.5em]"
          required
        />
        {isDev && devCode && (
          <Notice kind="info" tone={tone}>
            Development: no SMS provider yet, so here is the code — {" "}
            <button type="button" className="hb-link font-medium" onClick={() => { setCode(devCode); verify(devCode); }}>
              {devCode}
            </button>
          </Notice>
        )}
        {error && <Notice tone={tone}>{error}</Notice>}
        <Button busy={busy} variant={tone === "dark" ? "gold" : "ink"} className="w-full">
          Verify and sign in
        </Button>
        <p className={`text-center text-[0.72rem] ${tone === "dark" ? "text-ivory/50" : "text-ink/50"}`}>
          {wait > 0 ? (
            `Send a new code in ${wait}s`
          ) : (
            <button type="button" onClick={() => send()} className="hb-link">
              Send a new code
            </button>
          )}
        </p>
      </form>
    );

  return (
    <form onSubmit={send} className="space-y-7">
      <Field
        tone={tone}
        label="Mobile number"
        name="tel"
        type="tel"
        autoComplete="tel-national"
        inputMode="tel"
        prefix="+91"
        placeholder="98765 43210"
        value={raw}
        onChange={(e) => setRaw(e.target.value)}
        hint="We will text you a one-time code. No password needed."
        required
        autoFocus
      />
      {error && <Notice tone={tone}>{error}</Notice>}
      <Button busy={busy} variant={tone === "dark" ? "gold" : "ink"} className="w-full">
        Send code
      </Button>
    </form>
  );
}

/* ───────────────────────── email + password ───────────────────────── */

function EmailFlow({ tone, onDone }: { tone: Tone; onDone: () => void }) {
  const [mode, setMode] = useState<EmailMode>("signin");
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [show, setShow] = useState(false);
  const [keep, setKeep] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [sent, setSent] = useState(false);
  const dark = tone === "dark";

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    if (mode === "forgot") {
      const res = await authClient.requestPasswordReset({ email, redirectTo: "/account/reset-password" });
      setBusy(false);
      if (res.error?.status === 429) return setError("Too many tries — please wait a minute and try again.");
      setSent(true); // the same answer whether or not the email has an account
      return;
    }
    const res = mode === "signin" ? await authClient.signIn.email({ email, password, rememberMe: keep }) : await authClient.signUp.email({ name, email, password });
    setBusy(false);
    if (res.error) return setError(say(res.error, "We could not sign you in. Please try again."));
    remember(email, password, name || undefined);
    onDone();
  };

  const switchTo = (m: EmailMode) => {
    setMode(m);
    setError(null);
    setSent(false);
  };

  return (
    <form onSubmit={submit} className="space-y-7" method="post" action="#">
      {mode === "create" && <Field tone={tone} label="Your name" name="name" autoComplete="name" value={name} onChange={(e) => setName(e.target.value)} required minLength={2} maxLength={60} />}
      <Field tone={tone} label="Email" name="email" type="email" autoComplete={mode === "create" ? "email" : "username email"} inputMode="email" value={email} onChange={(e) => setEmail(e.target.value.trim())} required maxLength={120} />
      {mode !== "forgot" && (
        <div className="relative">
          <Field
            tone={tone}
            label="Password"
            name="password"
            type={show ? "text" : "password"}
            autoComplete={mode === "create" ? "new-password" : "current-password"}
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            required
            minLength={8}
            maxLength={128}
            hint={mode === "create" ? "At least 8 characters. A short sentence is easy to remember and hard to guess." : undefined}
          />
          <button type="button" onClick={() => setShow((s) => !s)} className={`absolute right-0 top-0 text-[0.6rem] uppercase tracking-[0.25em] ${dark ? "text-ivory/50 hover:text-ivory" : "text-ink/50 hover:text-ink"}`} aria-label={show ? "Hide password" : "Show password"}>
            {show ? "Hide" : "Show"}
          </button>
        </div>
      )}
      {mode === "signin" && (
        <div className="flex items-center justify-between gap-4">
          <label className={`flex cursor-pointer items-center gap-2.5 text-[0.82rem] ${dark ? "text-ivory/70" : "text-ink/70"}`}>
            <input type="checkbox" checked={keep} onChange={(e) => setKeep(e.target.checked)} className="h-4 w-4 accent-[#c9a45c]" />
            Keep me signed in
          </label>
          <button type="button" onClick={() => switchTo("forgot")} className={`hb-link text-[0.78rem] ${dark ? "text-ivory/70" : "text-ink/70"}`}>
            Forgot password?
          </button>
        </div>
      )}
      {error && <Notice tone={tone}>{error}</Notice>}
      {sent && (
        <Notice kind="ok" tone={tone}>
          If {email} has an account, a link to choose a new password is on its way. It works for one hour.
        </Notice>
      )}
      <Button busy={busy} variant={dark ? "gold" : "ink"} className="w-full">
        {mode === "signin" ? "Sign in" : mode === "create" ? "Create my account" : "Email me a reset link"}
      </Button>
      <p className={`text-center text-[0.8rem] ${dark ? "text-ivory/55" : "text-ink/55"}`}>
        {mode === "create" ? (
          <>
            Already have an account?{" "}
            <button type="button" onClick={() => switchTo("signin")} className="hb-link">
              Sign in
            </button>
          </>
        ) : mode === "forgot" ? (
          <button type="button" onClick={() => switchTo("signin")} className="hb-link">
            Back to sign in
          </button>
        ) : (
          <>
            New to Hoshitha?{" "}
            <button type="button" onClick={() => switchTo("create")} className="hb-link">
              Create an account
            </button>
          </>
        )}
      </p>
    </form>
  );
}
