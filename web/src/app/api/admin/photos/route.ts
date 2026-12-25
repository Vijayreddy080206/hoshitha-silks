import { getViewer } from "@/backend/auth/session";
import { getDb } from "@/database";
import { allowDb } from "@/backend/rate-limit";
import { UserError } from "@/backend/result";
import { MAX_PHOTO_BYTES, savePhoto } from "@/backend/storage/photos";

/** Reject requests slightly larger than the max photo size before buffering multipart data. */
const MAX_REQUEST_BYTES = MAX_PHOTO_BYTES + 1024 * 1024;

function isSameOrigin(req: Request): boolean {
  const origin = req.headers.get("origin");
  if (!origin) return true; // non-browser clients without Origin
  try {
    const reqUrl = new URL(req.url);
    const originUrl = new URL(origin);
    if (originUrl.origin === reqUrl.origin) return true;
    const configured = process.env.BETTER_AUTH_URL;
    return Boolean(configured && originUrl.origin === new URL(configured).origin);
  } catch {
    return false;
  }
}

/**
 * The back office's photo upload: one photo per request, staff only, CSRF origin-checked,
 * size-checked before buffering, and rate-limited per staff user.
 */
export async function POST(req: Request) {
  if (!isSameOrigin(req)) {
    return Response.json({ error: "Cross-origin upload refused." }, { status: 403 });
  }
  const v = await getViewer();
  if (!v) return Response.json({ error: "Please sign in as staff to upload photos." }, { status: 401 });
  if (!v.isStaff) return Response.json({ error: "This area is for Hoshitha staff only." }, { status: 403 });

  const rawLen = req.headers.get("content-length");
  if (rawLen !== null) {
    const contentLength = Number(rawLen);
    if (!Number.isFinite(contentLength) || contentLength < 0 || contentLength > MAX_REQUEST_BYTES) {
      return Response.json({ error: "That photo is over 12 MB — please choose a smaller one." }, { status: 413 });
    }
  }

  const db = await getDb();
  const allowed = await allowDb(db, `photo-upload:${v.id}`, 30, 5 * 60_000);
  if (!allowed) {
    return Response.json({ error: "Too many uploads in a short time — please wait a minute." }, { status: 429 });
  }

  try {
    const form = await req.formData();
    const file = form.get("photo");
    if (!(file instanceof Blob)) return Response.json({ error: "No photo was sent." }, { status: 400 });
    return Response.json(await savePhoto(file));
  } catch (e) {
    if (e instanceof UserError) return Response.json({ error: e.message }, { status: 400 });
    console.error("[upload]", e);
    return Response.json({ error: "The upload did not finish. Please try again." }, { status: 500 });
  }
}
