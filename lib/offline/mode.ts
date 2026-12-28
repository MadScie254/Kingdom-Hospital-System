import type { Status } from "./types";

/** True only in the build made for the hospital PC (`NEXT_PUBLIC_KH_OFFLINE_PC=1` when it was built). */
export const offlinePc = () => process.env.NEXT_PUBLIC_KH_OFFLINE_PC === "1";

export const SHA_NOTE = "SHA will soon be available on the offline hospital system. For SHA, use the online hospital system (the web app).";
export const FOLLOW_NOTE = "The internet is working. Use the online hospital system (the web app).";
/** Offline, the PC refuses what cannot be sent back to the web app safely: staff accounts, passwords, e-mail and the check-in administration. */
export const ONLINE_ONLY_NOTE = "This needs the internet. Use the online hospital system (the web app).";
/** While the PC sends its offline work, it takes no new work. */
export const RETURNING_NOTE = "The internet is back. The hospital PC is sending the offline work to the web app. Try again in a minute.";

/** Where the web app (the online hospital system) lives; the PC links to it. */
export const ONLINE_URL = process.env.NEXT_PUBLIC_KH_ONLINE_URL || "https://kingdom-hospital.dmwanjala254.workers.dev";

/**
 * Cookie attributes. The web app is https and marks its cookies Secure. The PC serves plain http on the hospital's own
 * network, where a browser would never send a Secure cookie back.
 */
export const cookieFlags = () => (offlinePc() ? "HttpOnly; SameSite=Lax" : "HttpOnly; Secure; SameSite=Lax");

export const shaLabel = () => (offlinePc() ? "SHA (coming soon)" : "SHA claims");

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
/** "14:05, 28 Dec" in Nairobi time (three hours ahead of UTC, all year). A text that is not a time is given back as it is. */
export function nairobiTime(at: string): string {
  const ms = Date.parse(at);
  if (Number.isNaN(ms)) return at;
  const d = new Date(ms + 3 * 3_600_000);
  const two = (n: number) => String(n).padStart(2, "0");
  return `${two(d.getUTCHours())}:${two(d.getUTCMinutes())}, ${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]}`;
}

/** What the banner on every page of the PC says, by mode. After a return it also says what was sent, for a day. */
export function bannerText(s: Pick<Status, "mode" | "copiedAt" | "returned" | "toCheck">, now: Date = new Date()): string | null {
  if (s.mode === "offline") return `Offline hospital system: working on the hospital PC${s.copiedAt ? `, copy from ${nairobiTime(s.copiedAt)}` : ""}`;
  if (s.mode === "returning") return "The internet is back. Sending the offline work to the web app. Please wait.";
  if (s.mode !== "following") return null;
  const r = s.returned;
  if (!r || !(now.getTime() - Date.parse(r.at) < 24 * 3_600_000)) return FOLLOW_NOTE; // no return, one over a day ago, or a time that is not a time
  const changes = `${r.applied} change${r.applied === 1 ? "" : "s"}`;
  return `${FOLLOW_NOTE} Offline work was sent to the web app at ${nairobiTime(r.at)}: ${changes}${s.toCheck ? `, ${s.toCheck} to check` : ""}.`;
}

const EXHAUSTED: Record<string, string> = {
  patient_mrn_seq: "The patient numbers kept on this PC have run out, so no new patient can be registered until the internet is back. Other work can go on.",
  invoice_no_seq: "The invoice numbers kept on this PC have run out, so no new invoice can be made until the internet is back. Other work can go on.",
  cashup_no_seq: "The cash-up numbers kept on this PC have run out, so no cash-up can be closed until the internet is back. Other work can go on.",
};

/**
 * The plain-words note for a database error that says one of the PC's reserved blocks of numbers is used up (SQLSTATE 2200H, "reached maximum
 * value of sequence ..."), or null for any other error. The cloud driver wraps the database's error in its own, so both are looked at.
 */
export function exhaustedNote(e: unknown): string | null {
  const x = e as { code?: unknown; message?: unknown; sourceError?: { code?: unknown; message?: unknown } } | null;
  for (const err of [x, x?.sourceError]) {
    if (!err || err.code !== "2200H" || typeof err.message !== "string") continue;
    const name = /sequence "([a-z_]+)"/.exec(err.message)?.[1];
    if (name && Object.hasOwn(EXHAUSTED, name)) return EXHAUSTED[name];
  }
  return null;
}
