import type { NextConfig } from "next";

const isDev = process.env.NODE_ENV === "development";

/**
 * Content Security Policy compatible with Next.js App Router + Cache Components static
 * prerendering + Three.js/WebGL.
 * Note: We intentionally do NOT mix a SHA-256 hash with 'unsafe-inline' because CSP Level 2/3
 * ignores 'unsafe-inline' whenever a hash/nonce is present, which breaks Next.js's own inline
 * RSC/hydration scripts on static pages. Migrate to per-request nonces in proxy.ts only if
 * disabling static prerendering is acceptable.
 * - 'unsafe-eval' is enabled ONLY in development for React debug stack reconstruction.
 * - upgrade-insecure-requests is enabled ONLY in production so localhost HTTP works cleanly.
 */
const cspDirectives = [
  "default-src 'self'",
  `script-src 'self' 'unsafe-inline'${isDev ? " 'unsafe-eval'" : ""}`,
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "media-src 'self' data: blob:",
  "font-src 'self' data:",
  "connect-src 'self'",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "frame-ancestors 'none'",
  ...(isDev ? [] : ["upgrade-insecure-requests"]),
];

/** Headers every page carries: no framing by other sites, no MIME sniffing, strict referrer, CSP. */
const SECURITY_HEADERS = [
  { key: "Content-Security-Policy", value: cspDirectives.join("; ") },
  { key: "X-Frame-Options", value: "DENY" },
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
  { key: "Cross-Origin-Opener-Policy", value: "same-origin" },
  { key: "Cross-Origin-Resource-Policy", value: "same-origin" },
  { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=(), payment=(self), otp-credentials=(self)" },
  ...(isDev ? [] : [{ key: "Strict-Transport-Security", value: "max-age=63072000; includeSubDomains" }]),
];

const nextConfig: NextConfig = {
  cacheComponents: true,
  // the embedded PostgreSQL and the Postgres client run as plain Node packages on the server
  serverExternalPackages: ["@electric-sql/pglite", "pg"],
  async headers() {
    return [{ source: "/:path*", headers: SECURITY_HEADERS }];
  },
  partialPrefetching: true,
  turbopack: {
    rules: {
      "*.css": {
        loaders: ["@tailwindcss/turbopack"],
        as: "*.css",
      },
    },
  },
};

export default nextConfig;
