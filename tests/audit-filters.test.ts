import assert from "node:assert/strict";
import { test } from "node:test";
import type { AuditEntry } from "../lib/audit-trail";
import { EXPORT_MAX, EXPORT_PAGE, collectAudit, auditQueryString, dayHeading, defaultFilters, filtersNote, rangeDates, rangeOf, summaryLine, type AuditFilters } from "../lib/audit-filters";

const T = "2026-12-06"; // a Sunday
const none: AuditFilters = { from: "", to: "", area: "", q: "", who: "" };
const E = (id: number): AuditEntry => ({ id, at: "2026-12-06T09:15:00", actor: "jane@kingdom.test", actorName: "Jane Wanjiru", actorRole: "reception", action: "payment.record", collection: "invoices", recordId: "INV0001" });
const parsed = (qs: string) => Object.fromEntries(new URLSearchParams(qs));

// ---------- the quick date ranges ----------
test("each quick range is a run of Nairobi days ending today", () => {
  assert.deepEqual(rangeDates("today", T), { from: "2026-12-06", to: "2026-12-06" });
  assert.deepEqual(rangeDates("week", T), { from: "2026-11-30", to: "2026-12-06" });
  assert.deepEqual(rangeDates("month", T), { from: "2026-11-07", to: "2026-12-06" });
  assert.deepEqual(rangeDates("all", T), { from: "", to: "" });
});

test("a range that crosses into the old year still counts days correctly", () => {
  assert.deepEqual(rangeDates("week", "2027-01-03"), { from: "2026-12-28", to: "2027-01-03" });
  assert.deepEqual(rangeDates("month", "2028-03-01"), { from: "2028-02-01", to: "2028-03-01" }); // 2028 has a 29 February
});

test("the dates on the screen say which quick range is lit, and anything else is custom", () => {
  for (const key of ["today", "week", "month", "all"] as const) assert.equal(rangeOf(rangeDates(key, T).from, rangeDates(key, T).to, T), key);
  assert.equal(rangeOf("2026-12-01", "2026-12-06", T), "custom");
  assert.equal(rangeOf("", T, T), "custom");
  assert.equal(rangeOf(T, "", T), "custom");
  assert.equal(rangeOf("2026-11-30", "2026-12-05", T), "custom", "seven days, but not ending today");
});

// ---------- what is sent to the server ----------
test("nothing chosen means nothing is sent", () => {
  assert.equal(auditQueryString(none), "");
  assert.equal(auditQueryString(none, { before: null }), "");
});

test("only what was chosen is sent, with the page size and the place to continue from", () => {
  const f: AuditFilters = { from: "2026-12-01", to: "2026-12-06", area: "money", q: "jane", who: "peter@kingdom.test" };
  assert.deepEqual(parsed(auditQueryString(f, { before: 480, limit: 100 })), { from: "2026-12-01", to: "2026-12-06", area: "money", q: "jane", who: "peter@kingdom.test", before: "480", limit: "100" });
  assert.deepEqual(parsed(auditQueryString({ ...none, area: "care" })), { area: "care" });
  assert.deepEqual(parsed(auditQueryString(none, { limit: 500 })), { limit: "500" });
});

test("typed text is trimmed, an empty one is left out, and characters that mean something in an address are sent safely", () => {
  assert.deepEqual(parsed(auditQueryString({ ...none, q: "  jane  ", who: "   " })), { q: "jane" });
  const tricky = "a&b=c#d%20e+f/g?h";
  const qs = auditQueryString({ ...none, q: tricky });
  assert.equal(new URLSearchParams(qs).get("q"), tricky);
  assert.equal(qs.includes("&b=c"), false, "the & did not start a new value");
});

test("a place to continue from that is not a real entry number is left out", () => {
  for (const before of [0, -3, NaN, 1.5, undefined]) assert.equal(auditQueryString(none, { before: before as any }), "", String(before));
});

