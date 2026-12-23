import { AREAS, AREA_KEYS, auditScope, type AreaKey, type AuditEntry } from "../audit-trail";
import { verifySql } from "./audit-verify";
import type { Session } from "./auth";
import { guardRead, type Sql } from "./db";
import { HttpError } from "./http";

/**
 * Reading the audit trail. It is not sent with the rest of the data: it only grows, so a page of it is asked for with the
 * filters the person chose, newest first, and the next page is asked for from the last entry seen.
 * Accounts are held to the entries about money here, on the server, whatever the browser asks for.
 */
export const DEFAULT_LIMIT = 100;
export const MAX_LIMIT = 500;
const MAX_TEXT = 80, MAX_WHO = 120;

export type AuditQuery = {
  scope: "all" | "money";
  /** Nairobi days, YYYY-MM-DD. */
  from: string | null; to: string | null;
  area: AreaKey | null;
  q: string; who: string;
  /** Only entries older than this one. */
  before: number | null;
  limit: number;
};

const isDay = (v: string) => {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(v)) return false;
  const [y, m, d] = v.split("-").map(Number);
  const t = new Date(Date.UTC(y, m - 1, d));
  // a day that does not exist (30 February, 31 April, day 0) rolls over into another month
  return y >= 1000 && t.getUTCMonth() === m - 1;
};
const clean = (v: string | null, max: number) => (v ?? "").replace(/[\u0000-\u001f\u007f]/g, "").trim().slice(0, max).trim();

/** What was asked, checked. Anything that is not what the screen sends is refused rather than guessed at. */
export function parseAuditQuery(params: URLSearchParams, role: string): AuditQuery {
  const scope = auditScope(role);
  if (!scope) throw new HttpError(403, "Only an administrator or accounts can read the audit trail.");
  const raw = (name: string) => { const v = params.get(name); return v === null || v === "" ? null : v; };
  const day = (name: string) => {
    const v = raw(name);
    if (v !== null && !isDay(v)) throw new HttpError(400, "Dates must look like 2026-12-06.");
    return v;
  };
  const from = day("from"), to = day("to");
  if (from && to && from > to) throw new HttpError(400, "The start date is after the end date.");
  const area = raw("area");
  if (area !== null && !(AREA_KEYS as string[]).includes(area)) throw new HttpError(400, "That area does not exist.");
  const beforeText = raw("before");
  const before = beforeText === null ? null : /^\d+$/.test(beforeText) ? Number(beforeText) : NaN;
  if (before !== null && (!Number.isSafeInteger(before) || before < 1)) throw new HttpError(400, "That place to continue from is not valid.");
  const limitText = raw("limit");
  if (limitText !== null && !/^\d+$/.test(limitText)) throw new HttpError(400, "That page size is not valid.");
  const limit = limitText === null ? DEFAULT_LIMIT : Math.min(MAX_LIMIT, Math.max(1, Number(limitText)));
  return { scope, from, to, area: scope === "money" ? "money" : (area as AreaKey | null), q: clean(params.get("q"), MAX_TEXT), who: clean(params.get("who"), MAX_WHO), before, limit };
}

const escapeLike = (s: string) => s.replace(/[\\%_]/g, "\\$&");
const LISTED = Object.values(AREAS).flatMap((a) => [...a.collections]);
const FROM = `from audit_log a left join app_users u on lower(u.email) = lower(a.actor)`;

