import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { auditLog, user as userTable } from "@/database/schema";
import { parseStaffList, resolveViewerFromDb } from "@/backend/auth/session";
import { placeOrder } from "@/backend/services/orders";
import { escapeLike, isSafeHttpsUrl, productInput, quickProductUpdateInput, statusInput } from "@/backend/validation";
import { clientIpFromHeaders } from "@/backend/ip";
import { allowDb } from "@/backend/rate-limit";
import { customer, freshShop, key } from "./support/db";
import type { DB } from "@/database";

describe("security regressions", () => {
  let db: DB;
  let close: () => Promise<void>;

  beforeEach(async () => {
    ({ db, close } = await freshShop());
  });
  afterEach(async () => {
    await close();
  });

  it("refuses staff admin access for an UNVERIFIED email matching STAFF_EMAILS", async () => {
    await db.insert(userTable).values({
      id: "attacker-1",
      name: "Attacker",
      email: "owner@hoshitha.in",
      emailVerified: false,
      role: "customer",
    });
    const staff = parseStaffList("", "owner@hoshitha.in");
    const v = await resolveViewerFromDb(db, "attacker-1", staff);
    expect(v?.isStaff).toBe(false);
    expect(v?.role).toBe("customer");
  });

  it("grants staff admin access ONLY when email or phone is verified, and revokes cleanly", async () => {
    await db.insert(userTable).values({
      id: "owner-1",
      name: "Owner",
      email: "owner@hoshitha.in",
      emailVerified: true,
      role: "customer",
    });
    const staff = parseStaffList("", "owner@hoshitha.in");
    const granted = await resolveViewerFromDb(db, "owner-1", staff);
    expect(granted?.isStaff).toBe(true);
    expect(granted?.role).toBe("admin");

    // Calling again does not emit a duplicate audit log row
    await resolveViewerFromDb(db, "owner-1", staff);
    const grantedLogs = await db.select().from(auditLog).where(eq(auditLog.action, "staff.granted"));
    expect(grantedLogs).toHaveLength(1);

    // Removing from STAFF list revokes admin access immediately
    const revoked = await resolveViewerFromDb(db, "owner-1", new Set());
    expect(revoked?.isStaff).toBe(false);
    expect(revoked?.role).toBe("customer");
  });

  it("respects temporary banExpires (expired ban allows access; active ban blocks)", async () => {
    const past = new Date(Date.now() - 60_000);
    const future = new Date(Date.now() + 60_000);
    await db.insert(userTable).values([
      { id: "ban-expired", name: "Back", email: "back@example.com", banned: true, banExpires: past },
      { id: "ban-active", name: "Blocked", email: "blocked@example.com", banned: true, banExpires: future },
      { id: "ban-perm", name: "Perm", email: "perm@example.com", banned: true, banExpires: null },
    ]);
    expect(await resolveViewerFromDb(db, "ban-expired", new Set())).not.toBeNull();
    expect(await resolveViewerFromDb(db, "ban-active", new Set())).toBeNull();
    expect(await resolveViewerFromDb(db, "ban-perm", new Set())).toBeNull();
  });

  it("refuses unverified phone COD orders and omits unverified contactEmail from orders", async () => {
    const c = await customer(db);
    await expect(
      placeOrder(db, { ...c.buyer, phoneVerified: false }, {
        lines: [{ slug: "rajmahal-emerald", qty: 1, blouse: "with", giftWrap: false }],
        addressId: c.addressId,
        idempotencyKey: key(),
      }),
    ).rejects.toThrow(/verify your mobile number/i);

    const ok = await placeOrder(db, { ...c.buyer, phoneVerified: true, emailVerified: false }, {
      lines: [{ slug: "rajmahal-emerald", qty: 1, blouse: "with", giftWrap: false }],
      addressId: c.addressId,
      idempotencyKey: key(),
    });
    expect(ok.fresh).toBe(true);
    const [row] = await db.query.order.findMany({ where: (o, { eq: is }) => is(o.number, ok.number) });
    expect(row.contactEmail).toBeNull();
  });

  it("rejects javascript:, data:, vbscript:, and http:// tracking URLs", () => {
    for (const bad of ["javascript:alert(1)", "data:text/html,<script>alert(1)</script>", "vbscript:msgbox(1)", "http://courier.example/track/1"]) {
      expect(isSafeHttpsUrl(bad)).toBe(false);
      expect(statusInput.safeParse({ number: "HB-10001", status: "shipped", trackingUrl: bad }).success).toBe(false);
    }
    expect(isSafeHttpsUrl("https://track.delhivery.com/123")).toBe(true);
    expect(statusInput.safeParse({ number: "HB-10001", status: "shipped", trackingUrl: "https://track.delhivery.com/123" }).success).toBe(true);
    expect(statusInput.safeParse({ number: "HB-10001", status: "shipped", trackingUrl: "" }).success).toBe(true);
  });

  it("requires matching UUIDs between photo src and thumb and rejects price 0 in quick updates", () => {
    const idA = "11111111-1111-4111-8111-111111111111";
    const idB = "22222222-2222-4222-8222-222222222222";
    const base = {
      name: "Test Saree",
      category: "silk",
      price: 12000,
      stock: 1,
      colourFamily: "emerald",
      occasions: ["festive"],
      blurb: "A beautiful handwoven emerald silk saree.",
    };
    expect(productInput.safeParse({ ...base, photos: [{ src: `/uploads/${idA}.webp`, thumb: `/uploads/${idB}-sm.webp`, w: 800, h: 1000 }] }).success).toBe(false);
    expect(productInput.safeParse({ ...base, photos: [{ src: `/uploads/${idA}.webp`, thumb: `/uploads/${idA}-sm.webp`, w: 800, h: 1000 }] }).success).toBe(true);
    expect(quickProductUpdateInput.safeParse({ slug: "rajmahal-emerald", price: 0 }).success).toBe(false);
    expect(quickProductUpdateInput.safeParse({ slug: "rajmahal-emerald", price: 100 }).success).toBe(true);
  });

  it("escapes SQL LIKE wildcards and refuses spoofed X-Forwarded-For when no trusted header is configured", () => {
    expect(escapeLike("100%_test\\name")).toBe("100\\%\\_test\\\\name");
    const prev = process.env.TRUSTED_PROXY_IP_HEADER;
    delete process.env.TRUSTED_PROXY_IP_HEADER;
    const h = new Headers({ "x-forwarded-for": "1.2.3.4, 5.6.7.8", "x-real-ip": "9.9.9.9" });
    expect(clientIpFromHeaders(h)).toBe("local");
    process.env.TRUSTED_PROXY_IP_HEADER = "x-real-ip";
    expect(clientIpFromHeaders(h)).toBe("9.9.9.9");
    process.env.TRUSTED_PROXY_IP_HEADER = prev;
  });

  it("enforces DB-backed rate limits across repeated calls", async () => {
    expect(await allowDb(db, "test:otp:+919999999999", 2, 60_000)).toBe(true);
    expect(await allowDb(db, "test:otp:+919999999999", 2, 60_000)).toBe(true);
    expect(await allowDb(db, "test:otp:+919999999999", 2, 60_000)).toBe(false);
  });
});