// ---------- the line that says what an export holds ----------
test("an export says what dates it holds, and that the times are Nairobi time", () => {
  assert.equal(filtersNote(none, "all"), "All dates. Times are Nairobi time.");
  assert.equal(filtersNote({ ...none, from: "2026-11-30", to: "2026-12-06" }, "all"), "Dates: 30 Nov 2026 to 6 Dec 2026. Times are Nairobi time.");
  assert.equal(filtersNote({ ...none, from: "2026-12-06", to: "2026-12-06" }, "all"), "Date: 6 Dec 2026. Times are Nairobi time.");
  assert.equal(filtersNote({ ...none, from: "2026-11-30" }, "all"), "From 30 Nov 2026. Times are Nairobi time.");
  assert.equal(filtersNote({ ...none, to: "2026-12-06" }, "all"), "Up to 6 Dec 2026. Times are Nairobi time.");
});

test("an export says which area, which search and which person it was narrowed to", () => {
  assert.equal(filtersNote({ ...none, area: "access", q: "approve", who: "ada@kingdom.test" }, "all"), 'All dates. Area: Staff and access. Search: "approve". Entries by ada@kingdom.test. Times are Nairobi time.');
  assert.equal(filtersNote({ ...none, q: "   ", who: "  " }, "all"), "All dates. Times are Nairobi time.");
});

test("an accounts export says it holds only the money entries, whatever area the screen last held", () => {
  assert.equal(filtersNote({ ...none, area: "care" }, "money"), "All dates. Money entries only. Times are Nairobi time.");
  assert.equal(filtersNote(none, "money"), "All dates. Money entries only. Times are Nairobi time.");
});

// ---------- day headings ----------
test("a day heading gives the weekday and the date, and says when it is today or yesterday", () => {
  assert.deepEqual(dayHeading("2026-12-06", T), { text: "Sun 6 Dec 2026", tag: "Today" });
  assert.deepEqual(dayHeading("2026-12-05", T), { text: "Sat 5 Dec 2026", tag: "Yesterday" });
  assert.deepEqual(dayHeading("2026-12-04", T), { text: "Fri 4 Dec 2026", tag: "" });
  assert.deepEqual(dayHeading("2026-12-07", T), { text: "Mon 7 Dec 2026", tag: "" }, "a day after today is not yesterday");
  assert.deepEqual(dayHeading("2027-01-01", "2027-01-02"), { text: "Fri 1 Jan 2027", tag: "Yesterday" }, "yesterday across the new year");
});

// ---------- where the screen starts, and what it says about the list ----------
test("the screen opens on the last seven days, with nothing else narrowed", () => {
  assert.deepEqual(defaultFilters(T), { from: "2026-11-30", to: "2026-12-06", area: "", q: "", who: "" });
  assert.equal(rangeOf(defaultFilters(T).from, defaultFilters(T).to, T), "week");
});

test("the line above the list says how many entries there are, and how many of them are shown", () => {
  assert.equal(summaryLine(0, 0), "No entries. Times are Nairobi time.");
  assert.equal(summaryLine(1, 1), "1 entry, newest first. Times are Nairobi time.");
  assert.equal(summaryLine(40, 40), "40 entries, newest first. Times are Nairobi time.");
  assert.equal(summaryLine(100, 1204), "Showing 100 of 1,204 entries, newest first. Times are Nairobi time.");
  assert.equal(summaryLine(1204, 1204), "1,204 entries, newest first. Times are Nairobi time.");
  assert.equal(summaryLine(2, 1), "1 entry, newest first. Times are Nairobi time.", "never more shown than there are");
});

// ---------- collecting the pages for an export ----------
type Page = { entries: AuditEntry[]; total: number; nextBefore: number | null };
/** A trail of `n` entries, ids n down to 1, served `page` at a time, the way the server does. */
function trail(n: number, page: number) {
  const calls: (number | null)[] = [];
  const fetchPage = async (before: number | null): Promise<Page> => {
    calls.push(before);
    const top = before === null ? n : before - 1;
    const ids: number[] = [];
    for (let id = top; id >= 1 && ids.length < page; id--) ids.push(id);
    const last = ids[ids.length - 1];
    return { entries: ids.map(E), total: n, nextBefore: last !== undefined && last > 1 ? last : null };
  };
  return { fetchPage, calls };
}

test("the export limits are what the screen promises", () => {
  assert.equal(EXPORT_MAX, 5000);
  assert.equal(EXPORT_PAGE, 500);
});

