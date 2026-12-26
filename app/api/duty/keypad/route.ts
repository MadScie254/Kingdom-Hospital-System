import { PIN, SETUP_CODE, STAFF_NO, firstName } from "@/lib/duty/rules";
import { sql } from "@/lib/server/db";
import { publicPerson, requireApp } from "@/lib/server/duty/request";
import { liveScreen, locked, personByNo, personByPin, setPin, statusOf, useCode, wrongTry, type Person } from "@/lib/server/duty/store";
import { screenOf, sealPass } from "@/lib/server/duty/tokens";
import { handle, HttpError, ok, readBody } from "@/lib/server/http";

export const dynamic = "force-dynamic";

/**
 * For someone without their phone, on the entrance screen only. First the staff number, then the PIN.
 * Someone who has never had a PIN proves who they are with a setup code from Human resources, and chooses one.
 */
export const POST = handle(async (req) => {
  requireApp(req);
  const screen = await screenOf(req);
  if (!screen) throw new HttpError(401, "This screen has not been set up.");
  const b = await readBody<{ staffNo?: string; pin?: string; code?: string }>(req);
  const staffNo = String(b.staffNo ?? "");
  if (!STAFF_NO.test(staffNo)) throw new HttpError(400, "A staff number is four digits.");
  const s = sql();
  if (!(await liveScreen(s, screen.id))) throw new HttpError(401, "This screen was removed.");
  const person = await personByNo(s, staffNo);
  if (!person) throw new HttpError(404, `No one has staff number ${staffNo}. Check your badge.`);
  if (b.pin === undefined) return ok({ step: person.hasPin ? "pin" : "code", first: firstName(person.name) });

  const pin = String(b.pin);
  if (!PIN.test(pin)) throw new HttpError(400, "A PIN is four digits.");
  if (await locked(s, staffNo)) throw new HttpError(429, "Too many wrong tries. Wait 15 minutes, or ask HR.");
  let who: Person | null = person;
  if (b.code !== undefined) {
    if (!SETUP_CODE.test(String(b.code)) || (await useCode(s, staffNo, String(b.code))) !== person.id) {
      await wrongTry(s, staffNo);
      throw new HttpError(401, "That code is not right or has expired. Ask HR for a new one.");
    }
    await setPin(s, person.id, pin);
  } else {
    who = await personByPin(s, staffNo, pin);
    if (!who) {
      await wrongTry(s, staffNo);
      throw new HttpError(401, "That PIN is not right.");
    }
  }
  return ok({ step: "ready", person: publicPerson(who), status: await statusOf(s, who.id), pass: await sealPass({ s: screen.id, n: "", p: who.id }, 90) });
});
