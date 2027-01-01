import { backupSelect } from "../server/backup-tables";
import { restorePlan, type Statement } from "../server/restore-plan";
import type { PcMode } from "./guard";
import { modeGuardStatement, setStateStatement } from "./state";
import { APP_CONFIG_SELECT, copyTables, insertRowsStatement, keepSequenceStatement, readRows, replaceAppConfig, WHOLE_KEEP } from "./tables";
import type { Db } from "./types";

/**
 * Copies the whole cloud database onto the PC in one transaction, then notes how far along the cloud's audit trail it was.
 * The position is read first: a change that lands while the tables are read is simply copied again by the next cycle.
 * The mode row must say `opts.expect` (default "following") or nothing is changed and the error is KH001. `opts.after` runs last, in the same
 * transaction: the return uses it to put the PC back to following in the same moment as the copy lands. Rows the PC made itself in a whole-copied
 * table (its own entrance screens) are read first and put back.
 */
export async function copyAll(cloud: Db, local: Db, opts: { expect?: PcMode; after?: Statement[] } = {}): Promise<{ tables: number; rows: number; pos: number }> {
  const own: Statement[] = [];
  for (const [table, rule] of Object.entries(WHOLE_KEEP)) {
    const kept = await readRows(local, `select * from "${table}" where ${rule}`);
    if (kept.length) own.push(insertRowsStatement(table, kept));
    own.push(keepSequenceStatement(table));
  }
  const [{ pos }] = await cloud.query(`select coalesce(max(chain_pos), 0)::text as pos from audit_changes`);
  const names = await copyTables(cloud);
  const tables = new Map<string, unknown[]>();
  let appConfig: unknown[] = [];
  let rows = 0;
  for (const name of names) {
    const read = await readRows(cloud, name === "app_config" ? APP_CONFIG_SELECT : backupSelect(name));
    rows += read.length;
    if (name === "app_config") appConfig = read;
    else tables.set(name, read);
  }
  const plan: Statement[] = [
    modeGuardStatement(opts.expect ?? "following"),
    ...restorePlan(tables, "offline copy"),
    ...replaceAppConfig(appConfig),
    ...own,
    setStateStatement("followed_pos", pos),
    setStateStatement("copied_at", new Date().toISOString()),
    ...(opts.after ?? []),
  ];
  await local.transaction(plan.map((s) => local.query(s.text, s.params)));
  return { tables: names.length, rows, pos: Number(pos) };
}
