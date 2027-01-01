import { FOLLOW_NOTE, offlinePc, ONLINE_ONLY_NOTE, RETURNING_NOTE } from "./mode";

/**
 * "following": the cloud is reachable and the PC only shows what it has copied. "offline": the PC has taken over and takes writes.
 * "returning": the PC is sending its offline work to the web app and takes no new work until it is done.
 */
export type PcMode = "following" | "offline" | "returning";

/**
 * Paths that still work while the PC follows: signing in and out; the log of who opened a record or file, which writes only this PC's own
 * audit log, so a record opened on the PC is never left unlogged; SHA, which answers with its own note on the PC in every mode, so the
 * guard leaves it alone; the administrator's setting-up of the PC's own entrance screen; and the PC's own switch, whose routes check the
 * user themselves. A path ending in "/" allows everything under it; the others are exact.
 */
export const ALLOWED_WHILE_FOLLOWING: readonly string[] = ["/api/login", "/api/logout", "/api/audit/access", "/api/hie/", "/api/duty/screen", "/api/offline/"];

/**
 * Paths an offline PC refuses, because what they change cannot be sent back to the web app safely: staff accounts and passwords (the audit
 * trail never holds a password hash), e-mail, and the check-in administration of HR. A path matches when it is one of these or lies under one.
 */
export const ONLINE_ONLY: readonly string[] = ["/api/forgot", "/api/reset", "/api/mail", "/api/signup", "/api/me/password", "/api/users", "/api/duty/admin", "/api/duty/phone"];

const WRITES = new Set(["POST", "PATCH", "PUT", "DELETE"]);

/** The note to answer a write with, or null when it may go ahead. `pc` is true only in the build made for the hospital PC. */
export function refusal(method: string, pathname: string, mode: PcMode, pc: boolean = offlinePc()): string | null {
  if (!pc || !WRITES.has(method.toUpperCase())) return null;
  if (pathname.startsWith("/api/hie/")) return null; // SHA answers with its own note
  if (mode === "returning") return RETURNING_NOTE;
  if (mode === "offline") return ONLINE_ONLY.some((p) => pathname === p || pathname.startsWith(`${p}/`)) ? ONLINE_ONLY_NOTE : null;
  return ALLOWED_WHILE_FOLLOWING.some((a) => (a.endsWith("/") ? pathname.startsWith(a) : pathname === a)) ? null : FOLLOW_NOTE;
}

/** True when this request must be refused. */
export const writeBlocked = (method: string, pathname: string, mode: PcMode, pc: boolean = offlinePc()): boolean => refusal(method, pathname, mode, pc) !== null;

let seen: { at: number; mode: PcMode } | null = null;

/**
 * The PC's mode, from the "mode" row of offline_state. A row that is missing, says anything else, or cannot be read means "following":
 * when in doubt the PC stays read-only. The answer is kept for `maxAgeMs` (five seconds) so a busy screen does not read it for every request.
 */
export async function currentMode(maxAgeMs = 5000): Promise<PcMode> {
  const now = Date.now();
  if (seen && now - seen.at < maxAgeMs) return seen.mode;
  let mode: PcMode = "following";
  try {
    // loaded here, not at the top, so this file and the database module never import each other
    const { sql } = await import("../server/db");
    const rows = await sql().query(`select value from offline_state where key = 'mode'`);
    const value = rows[0]?.value;
    if (value === "offline" || value === "returning") mode = value;
  } catch {
    // unreadable: stay read-only
  }
  seen = { at: now, mode };
  return mode;
}

/** A 409 with the note when the PC must refuse this request, otherwise null. In the web app it returns null at once and asks nothing. */
export async function guardWrite(req: Request, mode: () => Promise<PcMode> = currentMode): Promise<Response | null> {
  if (!offlinePc()) return null;
  const { pathname } = new URL(req.url);
  if (!WRITES.has(req.method.toUpperCase()) || pathname.startsWith("/api/hie/")) return null; // reads and SHA never ask the mode
  const note = refusal(req.method, pathname, await mode(), true);
  return note ? Response.json({ error: note }, { status: 409, headers: { "cache-control": "no-store" } }) : null;
}
