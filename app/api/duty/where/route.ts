import { atHospital } from "@/lib/duty/rules";
import { sql } from "@/lib/server/db";
import { phoneState } from "@/lib/server/duty/phone";
import { fixOf, requireApp } from "@/lib/server/duty/request";
import { hospitalPlace } from "@/lib/server/duty/store";
import { PASS_COOKIE, cookieOf, readPass, sealPass, setCookie } from "@/lib/server/duty/tokens";
import { handle, HttpError, readBody } from "@/lib/server/http";

export const dynamic = "force-dynamic";

/**
 * A phone that is not on the hospital Wi Fi says where it is. Only whether that was close enough is kept,
 * in the phone's own pass. The position itself is stored nowhere.
 */
export const POST = handle(async (req) => {
  requireApp(req);
  const pass = await readPass(cookieOf(req, PASS_COOKIE));
  if (!pass || pass.p) throw new HttpError(401, "That took too long. Scan the screen again.");
  const fix = fixOf(await readBody(req));
  const s = sql();
  const place = await hospitalPlace(s);
  if (!place || !atHospital(place, fix)) throw new HttpError(403, "You do not seem to be at the hospital. Connect to the hospital Wi Fi, then scan again.");
  const left = Math.ceil((pass.exp - Date.now()) / 1000);
  const here = { ...pass, ok: "place" as const };
  const res = await phoneState(s, req, here);
  res.headers.append("set-cookie", setCookie(PASS_COOKIE, await sealPass(here, left), left));
  return res;
});
