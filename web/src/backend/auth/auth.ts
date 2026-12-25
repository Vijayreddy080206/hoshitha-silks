import "server-only";
import { betterAuth } from "better-auth";
import { APIError } from "better-auth/api";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import { nextCookies } from "better-auth/next-js";
import { phoneNumber } from "better-auth/plugins";
import { getDb, lazyDb } from "@/database";
import { account, rateLimit, session, user, verification } from "@/database/schema";
import { sendEmail, sendOtpSms } from "@/backend/messaging/messaging";
import { trustedIpHeaderName } from "@/backend/ip";
import { allowDb } from "@/backend/rate-limit";
import { isIndianMobile, phoneEmail } from "@/shared/phone";

const DAY = 60 * 60 * 24;
const tidyName = (n: string | null | undefined) => (n ?? "").replace(/\s+/g, " ").trim().slice(0, 60);

const isProdBuild = process.env.NEXT_PHASE === "phase-production-build";
const isProd = process.env.NODE_ENV === "production" && !isProdBuild;

function resolveBaseUrl() {
  const url = process.env.BETTER_AUTH_URL ?? (isProd ? "" : "http://localhost:3000");
  if (isProd) {
    if (!url || !url.startsWith("https://")) {
      throw new Error("BETTER_AUTH_URL must be set to an https:// URL in production.");
    }
  }
  return url || "http://localhost:3000";
}

function resolveSecret() {
  const secret = process.env.BETTER_AUTH_SECRET;
  if (isProd && (!secret || secret.length < 32)) {
    throw new Error("BETTER_AUTH_SECRET must be set to at least 32 characters in production.");
  }
  return secret;
}

const baseURL = resolveBaseUrl();
const ipHeader = trustedIpHeaderName();

/**
 * Sign-in for Hoshitha.
 *
 *  - Phone + one-time code (SMS). The first code for a new number creates the account.
 *    Per-phone cooldown is enforced in PostgreSQL so rotating IPs cannot pump SMS.
 *  - Email + password (scrypt, 8–128 characters; forgotten passwords reset by 1-hour link).
 *  - Staying signed in: 60-day rolling sessions with `cookieCache` disabled so sign-outs,
 *    password resets and bans revoke access immediately.
 *  - Rate limiting: DB-backed per route, trusting only an explicitly configured proxy IP header.
 *  - Staff access: managed exclusively by `backend/auth/session.ts` from verified identities
 *    matching `STAFF_PHONES` / `STAFF_EMAILS` — Better Auth's `admin()` HTTP plugin is NOT
 *    mounted so `/api/auth/admin/*` cannot bypass the staff list or audit log.
 */
export const auth = betterAuth({
  appName: "Hoshitha Boutique",
  baseURL,
  secret: resolveSecret(),
  trustedOrigins: [baseURL],
  database: drizzleAdapter(lazyDb(), { provider: "pg", schema: { user, session, account, verification, rateLimit } }),

  emailAndPassword: {
    enabled: true,
    minPasswordLength: 8,
    maxPasswordLength: 128,
    autoSignIn: true,
    resetPasswordTokenExpiresIn: 60 * 60,
    revokeSessionsOnPasswordReset: true,
    sendResetPassword: async ({ user: u, url }) => {
      await sendEmail(
        u.email,
        "Reset your Hoshitha password",
        `Namaste ${u.name},\n\nUse this link within an hour to choose a new password:\n${url}\n\nIf you did not ask for this, you can ignore this email.`,
        url,
      );
    },
  },
  emailVerification: {
    sendOnSignUp: true,
    autoSignInAfterVerification: true,
    sendVerificationEmail: async ({ user: u, url }) => {
      await sendEmail(
        u.email,
        "Confirm your email for Hoshitha",
        `Namaste ${u.name},\n\nPlease confirm this is your email:\n${url}`,
        url,
      );
    },
  },

  session: {
    expiresIn: 60 * DAY,
    updateAge: DAY,
    freshAge: DAY,
    // disabled so revoked sessions (password reset, sign-out everywhere, bans) stop working immediately
    cookieCache: { enabled: false },
  },

  rateLimit: {
    enabled: true,
    storage: "database",
    window: 60,
    max: 100,
    customRules: {
      "/phone-number/send-otp": { window: 60, max: 3 },
      "/phone-number/verify": { window: 60, max: 10 },
      "/sign-in/email": { window: 60, max: 8 },
      "/sign-up/email": { window: 10 * 60, max: 5 },
      "/request-password-reset": { window: 10 * 60, max: 3 },
    },
  },

  databaseHooks: {
    user: {
      create: { before: async (u) => ({ data: { ...u, name: tidyName(u.name), role: "customer" } }) },
      update: { before: async (u) => ({ data: "name" in u && typeof u.name === "string" ? { ...u, name: tidyName(u.name) } : u }) },
    },
  },

  advanced: {
    cookiePrefix: "hb",
    useSecureCookies: baseURL.startsWith("https://"),
    ipAddress: {
      // Only pass a single-value trusted proxy header to Better Auth (Better Auth parses XFF
      // left-to-right, which is client-spoofable unless rewritten to a single IP by the proxy).
      ipAddressHeaders: ipHeader && ipHeader !== "x-forwarded-for" ? [ipHeader] : [],
    },
  },

  plugins: [
    phoneNumber({
      otpLength: 6,
      expiresIn: 5 * 60,
      allowedAttempts: 5,
      phoneNumberValidator: (p) => isIndianMobile(p),
      sendOTP: async ({ phoneNumber: p, code }) => {
        const db = await getDb();
        // Per-phone DB-backed cooldown (max 3 OTPs / 10 min) stops distributed SMS pumping
        const ok = await allowDb(db, `otp-phone:${p}`, 3, 10 * 60_000);
        if (!ok) {
          throw new APIError("TOO_MANY_REQUESTS", { message: "Too many codes sent to this number. Please wait a few minutes." });
        }
        await sendOtpSms(p, code);
      },
      signUpOnVerification: {
        getTempEmail: (p) => phoneEmail(p),
        getTempName: () => "",
      },
    }),
    nextCookies(),
  ],
});

export type Session = typeof auth.$Infer.Session;
