import { ipOf, logEvent } from "@/lib/server/audit-events";
import { clearCookie, readSession } from "@/lib/server/auth";
import { sql } from "@/lib/server/db";
import { handle, ok } from "@/lib/server/http";

export const POST = handle(async (req) => {
  const who = await readSession(req);
  if (who) await logEvent(sql(), { actor: who.email, action: "session.logout", collection: "session", recordId: who.uid, detail: ipOf(req) ? `from ${ipOf(req)}` : null });
  const res = ok({ ok: true });
  res.headers.append("set-cookie", clearCookie());
  return res;
});
