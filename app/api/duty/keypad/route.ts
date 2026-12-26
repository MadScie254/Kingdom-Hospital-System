import { STAFF_NO } from "@/lib/duty/rules";
import { sql } from "@/lib/server/db";
import { publicPerson, requireApp } from "@/lib/server/duty/request";
import { liveScreen, personByNo, statusOf } from "@/lib/server/duty/store";
import { screenOf, sealPass } from "@/lib/server/duty/tokens";
import { handle, HttpError, ok, readBody } from "@/lib/server/http";

export const dynamic = "force-dynamic";

/**
 * For someone without their phone, on the entrance screen only: the staff number is enough. What they then
 * record is marked for Human resources to confirm.
 */
export const POST = handle(async (req) => {
  requireApp(req);
  const screen = await screenOf(req);
  if (!screen) throw new HttpError(401, "This screen has not been set up.");
  const b = await readBody<{ staffNo?: string }>(req);
  const staffNo = String(b.staffNo ?? "");
  if (!STAFF_NO.test(staffNo)) throw new HttpError(400, "A staff number is four digits.");
  const s = sql();
  if (!(await liveScreen(s, screen.id))) throw new HttpError(401, "This screen was removed.");
  const person = await personByNo(s, staffNo);
  if (!person) throw new HttpError(404, `No one has staff number ${staffNo}. Check your badge.`);
  return ok({ person: publicPerson(person), status: await statusOf(s, person.id), pass: await sealPass({ s: screen.id, n: "", p: person.id }, 90) });
});
