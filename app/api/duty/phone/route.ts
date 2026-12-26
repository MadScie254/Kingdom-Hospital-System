import { PIN, SETUP_CODE, STAFF_NO } from "@/lib/duty/rules";
import { clientIp } from "@/lib/server/client-ip";
import { sql } from "@/lib/server/db";
import { phoneName, publicPerson, requireApp } from "@/lib/server/duty/request";
import { linkPhone, liveScreen, locked, personById, personByPhone, setPin, statusOf, useCode, wifiRequired, wrongTry } from "@/lib/server/duty/store";
import { PHONE_COOKIE, PHONE_MAX_AGE, cookieOf, netHash, newToken, readPass, readQr, sealPass, setCookie, tokenHash } from "@/lib/server/duty/tokens";
import { handle, HttpError, ok, readBody } from "@/lib/server/http";

export const dynamic = "force-dynamic";

/** What a phone that opened the page may do. `k` is what it read from the entrance screen. */
export const GET = handle(async (req) => {
  const k = new URL(req.url).searchParams.get("k");
  const s = sql();
  const token = cookieOf(req, PHONE_COOKIE);
  const person = token ? await personByPhone(s, await tokenHash(token)) : null;
  const me = person ? { person: publicPerson(person), status: await statusOf(s, person.id) } : {};
  if (!k) return ok({ state: "idle", ...me });
  const qr = await readQr(k);
  if (!qr || !(await liveScreen(s, qr.screenId))) return ok({ state: "expired", ...me });
  const here = await netHash(clientIp(req));
  if (here !== qr.net && (await wifiRequired(s))) return ok({ state: "offsite", ...me });
  const res = ok({ state: person ? "ready" : "link", pass: await sealPass({ s: qr.screenId, n: here }, 180), ...me });
  // Each use keeps the phone linked for another year.
  if (person) res.headers.append("set-cookie", setCookie(PHONE_COOKIE, token, PHONE_MAX_AGE));
  return res;
});

/** Links this phone to a staff number with the one time code from Human resources. */
export const POST = handle(async (req) => {
  requireApp(req);
  const b = await readBody<{ pass?: string; staffNo?: string; code?: string; pin?: string }>(req);
  const pass = await readPass(b.pass);
  if (!pass || pass.p) throw new HttpError(401, "That code has expired. Scan the screen again.");
  const staffNo = String(b.staffNo ?? ""), code = String(b.code ?? ""), pin = String(b.pin ?? "");
  if (!STAFF_NO.test(staffNo) || !SETUP_CODE.test(code)) throw new HttpError(400, "Enter your four digit staff number and the six digit code from HR.");
  if (!PIN.test(pin)) throw new HttpError(400, "Choose a PIN of four digits.");
  const s = sql();
  if (pass.n !== (await netHash(clientIp(req))) && (await wifiRequired(s))) throw new HttpError(403, "Connect to the hospital Wi Fi, then scan again.");
  if (await locked(s, staffNo)) throw new HttpError(429, "Too many wrong tries. Wait 15 minutes, or ask HR.");
  const old = cookieOf(req, PHONE_COOKIE);
  const oldHash = old ? await tokenHash(old) : "";
  const owner = old ? await personByPhone(s, oldHash) : null;
  if (owner && owner.staffNo !== staffNo) throw new HttpError(409, `This phone belongs to ${owner.name}. One phone is for one person. HR can unlink it.`);
  const personId = await useCode(s, staffNo, code);
  if (!personId) {
    await wrongTry(s, staffNo);
    throw new HttpError(401, "That staff number and code do not match, or the code has expired. Ask HR for a new one.");
  }
  const person = await personById(s, personId);
  if (!person) throw new HttpError(401, "That staff number is switched off. Ask HR.");
  const token = newToken();
  await linkPhone(s, person, await tokenHash(token), oldHash, phoneName(req.headers.get("user-agent")));
  await setPin(s, person.id, pin);
  const res = ok({ state: "ready", pass: b.pass, person: publicPerson(person), status: await statusOf(s, person.id) });
  res.headers.append("set-cookie", setCookie(PHONE_COOKIE, token, PHONE_MAX_AGE));
  return res;
});
