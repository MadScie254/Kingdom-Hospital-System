import type { PcMode } from "./guard";
import type { Reason } from "./switch";
import type { Db } from "./types";

/** How often the engine looks, how long one look may take, how long the web app may be silent before the PC takes over. */
export const PROBE_EVERY_MS = 30_000;
export const PROBE_TIMEOUT_MS = 8_000;
export const OFFLINE_AFTER_MS = 120_000;
/** Answers in a row before an automatic outage ends: two looks 30 seconds apart. */
export const ONLINE_AFTER_OKS = 2;
/** After a return fails, the PC waits this long before it tries again. */
export const RETURN_RETRY_MS = 300_000;

/**
 * Asks the web app for its robots page, a static page that never touches the database, so asking every 30 seconds does not keep the cloud
 * database awake. True only for a 200 with robots text: an error page, a network's sign-in page and a redirect (never followed) all count as
 * "not there". A web app that does not answer within the timeout is down.
 */
export async function probeWeb(baseUrl: string, opts: { fetch?: typeof fetch; timeoutMs?: number } = {}): Promise<boolean> {
  const get = opts.fetch ?? fetch;
  try {
    const res = await get(`${baseUrl.replace(/\/+$/, "")}/robots.txt`, {
      redirect: "manual",
      signal: AbortSignal.timeout(opts.timeoutMs ?? PROBE_TIMEOUT_MS),
      headers: { "user-agent": "kingdom-hospital-pc" },
    });
    if (res.status !== 200) return false;
    return /user-agent/i.test(await res.text());
  } catch {
    return false;
  }
}

const LOST_CODES = new Set(["ECONNREFUSED", "ENOTFOUND", "ETIMEDOUT", "ECONNRESET", "EAI_AGAIN", "EPIPE", "57P01", "57P03"]);
const LOST_WORDS = /fetch failed|Error connecting to database|Connection terminated|socket hang up/i;

/**
 * True when an error means the connection to the cloud is lost: a network code or a database shutdown code, on the error itself or on the error
 * inside it (the cloud driver wraps the network's error in its own). A refused statement, a missing right or a slow statement is not.
 */
export function unreachable(e: unknown, depth = 0): boolean {
  if (!e || typeof e !== "object" || depth > 3) return false;
  const x = e as { code?: unknown; message?: unknown; cause?: unknown; sourceError?: unknown };
  if (typeof x.code === "string" && LOST_CODES.has(x.code)) return true;
  if (typeof x.message === "string" && LOST_WORDS.test(x.message)) return true;
  return unreachable(x.cause, depth + 1) || unreachable(x.sourceError, depth + 1);
}

/**
 * Asks the cloud database for the number 1. True when it answers, false when the connection is lost or nothing comes back within `timeoutMs`
 * (a cut connection can stay silent for minutes, and the engine must not wait behind it), null for any other error (not an outage).
 */
export async function probeDb(cloud: Db, timeoutMs: number = PROBE_TIMEOUT_MS): Promise<boolean | null> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const silence = new Promise<"silent">((resolve) => { timer = setTimeout(() => resolve("silent"), timeoutMs); });
    const answer = Promise.resolve(cloud.query("select 1", [])).then(() => "answered" as const);
    answer.catch(() => {}); // a late failure after the timeout is not news
    return (await Promise.race([answer, silence])) === "answered";
  } catch (e) {
    return unreachable(e) ? false : null;
  } finally {
    clearTimeout(timer);
  }
}

export type Decision = { action: "stay" | "takeover" | "return"; downSince: number | null; okRun: number };

/**
 * What the engine does after one look. While following, the cloud counts as down when the web app does not answer or the database is known to
 * be down (`db` is null when nobody asked it, which counts as nothing); the PC takes over when it has been down for `offlineAfterMs`, and any
 * answer in between starts that count again. While offline after an outage nobody pressed a button for ("auto"), the cloud counts as up only
 * when both answer; `ONLINE_AFTER_OKS` answers in a row send the PC back, and one miss starts that count again. A manual outage and a return
 * in progress never decide anything here.
 */
export function decide(i: {
  mode: PcMode;
  reason: Reason;
  now: number;
  downSince: number | null;
  okRun: number;
  web: boolean;
  db: boolean | null;
  offlineAfterMs?: number;
  okAfter?: number;
}): Decision {
  if (i.mode === "following") {
    if (i.web && i.db !== false) return { action: "stay", downSince: null, okRun: 0 };
    const since = i.downSince ?? i.now;
    return { action: i.now - since >= (i.offlineAfterMs ?? OFFLINE_AFTER_MS) ? "takeover" : "stay", downSince: since, okRun: 0 };
  }
  if (i.mode === "offline" && i.reason === "auto") {
    const okRun = i.web && i.db === true ? i.okRun + 1 : 0;
    return { action: okRun >= (i.okAfter ?? ONLINE_AFTER_OKS) ? "return" : "stay", downSince: null, okRun };
  }
  return { action: "stay", downSince: null, okRun: 0 };
}
