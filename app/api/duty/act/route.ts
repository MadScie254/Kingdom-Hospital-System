import { clientIp } from "@/lib/server/client-ip";
import { sql } from "@/lib/server/db";
import { cleanNote, publicPerson, requireApp } from "@/lib/server/duty/request";
import { bumpRev } from "@/lib/server/duty/signal";
import { checkIn, checkOut, handoverFor, liveScreen, personById, personByPhone, wifiRequired, type Person, type Via } from "@/lib/server/duty/store";
import { PHONE_COOKIE, cookieOf, netHash, readPass, screenOf, tokenHash } from "@/lib/server/duty/tokens";
import { handle, HttpError, ok, readBody } from "@/lib/server/http";

export const dynamic = "force-dynamic";

/** Check in or out, from a linked phone that just scanned, or from the entrance screen after a PIN. */
export const POST = handle(async (req) => {
  requireApp(req);
  const b = await readBody<{ pass?: string; action?: string; note?: string }>(req);
  if (b.action !== "in" && b.action !== "out") throw new HttpError(400, "Invalid request.");
  const pass = await readPass(b.pass);
  if (!pass) throw new HttpError(401, "That took too long. Start again from the entrance screen.");
  const s = sql();
  let person: Person | null = null;
  let via: Via = "phone";
  if (pass.p) {
    const screen = await screenOf(req);
    if (!screen || screen.id !== pass.s || !(await liveScreen(s, screen.id))) throw new HttpError(403, "Use the entrance screen to do that.");
    person = await personById(s, pass.p);
    via = "screen";
  } else {
    if (pass.n !== (await netHash(clientIp(req))) && (await wifiRequired(s))) throw new HttpError(403, "Connect to the hospital Wi Fi, then scan again.");
    const token = cookieOf(req, PHONE_COOKIE);
    person = token ? await personByPhone(s, await tokenHash(token)) : null;
  }
  if (!person) throw new HttpError(401, "This phone is not linked. Ask HR for a setup code.");

  if (b.action === "in") {
    const done = await checkIn(s, person, via);
    await bumpRev();
    return ok({ action: "in", at: done.inAt, late: done.late, already: done.already, person: publicPerson(person), handover: await handoverFor(s, person.area, person.id) });
  }
  const note = cleanNote(b.note);
  const done = await checkOut(s, person, via, note);
  if (!done) throw new HttpError(409, "You are not checked in.");
  await bumpRev();
  return ok({ action: "out", at: done.outAt, since: done.inAt, noted: !!note, person: publicPerson(person) });
});
