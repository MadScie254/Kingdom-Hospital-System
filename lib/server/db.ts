import { neon } from "@neondatabase/serverless";
import { ownRowField, type Role } from "../access";
import { TABLE, type CollectionName, type Row } from "../collections";

const neonOf = (url: string) => neon(url);
type NeonSql = ReturnType<typeof neonOf>;

export const sql = (): NeonSql => {
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error("DATABASE_URL is not set");
  // The PC build talks to its own PostgreSQL. The test is written out here, not through offlinePc(), so the bundler sees
  // a constant and drops this branch, and the pg driver with it, from the web build.
  if (process.env.NEXT_PUBLIC_KH_OFFLINE_PC === "1") return (require("./db-pg") as typeof import("./db-pg")).pgConnect(url) as unknown as NeonSql;
  return neonOf(url);
};
export type Sql = ReturnType<typeof sql>;

/** Quoted table name for a whitelisted collection. */
export const tbl = (c: CollectionName) => `"${TABLE[c]}"`;
/** The query that reads one whole collection for a signed-in user. Where a role may see only the rows it made, the query carries that limit. */
export const readCollection = (s: Sql, role: Role, uid: number, c: CollectionName) => {
  const own = ownRowField(role, c);
  return own
    ? s.query(`select id, data from ${tbl(c)} where data->>$1::text = $2::text order by created_at desc, id desc`, [own, String(uid)])
    : s.query(`select id, data from ${tbl(c)} order by created_at desc, id desc`);
};
export const rowOf = (r: { id: number; data: Record<string, any> }): Row => ({ ...r.data, id: r.id });
export const rowsOf = (list: any): Row[] => (Array.isArray(list) ? list.map(rowOf) : []);

/** Nairobi clock helpers, evaluated by Postgres so every device agrees on today. */
export const NOW_EAT = `to_char(now() at time zone 'Africa/Nairobi', 'YYYY-MM-DD"T"HH24:MI')`;
export const TODAY_EAT = `to_char(now() at time zone 'Africa/Nairobi', 'YYYY-MM-DD')`;

export const audit = (s: Sql, actor: string, action: string, collection: string, recordId: string | number) =>
  s.query(`insert into audit_log (actor, action, collection, record_id) values ($1, $2, $3, $4)`, [actor, action, collection, String(recordId)]);

/** Audit the row that was just inserted into `table` in this same transaction. */
export const auditLast = (s: Sql, actor: string, action: string, collection: string, table: string) =>
  s.query(`insert into audit_log (actor, action, collection, record_id) values ($1, $2, $3, currval(pg_get_serial_sequence($4, 'id'))::text)`, [actor, action, collection, table]);

/** Changes a record and writes its line in one statement, so a record that has gone leaves no line. */
export const updateRecord = (s: Sql, c: CollectionName, id: number, data: Record<string, unknown>, actor: string) =>
  s.query(
    `with done as (update ${tbl(c)} set data = data || $1::jsonb, updated_at = now() where id = $2 returning id, data), line as (insert into audit_log (actor, action, collection, record_id) select $3::text, 'update', $4::text, id::text from done) select id, data from done`,
    [JSON.stringify(data), id, actor, c],
  );
export const deleteRecord = (s: Sql, c: CollectionName, id: number, actor: string) =>
  s.query(
    `with done as (delete from ${tbl(c)} where id = $1 returning id), line as (insert into audit_log (actor, action, collection, record_id) select $2::text, 'delete', $3::text, id::text from done) select id from done`,
    [id, actor, c],
  );

/** One lock for the whole audit trail: writes take turns, so each line follows the one before and none deadlocks. */
const TRAIL_LOCK = `pg_advisory_xact_lock(hashtext('kh_audit'))`;
const STILL_SIGNED_IN = `select 1 / case when count(*) > 0 then 1 else 0 end as ok`;
const PERSON = `from app_users where id = $1 and active and status = 'active' and role = $2 and not must_change and coalesce(session_version, 0) = $3`;
type Who = { uid: number; role: string; sv?: number };

/**
 * First statement of every write. Fails the whole transaction if the user was switched off, changed role, must reset a
 * password or signed in before the last password change. It also says who the changes that follow are made by, and
 * takes the trail's lock before any row is locked.
 */
export const guard = (s: Sql, u: Who) =>
  s.query(`${STILL_SIGNED_IN}, set_config('app.actor', coalesce(max(email), ''), true), ${TRAIL_LOCK} ${PERSON}`, [u.uid, u.role, u.sv ?? 0]);
/** The same check for a request that only reads. */
export const guardRead = (s: Sql, u: Who) => s.query(`${STILL_SIGNED_IN} ${PERSON}`, [u.uid, u.role, u.sv ?? 0]);

/** For a write with no signed-in check: says who the statements after this one, in the same transaction, are made by. */
export const actAs = (s: Sql, actor: string) => s.query(`select set_config('app.actor', $1, true), ${TRAIL_LOCK}`, [actor]);

/** The same database, with every write made through `query` recorded against `actor`. */
export function stamped(s: Sql, actor: string): Sql {
  const query = (text: string, params?: unknown[]) =>
    /^\s*(insert|update|delete|with)\b/i.test(text) ? s.transaction([actAs(s, actor), s.query(text, params)]).then((r) => r[1]) : s.query(text, params);
  return { query, transaction: s.transaction.bind(s) } as unknown as Sql;
}
