import { AREA_LABEL, type AreaKey, type AuditEntry } from "./audit-trail";
import { addDays, dayName, fmtDate, group } from "./format";

/** What the audit trail screen is narrowed to. An empty string means "not narrowed by this". */
export type AuditFilters = { from: string; to: string; area: AreaKey | ""; q: string; who: string };

export type RangeKey = "today" | "week" | "month" | "all" | "custom";
export const RANGES: { key: Exclude<RangeKey, "custom">; label: string }[] = [
  { key: "today", label: "Today" }, { key: "week", label: "Last 7 days" }, { key: "month", label: "Last 30 days" }, { key: "all", label: "All time" },
];

/** Days are Nairobi days, and a range always ends today: "last 7 days" is today and the six before it. */
export function rangeDates(key: Exclude<RangeKey, "custom">, today: string): { from: string; to: string } {
  if (key === "all") return { from: "", to: "" };
  return { from: addDays(today, key === "today" ? 0 : key === "week" ? -6 : -29), to: today };
}

/** Which quick range the dates on screen amount to, so its button can be lit. Any other pair of dates is custom. */
export function rangeOf(from: string, to: string, today: string): RangeKey {
  for (const r of RANGES) {
    const d = rangeDates(r.key, today);
    if (d.from === from && d.to === to) return r.key;
  }
  return "custom";
}

/** Where the screen starts: the last seven days, nothing else narrowed. */
export const defaultFilters = (today: string): AuditFilters => ({ ...rangeDates("week", today), area: "", q: "", who: "" });

/** The line above the list: how many entries there are, how many of them are on the screen, and which way they run. */
export function summaryLine(shown: number, total: number): string {
  const tail = "Times are Nairobi time.";
  if (total <= 0) return `No entries. ${tail}`;
  const count = shown < total ? `Showing ${group(shown, 0)} of ${group(total, 0)} entries` : `${group(total, 0)} ${total === 1 ? "entry" : "entries"}`;
  return `${count}, newest first. ${tail}`;
}

/** The part of the address after the question mark: only what was chosen, with typed text trimmed and safely encoded. */
export function auditQueryString(f: AuditFilters, o: { before?: number | null; limit?: number } = {}): string {
  const p = new URLSearchParams();
  const put = (name: string, value: string) => { if (value) p.set(name, value); };
  put("from", f.from); put("to", f.to); put("area", f.area); put("q", f.q.trim()); put("who", f.who.trim());
  const before = o.before ?? 0; // no place to continue from is the same as the start
  if (Number.isSafeInteger(before) && before >= 1) p.set("before", String(before));
  if (o.limit) p.set("limit", String(o.limit));
  return p.toString();
}

/** The sentence at the top of an export that says what it holds, so a printed copy is not mistaken for the whole trail. */
export function filtersNote(f: AuditFilters, scope: "all" | "money"): string {
  const parts: string[] = [];
  if (f.from && f.to) parts.push(f.from === f.to ? `Date: ${fmtDate(f.from)}.` : `Dates: ${fmtDate(f.from)} to ${fmtDate(f.to)}.`);
  else if (f.from) parts.push(`From ${fmtDate(f.from)}.`);
  else if (f.to) parts.push(`Up to ${fmtDate(f.to)}.`);
  else parts.push("All dates.");
  if (scope === "money") parts.push("Money entries only.");
  else if (f.area) parts.push(`Area: ${AREA_LABEL[f.area]}.`);
  if (f.q.trim()) parts.push(`Search: "${f.q.trim()}".`);
  if (f.who.trim()) parts.push(`Entries by ${f.who.trim()}.`);
  parts.push("Times are Nairobi time.");
  return parts.join(" ");
}

export function dayHeading(date: string, today: string): { text: string; tag: string } {
  return { text: `${dayName(date)} ${fmtDate(date)}`, tag: date === today ? "Today" : date === addDays(today, -1) ? "Yesterday" : "" };
}

/** An export holds the newest entries up to this many, fetched this many at a time. */
export const EXPORT_MAX = 5000;
export const EXPORT_PAGE = 500;

export type AuditPage = { entries: AuditEntry[]; total: number; nextBefore: number | null };

/**
 * Follows the pages of the trail from the newest, until it ends or `max` entries are held. A page that brings nothing new ends
 * it, and an entry is never listed twice, so a server that stops moving cannot make it loop. The total is the one the first
 * page gave, which is how many matched when the export began. If any request fails the whole thing fails: a file with a hole
 * in it would look complete.
 */
export async function collectAudit(fetchPage: (before: number | null) => Promise<AuditPage>, max: number, onProgress?: (held: number) => void): Promise<{ entries: AuditEntry[]; total: number; truncated: boolean }> {
  const entries: AuditEntry[] = [];
  const seen = new Set<number>();
  let before: number | null = null, total = 0, more = false;
  for (let first = true; ; first = false) {
    const page = await fetchPage(before);
    if (first) total = page.total;
    let added = 0;
    for (const e of page.entries) if (!seen.has(e.id)) { seen.add(e.id); entries.push(e); added++; }
    onProgress?.(Math.min(entries.length, max));
    const next = page.nextBefore;
    if (next === null) break;
    if (added === 0) { more = true; break; } // more is promised but nothing new came: stop rather than ask for the same page again
    if (entries.length >= max) { more = true; break; }
    before = next;
  }
  if (entries.length > max) { entries.length = max; more = true; }
  return { entries, total, truncated: more };
}
