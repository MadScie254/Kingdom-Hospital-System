import { TABLE } from "../collections";
import type { Change, ChangeSet } from "./changes";
import type { Db } from "./types";

/** Records per cloud transaction, and trail entries per audit line. */
export const BATCH = 100;
export const TRAIL_PIECE = 500;

const PC_ACTOR = "hospital PC (offline)";
const RECORD_TABLES = new Set<string>(Object.values(TABLE));
/** What `actAs` in lib/server/db.ts runs first in every web app write, written out again here: that file belongs to the web app and is not imported. */
const ACT = `select set_config('app.actor', $1, true), pg_advisory_xact_lock(hashtext('kh_audit'))`;

/** Something the PC could not put into the web app as it was: it goes to the PC's "Offline changes to check" list. */
export type Clash = {
  kind: "field" | "gone" | "kept" | "rejected";
  collection: string;
  recordId: string;
  field: string | null;
  /** What the record held when the outage began (the first thing the change list saw). */
  base: unknown;
  /** What the PC made of it. For "gone" the changed keys, for "kept" the record as it was, for "rejected" the whole record's data (or its changed keys, or what was deleted). */
  pc: unknown;
  /** What the web app holds now. */
  cloud: unknown;
  why: string;
  actor: string;
  at: string;
};
export type Sink = { review(items: Clash[]): Promise<void> };

type Outcome = { applied: number; same: number; clashes: Clash[] };

/** "<person> (offline on the hospital PC, <the time in Nairobi, YYYY-MM-DD HH:mm>)". Kenya keeps the same time all year: three hours ahead of UTC. */
export function actorText(actor: string, at: string): string {
  const ms = Date.parse(at);
  const when = Number.isNaN(ms) ? at : new Date(ms + 3 * 3_600_000).toISOString().slice(0, 16).replace("T", " ");
  return `${actor} (offline on the hospital PC, ${when})`;
}

const quote = (table: string) => `"${table}"`;
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

function check(set: ChangeSet) {
  for (const c of set.records) {
    if (!RECORD_TABLES.has(c.table)) throw new Error(`"${c.table}" is not a record table of the web app.`);
    if (!Number.isSafeInteger(c.id)) throw new Error(`The change list holds a record number that is not a whole number: ${c.id}.`);
    if (c.kind === "insert" && Number(c.row?.id) !== c.id) throw new Error(`The change list holds a new record whose number does not match its row (${c.id}).`);
    if (c.kind === "update") {
      const named = new Set([...Object.keys(c.set), ...c.remove]);
      const keys = Object.keys(c.base);
      if (named.size !== keys.length || keys.some((k) => !named.has(k))) throw new Error(`The change list holds an update of ${c.table} ${c.id} whose keys do not match.`);
    }
  }
}

/** One statement per record. It reads the web app's record, compares it with what the PC saw, writes only where they agree and says what it found. */
function recordStatement(c: Change): { text: string; params: unknown[] } {
  const t = quote(c.table);
  if (c.kind === "insert") {
    return {
      text: `with ins as (insert into ${t} select * from jsonb_populate_recordset(null::${t}, $1::jsonb) on conflict (id) do nothing returning id)
        select (select count(*) from ins)::int as inserted,
               (select data = ($1::jsonb -> 0 -> 'data') from ${t} where id = $2::int) as same_data`,
      params: [JSON.stringify([c.row]), c.id],
    };
  }
  if (c.kind === "update") {
    return {
      text: `with cur as (select id, data from ${t} where id = $1::int for update),
        keys as (
          select b.key as kk, b.value as base, coalesce($3::jsonb -> b.key, 'null'::jsonb) as newval, ($3::jsonb -> b.key) is not null as is_set
          from jsonb_each($2::jsonb) b
        ),
        cls as (
          select keys.kk, keys.base, keys.newval, keys.is_set,
                 audit_value(coalesce(cur.data -> keys.kk, 'null'::jsonb)) as cloudv, audit_value(keys.newval) as newv
          from keys cross join cur
        ),
        upd as (
          update ${t} t set
            data = (t.data - coalesce((select array_agg(kk) from cls where cloudv = base and not is_set), '{}'::text[]))
                   || coalesce((select jsonb_object_agg(kk, newval) from cls where cloudv = base and is_set), '{}'::jsonb),
            updated_at = now()
          from cur where t.id = cur.id and exists (select 1 from cls where cloudv = base)
          returning t.id
        )
        select (select count(*) from cur)::int as present,
               coalesce((select jsonb_agg(jsonb_build_object('k', kk, 'r', case when cloudv = base then 'applied' when cloudv = newv then 'same' else 'clash' end, 'cloud', cloudv) order by kk) from cls), '[]'::jsonb) as keys`,
      params: [c.id, JSON.stringify(c.base), JSON.stringify(c.set)],
    };
  }
  return {
    text: `with cur as (select id, data from ${t} where id = $1::int for update),
      del as (
        delete from ${t} t using cur
        where t.id = cur.id and jsonb_strip_nulls(audit_doc(cur.data)) = jsonb_strip_nulls($2::jsonb)
        returning t.id
      )
      select (select count(*) from cur)::int as present, (select count(*) from del)::int as deleted, (select audit_doc(data) from cur) as cloud`,
    params: [c.id, JSON.stringify(c.base)],
  };
}

