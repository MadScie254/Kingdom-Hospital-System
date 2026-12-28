import { hostname } from "node:os";
import { TABLE } from "../collections";
import { KEYS } from "./switch";
import { tableOfCollection } from "./tables";
import type { Db } from "./types";

/** One line of the PC's own change list (audit_changes). An update keeps only the keys that changed; a create or delete keeps the whole record. */
export type Line = {
  chain_pos: string | number;
  at: string;
  actor: string;
  collection: string;
  record_id: string;
  op: "create" | "update" | "delete";
  before: string | null;
  after: string | null;
};

type Stamp = { collection: string; table: string; id: number; actor: string; at: string };

/**
 * What the PC did to one record while offline, as one change. An update says, for each key that really changed, what the cloud should still
 * hold if nobody else touched it (`base`, as the change list shows it), what the PC holds now (`set`) and which keys the PC removed (`remove`).
 * A delete carries the whole record as it was when the outage began.
 */
export type Change =
  | (Stamp & { kind: "insert"; row: Record<string, any> })
  | (Stamp & { kind: "update"; base: Record<string, unknown>; set: Record<string, unknown>; remove: string[] })
  | (Stamp & { kind: "delete"; base: Record<string, unknown> });

export type Skipped = { collection: string; record_id: string; why: string };

/** Everything the PC did while offline: the file the administrator can keep, and what is sent to the cloud. */
export type ChangeSet = {
  format: "kh-offline-changes/1";
  pc: string;
  since: string;
  takeoverPos: number;
  head: number;
  logHead: number;
  at: string;
  records: Change[];
  skipped: Skipped[];
  trail: { log: Record<string, unknown>[]; changes: Record<string, unknown>[] };
};

type Now = { row: Record<string, any>; view: Record<string, unknown> };

const canon = (v: unknown): unknown =>
  Array.isArray(v) ? v.map(canon) : v && typeof v === "object" ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, canon((v as Record<string, unknown>)[k])])) : v;
const same = (a: unknown, b: unknown) => JSON.stringify(canon(a)) === JSON.stringify(canon(b));
const keysOf = (text: string | null): Record<string, unknown> => (text ? JSON.parse(text) : {});

/**
 * Turns the lines of the PC's change list into one change per record. `current` holds the records as they stand now (the whole row, and
 * the record as the change list would show it), keyed "<collection>:<record_id>"; a record that is gone is absent. A record made offline
 * and still there is an insert, and one made and removed is nothing. A record that was there is an update (only the keys whose value really
 * differs from the first one the change list saw) or, when it is gone, a delete. Lines that name something the cloud has no table for
 * (staff accounts, whose password hash the change list never holds) are listed in `skipped` and never sent.
 */
export function foldLines(lines: Line[], current: Map<string, Now>): { records: Change[]; skipped: Skipped[] } {
  const groups = new Map<string, Line[]>();
  for (const l of lines) {
    const key = `${l.collection}:${l.record_id}`;
    const group = groups.get(key);
    if (group) group.push(l); else groups.set(key, [l]);
  }
  const records: Change[] = [];
  const skipped: Skipped[] = [];
  for (const [key, group] of groups) {
    const first = group[0];
    const last = group[group.length - 1];
    const table = tableOfCollection(first.collection);
    const id = Number(first.record_id);
    if (!table || table === "app_users" || !Number.isSafeInteger(id)) {
      skipped.push({ collection: first.collection, record_id: first.record_id, why: table === "app_users" ? "Staff accounts are changed in the web app only." : "The web app has no table for this." });
      continue;
    }
    const stamp: Stamp = { collection: first.collection, table, id, actor: last.actor, at: last.at };
    const now = current.get(key);
    if (first.op === "create") {
      if (now) records.push({ kind: "insert", ...stamp, row: now.row });
      continue;
    }
    if (now) {
      const base: Record<string, unknown> = {};
      for (const l of group) for (const [k, v] of Object.entries(keysOf(l.before))) if (!(k in base)) base[k] = v;
      const set: Record<string, unknown> = {};
      const remove: string[] = [];
      for (const k of Object.keys(base)) {
        if (same(now.view[k] ?? null, base[k])) { delete base[k]; continue; } // changed and changed back
        if (k in now.row.data) set[k] = now.row.data[k]; else remove.push(k);
      }
      if (Object.keys(base).length) records.push({ kind: "update", ...stamp, base, set, remove });
      continue;
    }
    if (last.op !== "delete") {
      skipped.push({ collection: first.collection, record_id: first.record_id, why: "The record is gone but its removal was not recorded." });
      continue;
    }
    const doc = keysOf(last.before);
    for (let i = group.length - 2; i >= 0; i--) {
      if (group[i].op !== "update") continue;
      for (const [k, v] of Object.entries(keysOf(group[i].before))) { if (v === null) delete doc[k]; else doc[k] = v; }
    }
    records.push({ kind: "delete", ...stamp, base: doc });
  }
  return { records, skipped };
}

