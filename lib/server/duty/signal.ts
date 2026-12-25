/**
 * A number that moves forward whenever someone checks in or out. The entrance screen watches it through
 * Vercel's Runtime Cache, so it can react within seconds without asking the database, which is left to
 * sleep between check ins. Elsewhere the cache is only in memory and the screen falls back to its own timer.
 */
import { getCache } from "@vercel/functions";

const KEY = "duty:rev";

export async function bumpRev(): Promise<void> {
  try { await getCache().set(KEY, Date.now(), { ttl: 86400 }); } catch { /* the screen catches up on its timer */ }
}
export async function readRev(): Promise<number> {
  try { return Number(await getCache().get(KEY)) || 0; } catch { return 0; }
}
