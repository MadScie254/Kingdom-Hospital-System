import { createHash } from "node:crypto";
import type { Clash, Sink } from "./push";
import type { Db } from "./types";

/** One change to check, as the administration page shows it. */
export type ReviewRow = {
  id: number;
  createdAt: string;
  kind: Clash["kind"];
  collection: string;
  recordId: string;
  field: string | null;
  base: unknown;
  pc: unknown;
  cloud: unknown;
  why: string;
  actor: string | null;
  offlineAt: string | null;
  checkedAt: string | null;
  checkedBy: string | null;
  note: string | null;
};

const json = (v: unknown) => JSON.stringify(v === undefined ? null : v);
/** The same clash sent twice (the return was cut off and ran again) is one row: its key is what it is about and the value the PC held. */
const dedupeKey = (c: Clash) => [c.collection, c.recordId, c.field ?? "", c.kind, createHash("sha256").update(json(c.pc)).digest("hex")].join("|");

/** Keeps the clashes in the PC's own list. Returns how many were new. */
export async function addReview(local: Db, items: Clash[]): Promise<number> {
  if (!items.length) return 0;
  const done = await local.transaction(
    items.map((c) =>
      local.query(
        `insert into offline_review (dedupe, kind, collection, record_id, field, base, pc, cloud, why, actor, offline_at)
         values ($1, $2, $3, $4, $5, $6::jsonb, $7::jsonb, $8::jsonb, $9, $10, $11::timestamptz)
         on conflict (dedupe) do nothing returning id`,
        [dedupeKey(c), c.kind, c.collection, c.recordId, c.field, json(c.base), json(c.pc), json(c.cloud), c.why, c.actor, c.at],
      ),
    ),
  );
  return done.reduce((n, rows) => n + rows.length, 0);
}

/** Where pushChanges puts what it could not apply. */
export const localSink = (local: Db): Sink => ({ review: async (items) => { await addReview(local, items); } });

/** The unchecked changes, or the checked ones, newest first. */
export async function listReview(local: Db, checked: boolean): Promise<ReviewRow[]> {
  const rows = await local.query(
    `select id::int as id, to_jsonb(created_at) #>> '{}' as created_at, kind, collection, record_id, field, base, pc, cloud, why, actor,
            to_jsonb(offline_at) #>> '{}' as offline_at, to_jsonb(checked_at) #>> '{}' as checked_at, checked_by, note
     from offline_review where (checked_at is not null) = $1 order by created_at desc, id desc limit 500`,
    [checked],
  );
  const iso = (t: string | null) => (t ? new Date(t).toISOString() : null);
  return rows.map((r) => ({
    id: r.id, createdAt: iso(r.created_at)!, kind: r.kind, collection: r.collection, recordId: r.record_id, field: r.field,
    base: r.base, pc: r.pc, cloud: r.cloud, why: r.why, actor: r.actor, offlineAt: iso(r.offline_at), checkedAt: iso(r.checked_at),
    checkedBy: r.checked_by, note: r.note,
  }));
}

/** Marks one change as looked at. False when there is no such change or it was already checked. */
export async function markChecked(local: Db, id: number, by: string, note: string): Promise<boolean> {
  const done = await local.query(
    `update offline_review set checked_at = now(), checked_by = $2, note = $3 where id = $1 and checked_at is null returning id`,
    [id, by, note.slice(0, 1000)],
  );
  return done.length > 0;
}
