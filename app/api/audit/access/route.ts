import { logEvent, parseAccess } from "@/lib/server/audit-events";
import { guardRead, sql } from "@/lib/server/db";
import { handle, HttpError, ok, readBody, requireUser } from "@/lib/server/http";

export const dynamic = "force-dynamic";

/** A screen reporting that it opened a patient's record or downloaded a file. */
export const POST = handle(async (req) => {
  const u = await requireUser(req, { write: true });
  const { event, patientId, onceInMinutes } = parseAccess(await readBody(req, 2000), u.role);
  const s = sql();
  const [, found] = await s.transaction([guardRead(s, u), patientId ? s.query(`select 1 from patients where id = $1`, [patientId]) : s.query(`select 1`)]);
  if (!found.length) throw new HttpError(404, "That record no longer exists.");
  await logEvent(s, { ...event, actor: u.email }, { onceInMinutes });
  return ok({ ok: true });
});
