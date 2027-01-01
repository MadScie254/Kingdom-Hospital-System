import type { Statement } from "../server/restore-plan";
import { copyAll } from "./copy";
import type { PcMode } from "./guard";
import { getState, modeGuardStatement, setStateStatement } from "./state";
import {
  APP_CONFIG_SELECT, bulkLoadStatement, copyTables, insertRowsStatement, readRows, replaceAppConfig, tableOfCollection, WHOLE_KEEP, WHOLE_TABLES,
} from "./tables";
import type { Db } from "./types";

export type ChangeLine = { collection: string; record_id: string; op: "create" | "update" | "delete"; chain_pos: number | string };
export type Touched = { fetch: Map<string, number[]>; gone: Map<string, number[]>; last: number };
export type Followed = { resync: false; lines: number; tables: number; pos: number } | { resync: true; why: string };

/** Which records the lines name. The last line for a record decides: a delete means it is gone, anything else means read it again. */
export function touched(lines: ChangeLine[]): Touched {
  const last = new Map<string, { table: string; id: number; op: ChangeLine["op"] }>();
  let top = 0;
  for (const l of [...lines].sort((a, b) => Number(a.chain_pos) - Number(b.chain_pos))) {
    top = Math.max(top, Number(l.chain_pos));
    const table = tableOfCollection(l.collection);
    const id = Number(l.record_id);
    if (!table || !Number.isSafeInteger(id)) continue; // not a record the PC holds; the nightly check would catch a real miss
    last.set(`${table}:${id}`, { table, id, op: l.op });
  }
  const out: Touched = { fetch: new Map(), gone: new Map(), last: top };
  for (const { table, id, op } of last.values()) {
    const into = op === "delete" ? out.gone : out.fetch;
    into.set(table, [...(into.get(table) ?? []), id]);
  }
  for (const m of [out.fetch, out.gone]) for (const [t, ids] of m) m.set(t, ids.sort((a, b) => a - b));
  return out;
}

/**
 * One cycle of copying what changed in the cloud. The cloud's change list says WHICH records changed; it is never replayed, because it keeps
 * only the changed fields and cuts long values. So each changed record is read whole from the cloud and put in place of the PC's. The small
 * tables the change list does not watch are copied whole. Everything is one transaction on the PC: it all happens or none of it does.
 * A position the cloud does not have, a gap in the change list, or more waiting lines than `limit` return `resync`: the caller runs a full copy.
 */
export async function followOnce(cloud: Db, local: Db, limit = 5000, opts: { expect?: PcMode } = {}): Promise<Followed> {
  const at = await getState(local, "followed_pos");
  if (at === null) throw new Error("The PC has no copy of the cloud yet. Run the full copy first.");
  const from = Number(at);
  const [{ top }] = await cloud.query(`select coalesce(max(chain_pos), 0)::text as top from audit_changes`);
  if (Number(top) < from) return { resync: true, why: `the cloud is at change ${top}, behind the PC's ${from} (restored from an older backup?)` };
  const lines = await cloud.query(
    `select collection, record_id, op, chain_pos::text as chain_pos from audit_changes where chain_pos > $1 order by chain_pos limit $2`, [from, limit]);
  if (lines.length >= limit) return { resync: true, why: `${lines.length} or more changes are waiting` };
  const gap = lines.findIndex((l, i) => Number(l.chain_pos) !== from + 1 + i);
  if (gap >= 0) return { resync: true, why: `the cloud's change list skips from ${gap ? lines[gap - 1].chain_pos : from} to ${lines[gap].chain_pos}` };

  const t = touched(lines as ChangeLine[]);
  const ids = new Map<string, Set<number>>(); // every record to remove from the PC before the fresh ones go in
  const rows = new Map<string, Record<string, any>[]>();
  const mark = (table: string, id: number) => ids.set(table, (ids.get(table) ?? new Set()).add(id));
  for (const [table, list] of t.gone) list.forEach((id) => mark(table, id));
  for (const [table, list] of t.fetch) {
    const found = await readRows(cloud, `select * from "${table}" where id = any($1::bigint[])`, [list]);
    list.forEach((id) => mark(table, id)); // every named record is removed first; one the cloud no longer has is not put back
    if (found.length) rows.set(table, found);
  }

  const names = await copyTables(cloud);
  const whole = WHOLE_TABLES.filter((n) => names.includes(n));
  const wholeRows = new Map<string, Record<string, any>[]>();
  for (const n of whole) wholeRows.set(n, await readRows(cloud, n === "app_config" ? APP_CONFIG_SELECT : `select * from "${n}"`));

  const plan: Statement[] = [modeGuardStatement(opts.expect ?? "following"), bulkLoadStatement()];
  for (const [table, set] of ids) plan.push({ text: `delete from "${table}" where id = any($1::bigint[])`, params: [[...set]] });
  for (const [table, found] of rows) plan.push(insertRowsStatement(table, found));
  for (const n of whole) if (n !== "app_config") plan.push({ text: WHOLE_KEEP[n] ? `delete from "${n}" where not (${WHOLE_KEEP[n]})` : `delete from "${n}"`, params: [] });
  for (const n of whole) {
    if (n === "app_config") plan.push(...replaceAppConfig(wholeRows.get(n)!));
    else if (wholeRows.get(n)!.length) plan.push(insertRowsStatement(n, wholeRows.get(n)!));
  }
  const pos = lines.length ? t.last : from;
  plan.push(setStateStatement("followed_pos", String(pos)), setStateStatement("copied_at", new Date().toISOString()));
  await local.transaction(plan.map((s) => local.query(s.text, s.params)));
  return { resync: false, lines: lines.length, tables: ids.size, pos };
}

/**
 * One follow step: copies what changed, or everything when there is no copy yet, when followOnce asks for one, or when the changes clash
 * with something the PC holds (a unique value left behind by a change nobody recorded). Without that last case every cycle would fail
 * on the same clash, and the nightly check, which only runs after a good cycle, could never repair it. `say` gets one line for each thing
 * done. Throws when the cloud cannot be read.
 */
export async function catchUp(cloud: Db, local: Db, say: (line: string) => void = () => {}, opts: { expect?: PcMode } = {}): Promise<void> {
  const everything = async (reason: string) => {
    say(`follow: copying everything (${reason})`);
    const c = await copyAll(cloud, local, opts);
    say(`copy: ${c.tables} tables, ${c.rows} rows, cloud position ${c.pos}`);
  };
  if ((await getState(local, "followed_pos")) === null) return everything("no copy yet");
  let r: Followed;
  try {
    r = await followOnce(cloud, local, undefined, opts);
  } catch (e: any) {
    // SQLSTATE class 23 is an integrity violation: only the PC's own inserts can raise it, never a read of the cloud
    if (typeof e?.code === "string" && e.code.startsWith("23")) return everything(`the changes clash with what the PC holds, ${e.code}`);
    throw e;
  }
  if (r.resync) return everything(r.why);
  say(`follow: ${r.lines} changes, ${r.tables} tables, cloud position ${r.pos}`);
}
