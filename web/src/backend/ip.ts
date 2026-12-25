import "server-only";

/**
 * Trusted client IP extraction.
 *
 * Client-supplied forwarding headers (like the leftmost x-forwarded-for hop) can be
 * spoofed to bypass rate limits unless stripped and overwritten by a trusted reverse proxy.
 * Configure TRUSTED_PROXY_IP_HEADER (e.g. "cf-connecting-ip" or "x-vercel-forwarded-for")
 * to read the proxy-verified header. When unset:
 *  - in production, all requests without a trusted header share a single fallback bucket
 *    ("unknown") rather than trusting spoofable headers;
 *  - in development, "local" is used.
 */
export function trustedIpHeaderName(): string | null {
  const raw = process.env.TRUSTED_PROXY_IP_HEADER?.trim().toLowerCase();
  if (!raw) return null;
  if (!/^[a-z0-9-]+$/.test(raw)) return null;
  return raw;
}

export function clientIpFromHeaders(h: Headers): string {
  const hdr = trustedIpHeaderName();
  if (hdr) {
    const val = h.get(hdr);
    if (val) {
      // Take the last entry only for x-forwarded-for (appended by the nearest trusted proxy),
      // otherwise take the single value set by the proxy.
      const parts = val.split(",").map((s) => s.trim()).filter(Boolean);
      const ip = hdr === "x-forwarded-for" ? parts[parts.length - 1] : parts[0];
      if (ip && ip.length <= 64) return ip;
    }
  }
  return process.env.NODE_ENV === "production" ? "unknown" : "local";
}