/** The page and the count behind it. What a person typed only ever travels as a value, never as part of the SQL. */
export function auditSql(q: AuditQuery): { rows: { text: string; params: unknown[] }; count: { text: string; params: unknown[] } } {
  const where = (paging: boolean) => {
    const params: unknown[] = [];
    const p = (v: unknown) => `$${params.push(v)}`;
    const w: string[] = [];
    if (q.area === "other") w.push(`(a.collection is null or a.collection <> all(${p(LISTED)}::text[]))`);
    else if (q.area) w.push(`a.collection = any(${p([...AREAS[q.area].collections])}::text[])`);
    if (q.from) w.push(`a.at >= (${p(q.from)}::date)::timestamp at time zone 'Africa/Nairobi'`);
    if (q.to) w.push(`a.at < ((${p(q.to)}::date + 1)::timestamp at time zone 'Africa/Nairobi')`);
    if (q.who) w.push(`lower(a.actor) = lower(${p(q.who)}::text)`);
    if (q.q) {
      const like = p(`%${escapeLike(q.q)}%`);
      w.push(`(a.actor ilike ${like} or a.action ilike ${like} or a.collection ilike ${like} or a.record_id ilike ${like} or a.detail ilike ${like} or u.name ilike ${like})`);
    }
    if (paging && q.before) w.push(`a.id < ${p(q.before)}`);
    return { params, clause: w.length ? ` where ${w.join(" and ")}` : "" };
  };
  const r = where(true), c = where(false);
  // accounts are shown only the changes to records about money, even where one step changed others too
  const money = q.scope === "money" ? ` and c.collection = any($${r.params.push([...AREAS.money.collections])}::text[])` : "";
  const changes = `coalesce((select json_agg(json_build_object('collection', c.collection, 'recordId', c.record_id, 'op', c.op, 'before', c.before::json, 'after', c.after::json) order by c.chain_pos) from audit_changes c where c.tx = a.tx and c.at = a.at${money}), '[]'::json) as changes`;
  const limit = `$${r.params.push(q.limit + 1)}`;
  return {
    rows: {
      text: `select a.id, to_char(a.at at time zone 'Africa/Nairobi', 'YYYY-MM-DD"T"HH24:MI:SS') as at, a.actor, u.name as "actorName", u.role as "actorRole", a.action, a.collection, a.record_id as "recordId", a.detail, ${changes} ${FROM}${r.clause} order by a.id desc limit ${limit}`,
      params: r.params,
    },
    count: { text: `select count(*)::int as n ${FROM}${c.clause}`, params: c.params },
  };
}

const text = (v: unknown) => (v === null || v === undefined ? null : String(v));
const toEntry = (r: any): AuditEntry => ({
  id: Number(r.id), at: String(r.at), actor: String(r.actor), actorName: text(r.actorName), actorRole: text(r.actorRole),
  action: String(r.action), collection: text(r.collection), recordId: text(r.recordId),
  detail: text(r.detail), changes: Array.isArray(r.changes) ? r.changes : [],
});

const integrityOf = (r: any) => ({ checked: Number(r?.checked) || 0, bad: r?.bad === null || r?.bad === undefined ? null : Number(r.bad) });

/** Re-reads every line and its seal. It only reads, so it holds nobody up. */
export async function readIntegrity(s: Sql, u: Pick<Session, "uid" | "role" | "sv">) {
  if (u.role !== "admin") throw new HttpError(403, "Only an administrator can check the audit trail.");
  const [, entries, changes] = await s.transaction([guardRead(s, u), s.query(verifySql("audit_log")), s.query(verifySql("audit_changes"))]);
  return { entries: integrityOf(entries[0]), changes: integrityOf(changes[0]) };
}

/** One page of the trail, how many entries match in all, and where the next page starts (null when this is the last). */
export async function readAudit(s: Sql, u: Pick<Session, "uid" | "role" | "sv">, params: URLSearchParams): Promise<{ entries: AuditEntry[]; total: number; nextBefore: number | null }> {
  const q = parseAuditQuery(params, u.role);
  const { rows, count } = auditSql(q);
  const [, list, total] = await s.transaction([guardRead(s, u), s.query(rows.text, rows.params), s.query(count.text, count.params)]);
  const more = list.length > q.limit;
  const entries = (more ? list.slice(0, q.limit) : list).map(toEntry);
  return { entries, total: Number(total[0]?.n) || 0, nextBefore: more ? entries[entries.length - 1].id : null };
}
