/** What a restore runs. It is apart from scripts/restore.ts so that it can be tested against a real database. */
import { TRAIL_TABLES, trailPage, type TrailTable } from "./trail-archive";

export type Statement = { text: string; params: unknown[] };
const q = (text: string, params: unknown[] = []): Statement => ({ text, params });
/** Says "these rows are being put back", so nothing is recorded as a new change. It lasts for one transaction. */
const bulkLoad = () => q(`select set_config('app.bulk_load', 'on', true)`);
const insert = (table: string, rows: unknown[], order = "") =>
  q(`insert into "${table}" select * from jsonb_populate_recordset(null::"${table}", $1::jsonb)${order}`, [JSON.stringify(rows)]);
const resetSequence = (table: string) => q(`select setval(pg_get_serial_sequence('"${table}"', 'id'), greatest((select coalesce(max(id), 0) from "${table}"), 1))`);

/** The missing audit lines, in pieces small enough to send. Each piece is one transaction. They go in before the records. */
export function trailPlan(table: TrailTable, lines: unknown[], page = trailPage(table)): Statement[][] {
  const pieces: Statement[][] = [];
  for (let i = 0; i < lines.length; i += page) pieces.push([bulkLoad(), insert(table, lines.slice(i, i + page), " order by chain_pos, id"), resetSequence(table)]);
  return pieces;
}

/** Tables whose rows point at another table, so they go in after it. */
const CHILDREN = ["hie_consents", "duty_devices", "duty_codes"];

/** Replaces the records with the backup's, in one transaction, and writes the restore into the trail. The trail is never emptied. */
export function restorePlan(tables: Map<string, unknown[]>, detail: string): Statement[] {
  // Older backups have no hie_consents, so cascade clears it with sha_claims.
  const names = [...tables.keys()]
    .filter((n) => !(TRAIL_TABLES as readonly string[]).includes(n))
    .sort((a, b) => Number(CHILDREN.includes(a)) - Number(CHILDREN.includes(b)));
  return [
    bulkLoad(),
    q(`select pg_advisory_xact_lock(hashtext('kh_audit'))`),
    q(`truncate ${names.map((n) => `"${n}"`).join(", ")} restart identity cascade`),
    ...names.map((n) => insert(n, tables.get(n)!)),
    ...names.map((n) => resetSequence(n)),
    q(`insert into audit_log (actor, action, collection, detail) values ($1, 'data.restore', 'session', $2)`, ["restore script", detail]),
  ];
}
