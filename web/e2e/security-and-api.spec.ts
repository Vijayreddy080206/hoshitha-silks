import { test, expect } from "@playwright/test";

/**
 * Non-invasive API & security gate E2E tests against the running server.
 * Covers headers, auth gates, malformed payloads, upload auth, webhooks,
 * internal worker auth, deleted-product catalog privacy, and key SSR pages.
 */
test.describe("API security & availability gates", () => {
  test("health endpoint exposes only minimal status", async ({ request }) => {
    const res = await request.get("/api/health");
    expect(res.status()).toBe(200);
    const body = await res.json();
    expect(body).toEqual({ ok: true });
    expect(res.headers()["cache-control"]).toContain("no-store");
  });

  test("security headers (CSP, COOP, CORP, XFO, nosniff, HSTS, Referrer, Permissions) are present on pages", async ({ request }) => {
    const res = await request.get("/");
    expect(res.status()).toBe(200);
    const h = res.headers();
    expect(h["content-security-policy"]).toContain("default-src 'self'");
    expect(h["content-security-policy"]).toContain("object-src 'none'");
    expect(h["content-security-policy"]).toContain("frame-ancestors 'none'");
    expect(h["cross-origin-opener-policy"]).toBe("same-origin");
    expect(h["cross-origin-resource-policy"]).toBe("same-origin");
    expect(h["x-frame-options"]).toBe("DENY");
    expect(h["x-content-type-options"]).toBe("nosniff");
    expect(h["referrer-policy"]).toBe("strict-origin-when-cross-origin");
    expect(h["permissions-policy"]).toContain("camera=()");
    if (process.env.CI) {
      expect(h["content-security-policy"]).not.toContain("'unsafe-eval'");
      expect(h["strict-transport-security"]).toContain("max-age=");
    }
  });

  test("Better Auth /api/auth/admin/* routes are completely blocked (GET and POST)", async ({ request }) => {
    for (const path of [
      "/api/auth/admin/list-users",
      "/api/auth//admin/list-users",
      "/api/auth/ADMIN/set-role",
      "/api/auth/%61dmin/list-users",
    ]) {
      const res = await request.get(path);
      expect(res.status(), path).toBe(404);
    }
    const postRes = await request.post("/api/auth/admin/set-role", { data: { role: "admin" } });
    expect(postRes.status()).toBe(404);
  });

  test("internal worker & diagnostics endpoints fail closed without CRON_SECRET", async ({ request }) => {
    const dispatch = await request.post("/api/internal/dispatch-messages");
    expect(dispatch.status()).toBe(401);

    const health = await request.get("/api/internal/health");
    expect(health.status()).toBe(401);
  });

  test("Razorpay webhook endpoint fails closed when unconfigured", async ({ request }) => {
    const res = await request.post("/api/webhooks/razorpay", {
      data: { event: "payment.captured" },
      headers: { "x-razorpay-signature": "invalid", "x-razorpay-event-id": "evt_test" },
    });
    expect([401, 503]).toContain(res.status());
  });

  test("admin photo upload rejects unauthenticated requests with 401 and cross-origin with 403", async ({ request }) => {
    const unauth = await request.post("/api/admin/photos");
    expect(unauth.status()).toBe(401);

    const crossOrigin = await request.post("/api/admin/photos", {
      headers: { origin: "https://evil.example" },
    });
    expect(crossOrigin.status()).toBe(403);
  });

  test("catalog API returns active live entries and excludes deleted slugs from live map", async ({ request }) => {
    const res = await request.get("/api/catalog");
    expect(res.status()).toBe(200);
    const body = (await res.json()) as { live: Record<string, unknown>; gone: string[] };
    for (const deletedSlug of body.gone) {
      expect(body.live[deletedSlug]).toBeUndefined();
    }
  });

  test("core storefront & SEO routes respond 200", async ({ request }) => {
    for (const path of ["/collection", "/product/rajmahal-emerald", "/wishlist", "/checkout", "/sitemap.xml", "/robots.txt"]) {
      const res = await request.get(path);
      expect(res.status(), path).toBe(200);
    }
    const accountRes = await request.get("/account");
    expect(accountRes.status()).toBe(200);
  });

  test("non-existent product renders not-found state and path traversal on uploads returns 404", async ({ request }) => {
    const missing = await request.get("/product/does-not-exist-xyz-123");
    const body = await missing.text();
    // With Next.js Cache Components PPR, notFound() inside Suspense streams 200 + NEXT_HTTP_ERROR_FALLBACK / 404 markup
    expect(missing.status() === 404 || body.includes("Page not found") || body.includes("NEXT_HTTP_ERROR_FALLBACK;404")).toBe(true);

    const traversal = await request.get("/uploads/not-a-valid-uuid.webp");
    expect(traversal.status()).toBe(404);
    const encodedTraversal = await request.get("/uploads/..%2F..%2Fetc%2Fpasswd");
    expect(encodedTraversal.status()).toBe(404);
  });

  test("admin route requires staff sign-in when unauthenticated", async ({ request }) => {
    const res = await request.get("/admin");
    expect(res.status()).toBe(200);
    const html = await res.text();
    expect(html).toContain("Staff sign-in");
    expect(html).toContain("noindex");
  });
});
