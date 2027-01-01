import { TABLE } from "../collections";
import type { Statement } from "../server/restore-plan";
import { getState, setStateStatement } from "./state";
import { PC_OWN_FIRST_ID } from "./tables";
import type { Db } from "./types";

/** Why the PC took over: "auto" when the web app stopped answering, "manual" when an administrator pressed "Work offline now". */
export type Reason = "auto" | "manual";

/** The rows of offline_state that tell the story of one outage. `mode` is plan 1's. */
export const KEYS = {
  mode: "mode",
  reason: "offline_reason",
  since: "offline_since",
  takeoverPos: "takeover_pos",
  takeoverLogPos: "takeover_log_pos",
  pushHead: "push_head",
  pushNext: "push_next",
  pushCounts: "push_counts",
  returnError: "last_return_error",
  returnedAt: "returned_at",
  lastReturn: "last_return",
  copyDir: "copy_dir",
  fileAt: "file_at",
  fileStatus: "file_status",
  error: "engine_error",
} as const;

const RECORD_TABLES = [...new Set(Object.values(TABLE) as string[])];
const NAME = /^[a-z_][a-z0-9_]*$/;
const ISO = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/;

/**
 * Takes the PC over: it stops following and takes work. One transaction that first locks the mode row, so it waits for a copy still running and
 * no copy can start after it. "following" becomes "offline"; "offline" is left as it is, and the first reason and start time stand; "returning"
 * is refused, because the PC is busy sending its work. On a real take-over it also (1) sets every record table's id sequence to start at
 * 1,000,000,000 or above what is there, so no id made offline can meet one the web app makes, (2) notes where the PC's own audit trail stood,
 * which is where the offline work begins, and (3) writes one audit line. Returns when the outage began.
 */
export async function takeOver(local: Db, reason: Reason, now: Date = new Date()): Promise<{ since: string }> {
  if (reason !== "auto" && reason !== "manual") throw new Error(`Unknown reason: ${reason}`);
  const since = now.toISOString();
  if (!ISO.test(since)) throw new Error("The start time is not a date.");
  if (!RECORD_TABLES.every((t) => NAME.test(t))) throw new Error("A record table has an unexpected name.");
  const note = (key: string, value: string) =>
    `insert into offline_state (key, value, updated_at) values ('${key}', ${value}, now()) on conflict (key) do update set value = excluded.value, updated_at = now();`;
  // A do block takes no parameters: the reason and the time were checked above, and the table names come from the app's own list.
  await local.query(
    `do $$ declare m text; pos_changes bigint; pos_log bigint; t text;
    begin
      insert into offline_state (key, value) values ('mode', 'following') on conflict (key) do nothing;
      select value into m from offline_state where key = 'mode' for update;
      m := case when m in ('offline', 'returning') then m else 'following' end;
      if m = 'returning' then raise exception 'The PC is sending its offline work.'; end if;
      if m = 'offline' then return; end if;
      select coalesce(max(chain_pos), 0) into pos_changes from audit_changes;
      select coalesce(max(chain_pos), 0) into pos_log from audit_log;
      foreach t in array array[${RECORD_TABLES.map((n) => `'${n}'`).join(", ")}] loop
        execute format('select setval(pg_get_serial_sequence(%L, ''id''), greatest(${PC_OWN_FIRST_ID}, coalesce((select max(id) from %I), 0)))', quote_ident(t), t);
      end loop;
      insert into audit_log (actor, action, collection, detail) values ('hospital PC', 'offline.start', 'session', '${reason}');
      ${note(KEYS.takeoverPos, "pos_changes::text")}
      ${note(KEYS.takeoverLogPos, "pos_log::text")}
      ${note(KEYS.reason, `'${reason}'`)}
      ${note(KEYS.since, `'${since}'`)}
      update offline_state set value = 'offline', updated_at = now() where key = 'mode';
    end $$`,
    [],
  );
  return { since: (await getState(local, KEYS.since)) ?? since };
}

/**
 * "offline" becomes "returning": the PC takes no new work and starts sending what it has. True when the PC is now returning, including when it
 * already was (an engine that was restarted finds the return half done). False while the PC is following. The change waits for any step that
 * holds the mode row, so a step already running finishes first.
 */
export async function startReturn(local: Db): Promise<boolean> {
  const moved = await local.query(`update offline_state set value = 'returning', updated_at = now() where key = 'mode' and value = 'offline' returning key`);
  return moved.length > 0 || (await getState(local, KEYS.mode)) === "returning";
}

/** The return failed: "returning" goes back to "offline", so the PC takes work again and nothing sits read-only with unsent work. */
export async function resumeOffline(local: Db): Promise<void> {
  await local.query(`update offline_state set value = 'offline', updated_at = now() where key = 'mode' and value = 'returning'`);
}

/**
 * What a finished return changes, to put at the end of the closing copy in the same transaction: the PC is following again, the outage's
 * rows are gone, and the time and the counts of the return are kept for the administration page.
 */
export const finishStatements = (summary: { applied: number; same: number; toCheck: number }, now: Date = new Date()): Statement[] => [
  setStateStatement(KEYS.mode, "following"),
  {
    text: `delete from offline_state where key = any($1::text[])`,
    params: [[KEYS.reason, KEYS.since, KEYS.takeoverPos, KEYS.takeoverLogPos, KEYS.pushHead, KEYS.pushNext, KEYS.pushCounts, KEYS.returnError]],
  },
  setStateStatement(KEYS.returnedAt, now.toISOString()),
  setStateStatement(KEYS.lastReturn, JSON.stringify({ ...summary, at: now.toISOString() })),
];