const clash = (c: Change, kind: Clash["kind"], f: Pick<Clash, "field" | "base" | "pc" | "cloud" | "why">): Clash => ({
  kind, collection: c.collection, recordId: String(c.id), actor: c.actor, at: c.at, ...f,
});

/** Turns what the statement found into counts and clashes. */
function outcome(c: Change, rows: any[]): Outcome {
  const r = rows?.[0];
  if (!r) throw new Error(`The web app gave no answer for ${c.table} ${c.id}.`);
  const done: Outcome = { applied: 0, same: 0, clashes: [] };
  if (c.kind === "insert") {
    if (r.inserted === 1) done.applied = 1;
    else if (r.same_data === true) done.same = 1;
    else if (r.same_data === false) {
      done.clashes.push(clash(c, "rejected", { field: null, base: null, pc: c.row.data, cloud: null, why: "A record with this number already exists in the web app and is different." }));
    } else throw new Error(`The web app changed ${c.table} ${c.id} while it was being sent. Try again.`);
    return done;
  }
  if (c.kind === "delete") {
    if (r.present === 0) done.same = 1;
    else if (r.deleted === 1) done.applied = 1;
    else done.clashes.push(clash(c, "kept", { field: null, base: c.base, pc: c.base, cloud: r.cloud, why: "The record was changed in the web app after the PC took over, so it was not deleted." }));
    return done;
  }
  if (r.present === 0) {
    done.clashes.push(clash(c, "gone", { field: null, base: c.base, pc: c.set, cloud: null, why: "The record was removed in the web app, so the offline change was not applied." }));
    return done;
  }
  const keys: { k: string; r: "applied" | "same" | "clash"; cloud: unknown }[] = typeof r.keys === "string" ? JSON.parse(r.keys) : r.keys;
  let applied = 0;
  for (const key of keys) {
    if (key.r === "applied") applied++;
    else if (key.r === "clash") {
      done.clashes.push(clash(c, "field", {
        field: key.k, base: c.base[key.k], pc: c.remove.includes(key.k) ? null : c.set[key.k], cloud: key.cloud,
        why: "The web app changed this field too, so the web app's value was kept.",
      }));
    }
  }
  if (applied > 0) done.applied = 1;
  else if (done.clashes.length === 0) done.same = 1;
  return done;
}

/** A refusal by the database itself (SQLSTATE class 23: a duplicate, a missing value, a failed check). Not a lost connection. */
const refused = (e: any): boolean => String(e?.code ?? e?.sourceError?.code ?? "").startsWith("23");
const messageOf = (e: any): string => String(e?.message ?? e?.sourceError?.message ?? "The web app refused this record.").slice(0, 300);

const summary = (db: Db, pc: string, batch: number, of: number, records: number, applied: number | null) =>
  db.query(
    `insert into audit_log (actor, action, collection, detail)
     values ($1, 'offline.batch', 'session', jsonb_build_object('pc', $2::text, 'batch', $3::int, 'of', $4::int, 'records', $5::int,
       'applied', coalesce($6::int, (select count(distinct (collection, record_id))::int from audit_changes where tx = txid_current())))::text)`,
    [PC_ACTOR, pc, batch, of, records, applied],
  );

