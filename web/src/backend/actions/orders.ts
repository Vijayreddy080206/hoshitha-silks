"use server";

import { getDb } from "@/database";
import { requireViewer } from "@/backend/auth/session";
import { allowDb } from "@/backend/rate-limit";
import { run, UserError } from "@/backend/result";
import { cancelOwnOrder, placeOrder as place } from "@/backend/services/orders";
import { sendMessagesSoon } from "@/backend/messaging/dispatch";

/** The checkout's "Place order" — rate-limited per account; rules live in backend/services/orders.ts. */
export async function placeOrder(input: unknown) {
  return run(async () => {
    const v = await requireViewer();
    const db = await getDb();
    const ok = await allowDb(db, `place-order:${v.id}`, 5, 10 * 60_000);
    if (!ok) throw new UserError("Too many orders placed in a short time. Please wait a few minutes and try again.");
    const r = await place(db, v, input);
    if (r.fresh) sendMessagesSoon();
    return { number: r.number };
  });
}

/** "Cancel this order" on the order page — allowed until we have confirmed it with her. */
export async function cancelMyOrder(number: string) {
  return run(async () => {
    const v = await requireViewer();
    const db = await getDb();
    await cancelOwnOrder(db, v.id, String(number).toUpperCase());
    sendMessagesSoon();
    return true;
  });
}
