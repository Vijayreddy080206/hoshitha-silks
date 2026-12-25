import { connection } from "next/server";
import { isDev, outbox } from "@/backend/messaging/outbox";

/** Development only: the messages the site would have sent (sign-in codes, reset links). 404 in production. */
export async function GET(req: Request) {
  await connection();
  if (!isDev || process.env.ALLOW_DEV_OUTBOX === "false") return new Response("Not found", { status: 404 });
  const to = new URL(req.url).searchParams.get("to");
  return Response.json(to ? outbox().filter((m) => m.to === to) : outbox(), { headers: { "cache-control": "no-store" } });
}