/**
 * One batch of records, one transaction. The actor is set before every record. If the database refuses one (a bed taken, a number used), the
 * transaction rolls back and the batch runs again a record at a time: the record that is refused becomes a "rejected" clash and the rest go in.
 * Any other error (a lost connection, say) is thrown and nothing is marked, so the caller can send the batch again.
 */
async function sendRecords(cloud: Db, pc: string, batch: Change[], n: number, of: number): Promise<Outcome> {
  const total: Outcome = { applied: 0, same: 0, clashes: [] };
  const add = (o: Outcome) => { total.applied += o.applied; total.same += o.same; total.clashes.push(...o.clashes); };
  const queries = batch.flatMap((c) => {
    const s = recordStatement(c);
    return [cloud.query(ACT, [actorText(c.actor, c.at)]), cloud.query(s.text, s.params)];
  });
  queries.push(summary(cloud, pc, n, of, batch.length, null));
  try {
    const results = await cloud.transaction(queries);
    batch.forEach((c, i) => add(outcome(c, results[2 * i + 1])));
    return total;
  } catch (e) {
    if (!refused(e)) throw e;
  }
  for (const c of batch) {
    const s = recordStatement(c);
    try {
      const results = await cloud.transaction([cloud.query(ACT, [actorText(c.actor, c.at)]), cloud.query(s.text, s.params)]);
      add(outcome(c, results[1]));
    } catch (e) {
      if (!refused(e)) throw e;
      const data = c.kind === "insert" ? c.row.data : c.kind === "update" ? c.set : c.base;
      add({ applied: 0, same: 0, clashes: [clash(c, "rejected", { field: null, base: null, pc: data, cloud: null, why: messageOf(e) })] });
    }
  }
  await cloud.transaction([summary(cloud, pc, n, of, batch.length, total.applied)]);
  return total;
}

/** One piece of the PC's own audit trail, as one audit line. */
const sendTrail = (cloud: Db, pc: string, entries: unknown[], piece: number, of: number) =>
  cloud.transaction([
    cloud.query(`insert into audit_log (actor, action, collection, detail) values ($1, 'offline.trail', 'session', $2)`, [PC_ACTOR, JSON.stringify({ pc, piece, of, entries })]),
  ]);

const chunks = <T>(list: T[], size: number): T[][] => {
  const out: T[][] = [];
  for (let i = 0; i < list.length; i += size) out.push(list.slice(i, i + size));
  return out;
};

/**
 * Sends the offline work to the cloud: the record batches first, then the PC's own trail in pieces. Batch numbers run through both. It starts at
 * `resume` and calls `mark(i + 1, counts)` after batch `i` has committed and its clashes have reached the sink, so a restart carries on from the mark;
 * `counts` is what this call has done so far. The counts returned are for the batches this call ran.
 */
export async function pushChanges(
  cloud: Db,
  set: ChangeSet,
  sink: Sink,
  opts: { batchSize?: number; resume?: number; mark?: (next: number, sofar: { applied: number; same: number; clashes: number }) => Promise<void> } = {},
): Promise<{ batches: number; applied: number; same: number; clashes: number }> {
  check(set);
  const records = chunks(set.records, Math.max(1, opts.batchSize ?? BATCH));
  const pieces = chunks([...set.trail.log, ...set.trail.changes], TRAIL_PIECE);
  const sum = { batches: 0, applied: 0, same: 0, clashes: 0 };
  for (let i = Math.max(0, opts.resume ?? 0); i < records.length + pieces.length; i++) {
    if (i < records.length) {
      const done = await sendRecords(cloud, set.pc, records[i], i + 1, records.length);
      sum.applied += done.applied;
      sum.same += done.same;
      if (done.clashes.length) {
        await sink.review(done.clashes);
        sum.clashes += done.clashes.length;
      }
    } else {
      await sendTrail(cloud, set.pc, pieces[i - records.length], i - records.length + 1, pieces.length);
    }
    sum.batches++;
    await opts.mark?.(i + 1, { applied: sum.applied, same: sum.same, clashes: sum.clashes });
  }
  return sum;
}
