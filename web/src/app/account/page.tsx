import { Suspense } from "react";
import type { Metadata } from "next";
import Footer from "@/frontend/components/chrome/Footer";
import Media from "@/frontend/components/media/Media";
import { Wordmark } from "@/frontend/components/brand/Logo";
import SignIn from "@/frontend/components/account/SignIn";
import AccountDashboard from "@/frontend/components/account/AccountDashboard";
import { getViewer } from "@/backend/auth/session";
import { getAccount } from "@/backend/actions/account";

export const metadata: Metadata = { title: "Your account", robots: { index: false, follow: false } };

/** Signed in: her account. Signed out: the sign-in room. Decided per request, behind Suspense. */
export default function Page() {
  return (
    <>
      <Suspense fallback={<main className="hb-room hb-room-umber min-h-screen" data-tone="dark" />}>
        <Account />
      </Suspense>
      <Footer />
    </>
  );
}

async function Account() {
  const viewer = await getViewer();
  if (viewer) {
    const res = await getAccount();
    if (res.ok) return <AccountDashboard initial={res.data} />;
    return (
      <main className="hb-room hb-room-umber flex min-h-screen items-center justify-center px-6 py-32 text-center" data-tone="dark">
        <div className="max-w-md space-y-4">
          <p className="text-[0.6rem] uppercase tracking-[0.45em] text-gold-light">Your account</p>
          <h1 className="font-serif text-3xl text-ivory">We could not load your account right now.</h1>
          <p className="text-sm text-ivory/60">{res.error}</p>
        </div>
      </main>
    );
  }
  return <SignInRoom />;
}

/** Signed out: a small sign-in card in the middle of a softly lit palace room. */
function SignInRoom() {
  return (
    <main className="relative flex min-h-[100svh] items-center justify-center overflow-hidden bg-noir px-5 pb-14 pt-28 md:pt-32" data-tone="dark">
      <Media id="S11" className="absolute inset-0 scale-110 blur-[6px]" align="top-left" />
      <div className="absolute inset-0 bg-[radial-gradient(ellipse_at_50%_48%,rgba(11,9,7,0.5),rgba(11,9,7,0.9)_75%)]" />
      <div className="hb-paper relative w-full max-w-[400px] border border-gold/35 px-7 pb-8 pt-9 text-ink shadow-[0_40px_100px_rgba(0,0,0,0.6)] sm:px-9" data-tone="light">
        <div className="pointer-events-none absolute inset-2 border border-gold/20" />
        <div className="mb-6 flex justify-center text-gold-deep">
          <Wordmark />
        </div>
        <SignIn tone="light" compact />
        <p className="mt-7 text-center text-[0.68rem] leading-relaxed text-ink/45">We use your number or email only for your orders — never shared.</p>
      </div>
    </main>
  );
}
