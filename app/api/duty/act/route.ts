import { sql } from "@/lib/server/db";
import { cleanNote, publicPerson, requireApp } from "@/lib/server/duty/request";
import { bumpRev } from "@/lib/server/duty/signal";
import { checkIn, checkOut, handoverFor, liveScreen, personById, phoneByToken, undoCheckIn } from "@/lib/server/duty/store";
import { PASS_COOKIE, PHONE_COOKIE, cookieOf, readPass, screenOf, tokenHash, type Pass } from "@/lib/server/duty/tokens";
import { handle, HttpError, ok, readBody } from "@/lib/server/http";

export const dynamic = "force-dynamic";

const LATE = "That took too long. Start again from the entrance screen.";

/**
 * Check in or out. A phone uses what its last scan gave it. The entrance screen sends the pass it got for a
 * staff number. A phone can also take back the check in it has just made.
 */
export const POST = handle(async (req) => {
  requireApp(req);
  const b = await readBody<{ pass?: string; action?: string; note?: string }>(req);
  if (b.action !== "in" && b.action !== "out" && b.action !== "undo") throw new HttpError(400, "Invalid request.");
  const onScreen = b.pass !== undefined;
  let pass: Pass | null = null;
  // Taking a check in back needs no fresh scan: the phone that made it is proof enough.
  if (b.action !== "undo" || onScreen) {
    pass = await readPass(onScreen ? b.pass : cookieOf(req, PASS_COOKIE));
    if (!pass || (onScreen ? !pass.p : pass.p || !pass.ok)) throw new HttpError(401, LATE);
  }
  const s = sql();

  if (onScreen) {
    const screen = await screenOf(req);
    if (!screen || screen.id !== pass!.s || !(await liveScreen(s, screen.id))) throw new HttpError(403, "Use the entrance screen to do that.");
  }
  const token = onScreen ? "" : cookieOf(req, PHONE_COOKIE);
  const phone = token ? await phoneByToken(s, await tokenHash(token)) : null;
  const person = onScreen ? await personById(s, pass!.p!) : phone;
  if (!person) throw new HttpError(401, "This phone is not linked. Scan the screen again.");
  if (phone?.phone === "waiting") throw new HttpError(403, "HR has to approve this phone first.");
  // what the screen records, and what a phone records before HR has seen it, is confirmed by HR afterwards
  const confirm = onScreen || phone!.phone === "new";

  if (b.action === "undo") {
    if (onScreen || !(await undoCheckIn(s, person))) throw new HttpError(409, "It is too late to undo. Ask HR.");
    await bumpRev();
    return ok({ action: "undo", person: publicPerson(person) });
  }
  if (b.action === "in") {
    const done = await checkIn(s, person, onScreen ? "screen" : "phone", pass!.at ?? Date.now(), confirm);
    await bumpRev();
    return ok({ action: "in", at: done.inAt, late: done.late, already: done.already, confirm, person: publicPerson(person), handover: await handoverFor(s, person.area, person.id) });
  }
  const note = cleanNote(b.note);
  const done = await checkOut(s, person, onScreen ? "screen" : "phone", note, confirm);
  if (!done) throw new HttpError(409, "You are not checked in.");
  await bumpRev();
  return ok({ action: "out", at: done.outAt, since: done.inAt, early: done.early, noted: !!note, confirm, person: publicPerson(person) });
});
