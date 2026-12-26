/** What a phone that opened the check in page is told, whichever route it asked. */
import { autoCheckIn } from "../../duty/rules";
import { readSession } from "../auth";
import type { Sql } from "../db";
import { ok } from "../http";
import { publicPerson } from "./request";
import { hospitalPlace, liveScreen, phoneByToken, statusOf } from "./store";
import { PHONE_COOKIE, PHONE_MAX_AGE, cookieOf, setCookie, tokenHash, type Pass } from "./tokens";

/**
 * `pass` is what the last scan gave, if it is still good. `token` is the phone's own cookie.
 * States: idle (no scan), expired, where (say where you are), offsite, link (first time), waiting (HR has
 * to approve this phone), ready.
 */
export async function phoneState(s: Sql, req: Request, pass: Pass | null, token = cookieOf(req, PHONE_COOKIE)) {
  const phone = token ? await phoneByToken(s, await tokenHash(token)) : null;
  const status = phone && phone.phone !== "waiting" ? await statusOf(s, phone.id) : null;
  const me = phone ? { person: publicPerson(phone), status, confirm: phone.phone !== "ok", since: phone.linkedAt } : {};
  // an administrator standing at the entrance can set the hospital's location from this page
  const admin = (await readSession(req))?.role === "admin";
  const say = (state: string, more: object = {}) => {
    const res = ok({ state, ...me, ...more, ...(admin ? { canPlace: true } : {}) });
    // each use keeps the phone linked for another year
    if (phone) res.headers.append("set-cookie", setCookie(PHONE_COOKIE, token, PHONE_MAX_AGE));
    return res;
  };
  if (pass && !(await liveScreen(s, pass.s))) return say("expired");
  if (pass && !pass.ok) return say((await hospitalPlace(s)) ? "where" : "offsite");
  if (phone?.phone === "waiting") return say("waiting");
  if (!pass) return say("idle");
  return phone ? say("ready", { auto: autoCheckIn(status!, Date.now()) }) : say("link");
}
