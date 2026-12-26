import { STAFF_NO } from "@/lib/duty/rules";
import { sql } from "@/lib/server/db";
import { phoneState } from "@/lib/server/duty/phone";
import { phoneName, requireApp } from "@/lib/server/duty/request";
import { linkPhone, liveScreen, personByNo, phoneByToken } from "@/lib/server/duty/store";
import { PASS_COOKIE, PHONE_COOKIE, cookieOf, newToken, readPass, tokenHash } from "@/lib/server/duty/tokens";
import { handle, HttpError, ok, readBody } from "@/lib/server/http";

export const dynamic = "force-dynamic";

/** What the phone may do now, from what its last scan gave it. */
export const GET = handle(async (req) => phoneState(sql(), req, await readPass(cookieOf(req, PASS_COOKIE))));

/** Links this phone to a staff number, the first time. Human resources confirms it afterwards. */
export const POST = handle(async (req) => {
  requireApp(req);
  const pass = await readPass(cookieOf(req, PASS_COOKIE));
  if (!pass || pass.p || !pass.ok) throw new HttpError(401, "That took too long. Scan the screen again.");
  const b = await readBody<{ staffNo?: string }>(req);
  const staffNo = String(b.staffNo ?? "");
  if (!STAFF_NO.test(staffNo)) throw new HttpError(400, "A staff number is four digits.");
  const s = sql();
  if (!(await liveScreen(s, pass.s))) throw new HttpError(401, "That screen was removed. Scan the screen again.");
  const person = await personByNo(s, staffNo);
  if (!person) throw new HttpError(404, `No one has staff number ${staffNo}. Check your badge.`);
  const old = cookieOf(req, PHONE_COOKIE);
  const oldHash = old ? await tokenHash(old) : "";
  const owner = old ? await phoneByToken(s, oldHash) : null;
  if (owner && owner.id !== person.id) throw new HttpError(409, `This phone belongs to ${owner.name}. One phone is for one person. HR can unlink it.`);
  if (owner) return phoneState(s, req, pass);
  const token = newToken();
  await linkPhone(s, person, await tokenHash(token), oldHash, phoneName(req.headers.get("user-agent")), pass.at ?? Date.now());
  // the answer carries the new phone's cookie
  return phoneState(s, req, pass, token);
});
