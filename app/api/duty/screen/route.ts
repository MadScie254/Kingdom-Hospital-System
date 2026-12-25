import { clearCookie } from "@/lib/server/auth";
import { auditLast, guard, sql } from "@/lib/server/db";
import { readRev } from "@/lib/server/duty/signal";
import { liveScreen, watchShifts } from "@/lib/server/duty/store";
import { SCREEN_COOKIE, SCREEN_MAX_AGE, screenOf, seal, setCookie } from "@/lib/server/duty/tokens";
import { fail, handle, HttpError, ok, readBody, requireUser } from "@/lib/server/http";

export const dynamic = "force-dynamic";

/** What the watch draws. Only a screen an administrator set up is answered. */
export const GET = handle(async (req) => {
  const screen = await screenOf(req);
  if (!screen) throw new HttpError(401, "This screen has not been set up.");
  const s = sql();
  const alive = await liveScreen(s, screen.id);
  if (!alive) {
    const res = fail(401, "This screen was removed.");
    res.headers.append("set-cookie", setCookie(SCREEN_COOKIE, "", 0));
    return res;
  }
  // The number is read first: a check in that lands while the shifts are read is then picked up next time.
  const rev = await readRev();
  return ok({ screen: alive.name, shifts: await watchShifts(s), rev, now: Date.now() });
});

/** An administrator, signed in on the entrance device, makes it an entrance screen. */
export const POST = handle(async (req) => {
  const u = await requireUser(req, { write: true, admin: true });
  const { name } = await readBody<{ name?: string }>(req);
  const label = (typeof name === "string" && name.trim().slice(0, 60)) || "Staff entrance";
  const s = sql();
  const [, added] = (await s.transaction([
    guard(s, u),
    s.query(`insert into duty_screens (name) values ($1) returning id`, [label]),
    auditLast(s, u.email, "duty.screen.add", "dutyScreens", "duty_screens"),
  ])) as any[];
  const res = ok({ ok: true });
  res.headers.append("set-cookie", setCookie(SCREEN_COOKIE, await seal("screen", { id: added[0].id }), SCREEN_MAX_AGE));
  // The entrance device must not stay signed in as the administrator.
  res.headers.append("set-cookie", clearCookie());
  return res;
});
