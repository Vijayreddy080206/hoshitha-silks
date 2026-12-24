import "server-only";
import { isDev, record } from "@/backend/messaging/outbox";
import { logger } from "@/backend/logger";

/**
 * How the site reaches customers. Choose the provider in .env.local:
 *
 *   SMS_PROVIDER=msg91    MSG91_AUTH_KEY=…  MSG91_OTP_TEMPLATE_ID=…  MSG91_ORDER_TEMPLATE_ID=…
 *   SMS_PROVIDER=twilio   TWILIO_ACCOUNT_SID=…  TWILIO_AUTH_TOKEN=…  TWILIO_FROM=+1…
 *   EMAIL_PROVIDER=resend RESEND_API_KEY=…  EMAIL_FROM="Hoshitha Boutique <hello@your-domain>"
 *
 * All outbound provider requests carry an 8s AbortSignal timeout so a hung provider never
 * stalls the notification worker. In production an unset provider fails closed.
 */

const PROVIDER_TIMEOUT_MS = 8_000;

const SITE_DOMAIN = (() => {
  try {
    return new URL(process.env.BETTER_AUTH_URL ?? "http://localhost:3000").hostname;
  } catch {
    return "localhost";
  }
})();

function notConfigured(kind: string): never {
  throw new Error(`${kind} provider is not configured — set it in .env.local (see src/backend/messaging/messaging.ts)`);
}

async function twilio(phone: string, body: string) {
  const sid = process.env.TWILIO_ACCOUNT_SID ?? "";
  const res = await fetch(`https://api.twilio.com/2010-04-01/Accounts/${sid}/Messages.json`, {
    method: "POST",
    signal: AbortSignal.timeout(PROVIDER_TIMEOUT_MS),
    headers: {
      authorization: `Basic ${Buffer.from(`${sid}:${process.env.TWILIO_AUTH_TOKEN ?? ""}`).toString("base64")}`,
      "content-type": "application/x-www-form-urlencoded",
    },
    body: new URLSearchParams({ To: phone, From: process.env.TWILIO_FROM ?? "", Body: body }),
  });
  if (!res.ok) throw new Error(`Twilio refused the message (${res.status})`);
}

async function msg91(templateId: string | undefined, phone: string, vars: Record<string, string>) {
  const authKey = process.env.MSG91_AUTH_KEY;
  if (!authKey) throw new Error("MSG91_AUTH_KEY is not set in .env.local");
  if (!templateId) throw new Error("MSG91 template id is not set in .env.local");
  const res = await fetch("https://control.msg91.com/api/v5/flow", {
    method: "POST",
    signal: AbortSignal.timeout(PROVIDER_TIMEOUT_MS),
    headers: { "content-type": "application/json", authkey: authKey },
    body: JSON.stringify({
      template_id: templateId,
      short_url: "0",
      recipients: [{ mobiles: phone.replace(/^\+/, ""), ...vars }],
    }),
  });
  if (!res.ok) throw new Error(`MSG91 refused the message (${res.status})`);
  // MSG91 Flow API can return HTTP 200 with { type: "error", message: "..." }
  const text = await res.text().catch(() => "");
  if (text) {
    let parsed: { type?: string; message?: string } | null = null;
    try {
      parsed = JSON.parse(text) as { type?: string; message?: string };
    } catch {
      parsed = null;
    }
    if (parsed?.type === "error") {
      throw new Error(`MSG91 rejected the message: ${(parsed.message ?? "unknown error").slice(0, 120)}`);
    }
  }
}

/** The sign-in code by SMS. The last line enables Android Chrome WebOTP autofill. */
export async function sendOtpSms(phone: string, code: string) {
  const body = `${code} is your Hoshitha Boutique sign-in code. It expires in 5 minutes. Never share it.\n\n@${SITE_DOMAIN} #${code}`;
  const provider = process.env.SMS_PROVIDER;

  if (provider === "msg91") return msg91(process.env.MSG91_OTP_TEMPLATE_ID, phone, { otp: code });
  if (provider === "twilio") return twilio(phone, body);
  if (!isDev) notConfigured("SMS");
  logger.info("dev.sms_otp_outbox", { to: phone });
  record({ channel: "sms", to: phone, body, code });
}

/** An SMS about an order. Twilio sends the text body; MSG91 fills its DLT template with `vars`. */
export async function sendSms(phone: string, body: string, vars: Record<string, string> = {}) {
  const provider = process.env.SMS_PROVIDER;
  if (provider === "msg91") return msg91(process.env.MSG91_ORDER_TEMPLATE_ID, phone, vars);
  if (provider === "twilio") return twilio(phone, body);
  if (!isDev) notConfigured("SMS");
  logger.info("dev.sms_outbox", { to: phone });
  record({ channel: "sms", to: phone, body });
}

/** An email (password reset, address confirmation, order receipt). */
export async function sendEmail(to: string, subject: string, text: string, link?: string) {
  if (to.endsWith(".invalid")) return;
  const provider = process.env.EMAIL_PROVIDER;

  if (provider === "resend") {
    const apiKey = process.env.RESEND_API_KEY;
    if (!apiKey) throw new Error("RESEND_API_KEY is not set in .env.local");
    const from = process.env.EMAIL_FROM ?? "Hoshitha Boutique <onboarding@resend.dev>";
    if (!isDev && from.includes("onboarding@resend.dev")) {
      logger.warn("email.using_sandbox_sender");
    }
    const res = await fetch("https://api.resend.com/emails", {
      method: "POST",
      signal: AbortSignal.timeout(PROVIDER_TIMEOUT_MS),
      headers: { authorization: `Bearer ${apiKey}`, "content-type": "application/json" },
      body: JSON.stringify({ from, to, subject, text }),
    });
    if (!res.ok) throw new Error(`Resend refused the email (${res.status})`);
    return;
  }

  if (!isDev) notConfigured("Email");
  logger.info("dev.email_outbox", { to, subject });
  record({ channel: "email", to, subject, body: text, link });
}
