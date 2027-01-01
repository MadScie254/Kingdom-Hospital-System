import { backupSelect } from "../server/backup-tables";
import { restorePlan } from "../server/restore-plan";
import { modeGuardStatement } from "./state";
import { copyTables, readRows, WHOLE_TABLES } from "./tables";
import type { Db } from "./types";

/**
 * One row: n (how many rows) and sum (the total of a 64 bit hash of each row written as JSON). Two columns are left out because they change
 * with no change recorded: last_login_at and session_version (a sign-in alone). Written as a query for one table so both sides run the same text.
 */
export const checksumSql = (table: string): string =>
  `select count(*)::text as n, coalesce(sum(hashtextextended((to_jsonb(t) - 'last_login_at' - 'session_version')::text, 0)), 0)::text as sum
   from (${backupSelect(table)}) t`;

/** The total for one table. The time zone is set to UTC first on both sides, because JSON prints a timestamp in the session's time zone. */
async function totalOf(db: Db, table: string): Promise<string> {
  const [, rows] = await db.transaction([db.query(`select set_config('TimeZone', 'UTC', true)`), db.query(checksumSql(table))]);
  return `${rows[0].n}/${rows[0].sum}`;
}

/**
 * Compares every record table of the PC with the cloud's and copies a table whole again when they differ. This finds what the change list
 * never showed (a bulk load, a restore) and what a failed cycle left behind. The small tables copied whole on every cycle are not checked.
 * It does not move followed_pos. Run a follow cycle first, so a change made a moment ago is not mistaken for a miss.
 * It repairs only while the PC is following: a repair that meets another mode stops with KH001 and changes nothing.
 */
export async function checkTables(cloud: Db, local: Db): Promise<string[]> {
  const names = (await copyTables(cloud)).filter((n) => !(WHOLE_TABLES as readonly string[]).includes(n));
  const again: string[] = [];
  for (const table of names) {
    if ((await totalOf(cloud, table)) === (await totalOf(local, table))) continue;
    const rows = await readRows(cloud, backupSelect(table));
    const plan = [modeGuardStatement("following"), ...restorePlan(new Map([[table, rows]]), `offline check: ${table} copied again`)];
    await local.transaction(plan.map((s) => local.query(s.text, s.params)));
    again.push(table);
  }
  return again;
}
