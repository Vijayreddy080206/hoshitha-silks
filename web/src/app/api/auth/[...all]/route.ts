import { toNextJsHandler } from "better-auth/next-js";
import { auth } from "@/backend/auth/auth";
import { dbReady } from "@/database";

/** Every sign-in request (codes, passwords, sessions) — after the database is ready. */
const handler = toNextJsHandler(auth);

function isBlockedAuthPath(req: Request) {
  const path = new URL(req.url).pathname;
  return path.startsWith("/api/auth/admin");
}

export async function GET(req: Request) {
  if (isBlockedAuthPath(req)) return new Response("Not found", { status: 404 });
  await dbReady();
  return handler.GET(req);
}

export async function POST(req: Request) {
  if (isBlockedAuthPath(req)) return new Response("Not found", { status: 404 });
  await dbReady();
  return handler.POST(req);
}