/**
 * Reads the offline work out of the PC: the change list after the take-over, the records those lines name as they stand now, and the PC's own
 * audit lines for the trail. All of it is read in one transaction that sees one moment, so a write that lands halfway cannot split it.
 * `head` and `logHead` are the last positions read: the return compares them with the PC's later to see whether more work arrived.
 */
export async function buildChangeSet(local: Db, now: Date = new Date()): Promise<ChangeSet> {
  const pos = `(select value::bigint from offline_state where key = '${KEYS.takeoverPos}')`;
  const logPos = `(select value::bigint from offline_state where key = '${KEYS.takeoverLogPos}')`;
  const tables = Object.entries(TABLE) as [string, string][];
  const done = await local.transaction([
    local.query(`set transaction isolation level repeatable read`),
    local.query(`select key, value from offline_state where key in ('${KEYS.takeoverPos}', '${KEYS.takeoverLogPos}', '${KEYS.since}')`),
    local.query(
      `select chain_pos::text as chain_pos, to_jsonb(at) #>> '{}' as at, actor, collection, record_id, op, before, after
       from audit_changes where chain_pos > ${pos} order by chain_pos`),
    local.query(
      `select chain_pos::text as chain_pos, to_jsonb(at) #>> '{}' as at, actor, action, collection, record_id, detail
       from audit_log where chain_pos > ${logPos} order by chain_pos`),
    ...tables.map(([collection, table]) =>
      local.query(
        `select t.id::text as id, to_jsonb(t) as row, audit_doc(t.data) as view from "${table}" t
         where t.id::text in (select record_id from audit_changes where collection = $1 and chain_pos > ${pos})`, [collection])),
  ]);
  const state = new Map<string, string>(done[1].map((r: { key: string; value: string }) => [r.key, r.value]));
  if (!state.has(KEYS.takeoverPos) || !state.has(KEYS.takeoverLogPos)) throw new Error("The PC has not taken over, so there is no offline work to read.");
  const lines = done[2] as Line[];
  const log = done[3] as Record<string, unknown>[];
  const current = new Map<string, Now>();
  tables.forEach(([collection], i) => { for (const r of done[4 + i]) current.set(`${collection}:${r.id}`, { row: r.row, view: r.view }); });
  const folded = foldLines(lines, current);
  const takeoverPos = Number(state.get(KEYS.takeoverPos));
  return {
    format: "kh-offline-changes/1",
    pc: hostname(),
    since: state.get(KEYS.since) ?? "",
    takeoverPos,
    head: lines.length ? Number(lines[lines.length - 1].chain_pos) : takeoverPos,
    logHead: log.length ? Number(log[log.length - 1].chain_pos) : Number(state.get(KEYS.takeoverLogPos)),
    at: now.toISOString(),
    records: folded.records,
    skipped: folded.skipped,
    trail: { log, changes: lines.map((l) => ({ ...l })) },
  };
}
