import { notFound } from "next/navigation";
import OutboxView from "@/frontend/components/dev/OutboxView";

export const metadata = { title: "Development outbox", robots: { index: false } };

/** Development only — the sign-in codes and emails the site would have sent. */
export default function Page() {
  if (process.env.NODE_ENV !== "development" || process.env.ALLOW_DEV_OUTBOX === "false") notFound();
  return <OutboxView />;
}