test("a short trail comes in one request and is complete", async () => {
  const { fetchPage, calls } = trail(40, 500);
  const out = await collectAudit(fetchPage, 5000);
  assert.equal(out.entries.length, 40);
  assert.equal(out.total, 40);
  assert.equal(out.truncated, false);
  assert.deepEqual(calls, [null]);
});

test("a longer trail is followed page by page from where each page stopped, every entry once, newest first", async () => {
  const { fetchPage, calls } = trail(1200, 500);
  const out = await collectAudit(fetchPage, 5000);
  assert.deepEqual(calls, [null, 701, 201]);
  assert.equal(out.entries.length, 1200);
  assert.equal(out.entries[0].id, 1200);
  assert.equal(out.entries[1199].id, 1);
  assert.equal(new Set(out.entries.map((e) => e.id)).size, 1200);
  assert.equal(out.truncated, false);
});

test("it stops at the limit and says the rest was left out", async () => {
  const { fetchPage, calls } = trail(3000, 500);
  const out = await collectAudit(fetchPage, 1000);
  assert.equal(out.entries.length, 1000);
  assert.equal(out.entries[999].id, 2001);
  assert.equal(out.total, 3000);
  assert.equal(out.truncated, true);
  assert.equal(calls.length, 2, "it does not ask for pages it will not use");
});

test("a limit that is not a whole number of pages is still kept to exactly", async () => {
  const { fetchPage } = trail(3000, 500);
  const out = await collectAudit(fetchPage, 700);
  assert.equal(out.entries.length, 700);
  assert.equal(out.truncated, true);
});

test("a trail that ends exactly at the limit is complete, not cut short", async () => {
  const { fetchPage } = trail(1000, 500);
  const out = await collectAudit(fetchPage, 1000);
  assert.equal(out.entries.length, 1000);
  assert.equal(out.truncated, false);
});

test("a server that keeps giving the same place to continue from cannot make it ask forever", async () => {
  let calls = 0;
  const stuck = async (): Promise<Page> => { calls++; return { entries: [E(50), E(49)], total: 500, nextBefore: 49 }; };
  const out = await collectAudit(stuck, 5000);
  assert.ok(calls <= 3, `asked ${calls} times`);
  assert.equal(out.truncated, true);
  assert.equal(new Set(out.entries.map((e) => e.id)).size, out.entries.length, "no entry is listed twice");
});

test("an empty page that still points onward ends the collection instead of looping", async () => {
  let calls = 0;
  const empty = async (): Promise<Page> => { calls++; return calls === 1 ? { entries: [E(9)], total: 9, nextBefore: 9 } : { entries: [], total: 9, nextBefore: 5 }; };
  const out = await collectAudit(empty, 5000);
  assert.equal(calls, 2);
  assert.equal(out.entries.length, 1);
  assert.equal(out.truncated, true);
});

test("a request that fails fails the whole collection, so nobody downloads a file with a hole in it", async () => {
  let n = 0;
  const flaky = async (before: number | null): Promise<Page> => { if (++n === 2) throw new Error("offline"); return { entries: [E(before === null ? 900 : 400)], total: 900, nextBefore: 400 }; };
  await assert.rejects(collectAudit(flaky, 5000), /offline/);
});

test("progress is reported as the entries come in", async () => {
  const { fetchPage } = trail(1200, 500);
  const seen: number[] = [];
  await collectAudit(fetchPage, 5000, (n) => seen.push(n));
  assert.deepEqual(seen, [500, 1000, 1200]);
});

test("progress never reports more than the export will hold", async () => {
  const { fetchPage } = trail(3000, 500);
  const seen: number[] = [];
  await collectAudit(fetchPage, 700, (n) => seen.push(n));
  assert.deepEqual(seen, [500, 700]);
});

test("the total is the one the first page gave, which is how many matched when the export began", async () => {
  let n = 0;
  const growing = async (before: number | null): Promise<Page> => (++n === 1 ? { entries: [E(30), E(29)], total: 30, nextBefore: 29 } : { entries: [E(28)], total: 33, nextBefore: null });
  const out = await collectAudit(growing, 5000);
  assert.equal(out.total, 30);
  assert.equal(out.entries.length, 3);
});
