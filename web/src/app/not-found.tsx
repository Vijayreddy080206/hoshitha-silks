import Link from "next/link";

export default function NotFound() {
  return (
    <main className="hb-room hb-room-umber flex min-h-screen items-center justify-center px-6 text-center" data-tone="dark">
      <div className="max-w-md space-y-6">
        <p className="text-[0.6rem] uppercase tracking-[0.45em] text-gold-light">404</p>
        <h1 className="font-royal text-5xl uppercase italic text-ivory">Page not found</h1>
        <p className="text-sm leading-relaxed text-ivory/65">That piece or room may have moved. Explore the collection to find what you were looking for.</p>
        <Link href="/collection" className="hb-oval inline-flex text-gold-light hover:bg-gold-light hover:text-noir">
          Enter the collection
        </Link>
      </div>
    </main>
  );
}
