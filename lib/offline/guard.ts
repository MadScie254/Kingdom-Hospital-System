import { FOLLOW_NOTE, offlinePc } from "./mode";

/** "following": the cloud is reachable and the PC only shows what it has copied. "offline": the PC has taken over and takes writes. */
export type PcMode = "following" | "offline";

/**
 * Paths that still work while the PC follows: signing in and out; the log of who opened a record or file, which writes only this PC's own
 * audit log, so a record opened on the PC is never left unlogged; and SHA, which answers with its own note on the PC in every mode, so the
 * guard leaves it alone. A path ending in "/" allows everything under it; the others are exact.
 */
export const ALLOWED_WHILE_FOLLOWING: readonly string[] = ["/api/login", "/api/logout", "/api/audit/access", "/api/hie/"];

const WRITES = new Set(["POST", "PATCH", "PUT", "DELETE"]);

/** True when this request must be refused. `pc` is true only in the build made for the hospital PC. */
export function writeBlocked(method: string, pathname: string, mode: PcMode, pc: boolean = offlinePc()): boolean {
  if (!pc || mode !== "following" || !WRITES.has(method.toUpperCase())) return false;
  return !ALLOWED_WHILE_FOLLOWING.some((a) => (a.endsWith("/") ? pathname.startsWith(a) : pathname === a));
}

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
    if (rows[0]?.value === "offline") mode = "offline";
  } catch {
    // unreadable: stay read-only
  }
  seen = { at: now, mode };
  return mode;
}

/** A 409 with the note when the PC must refuse this request, otherwise null. In the web app it returns null at once and asks nothing. */
export async function guardWrite(req: Request, mode: () => Promise<PcMode> = currentMode): Promise<Response | null> {
  if (!offlinePc()) return null;
  if (!writeBlocked(req.method, new URL(req.url).pathname, "following", true)) return null; // reads and the allowed paths never ask the mode
  if ((await mode()) !== "following") return null;
  return Response.json({ error: FOLLOW_NOTE }, { status: 409, headers: { "cache-control": "no-store" } });
}
