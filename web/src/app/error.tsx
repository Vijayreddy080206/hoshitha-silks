"use client";

import Link from "next/link";
import { useEffect } from "react";

export default function ErrorPage({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  useEffect(() => {
    console.error("[ui-error]", error.digest ?? error.message);
  }, [error]);

  return (
    <main className="hb-room hb-room-umber flex min-h-screen items-center justify-center px-6 text-center" data-tone="dark">
      <div className="max-w-md space-y-6">
        <p className="text-[0.6rem] uppercase tracking-[0.45em] text-gold-light">Something paused</p>
        <h1 className="font-royal text-4xl uppercase italic text-ivory">We hit an unexpected snag</h1>
        <p className="text-sm leading-relaxed text-ivory/65">Please try again in a moment. Your saved bag and orders are safe.</p>
        <div className="flex flex-wrap justify-center gap-4">
          <button type="button" onClick={reset} className="hb-oval text-gold-light hover:bg-gold-light hover:text-noir">
            Try again
          </button>
          <Link href="/" className="hb-oval border-ivory/25 text-ivory/80 hover:border-ivory hover:text-ivory">
            Return home
          </Link>
        </div>
      </div>
    </main>
  );
}
