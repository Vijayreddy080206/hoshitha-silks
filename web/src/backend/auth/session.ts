import "server-only";
import { cache } from "react";
import { headers } from "next/headers";
import { and, eq, isNull, ne, or } from "drizzle-orm";
import { auth } from "@/backend/auth/auth";
import { getDb, type DB } from "@/database";
import { auditLog, user as userTable } from "@/database/schema";
import { normalizeIndianMobile } from "@/shared/phone";
import { AuthError } from "@/backend/result";

/**
 * Who is asking — the one place the server reads the session (the Data Access Layer).
 *
 * Staff are named in .env.local:  STAFF_PHONES=+9198…,+9197…   STAFF_EMAILS=owner@…
 * IMPORTANT: An identity only grants staff access once it is VERIFIED (emailVerified === true
 * or phoneNumberVerified === true), preventing an attacker from claiming an unregistered staff
 * email via sign-up or email linking.
 */
export function parseStaffList(phonesRaw = process.env.STAFF_PHONES ?? "", emailsRaw = process.env.STAFF_EMAILS ?? "") {
  const raw = `${phonesRaw},${emailsRaw}`;
  return new Set(
    raw
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean)
      .map((s) => (s.includes("@") ? s.toLowerCase() : (normalizeIndianMobile(s) ?? s))),
  );
}

export type Viewer = {
  id: string;
  name: string;
  email: string;
  emailVerified: boolean;
  phone: string | null;
  phoneVerified: boolean;
  role: string;
  isStaff: boolean;
};

/** Pure authorization evaluator — exported so tests can exercise every branch directly. */
export async function resolveViewerFromDb(db: DB, userId: string, staff = parseStaffList()): Promise<Viewer | null> {
  const [row] = await db.select().from(userTable).where(eq(userTable.id, userId)).limit(1);
  if (!row) return null;

  // Respect temporary ban expiration
  const isBanned = Boolean(row.banned && (!row.banExpires || row.banExpires > new Date()));
  if (isBanned) return null;

  const emailVerified = Boolean(row.emailVerified);
  const phoneVerified = Boolean(row.phoneNumberVerified);
  const isStaff =
    (emailVerified && staff.has(row.email.toLowerCase())) ||
    (phoneVerified && !!row.phoneNumber && staff.has(row.phoneNumber));

  const role = isStaff ? "admin" : row.role === "admin" ? "customer" : (row.role ?? "customer");
  if (role !== row.role) {
    // Conditional update so concurrent requests log the transition exactly once
    const updated = await db
      .update(userTable)
      .set({ role })
      .where(and(eq(userTable.id, row.id), or(ne(userTable.role, role), isNull(userTable.role))))
      .returning({ id: userTable.id });
    if (updated.length > 0) {
      await db.insert(auditLog).values({
        actorId: null,
        action: isStaff ? "staff.granted" : "staff.removed",
        entity: "user",
        entityId: row.id,
        data: { via: "STAFF list in settings" },
      });
    }
  }
  return {
    id: row.id,
    name: row.name,
    email: row.email,
    emailVerified,
    phone: row.phoneNumber,
    phoneVerified,
    role,
    isStaff,
  };
}

/** The signed-in customer, read fresh from the database (once per request), or null. */
export const getViewer = cache(async (): Promise<Viewer | null> => {
  const h = await headers();
  const db = await getDb();
  const s = await auth.api.getSession({ headers: h, query: { disableCookieCache: true } });
  if (!s) return null;
  if ((s.session as { impersonatedBy?: string | null }).impersonatedBy) return null;
  return resolveViewerFromDb(db, s.user.id);
});

export async function requireViewer(): Promise<Viewer> {
  const v = await getViewer();
  if (!v) throw new AuthError("Please sign in to continue.");
  return v;
}

export async function requireStaff(): Promise<Viewer> {
  const v = await requireViewer();
  if (!v.isStaff) throw new AuthError("This area is for Hoshitha staff only.");
  return v;
}
