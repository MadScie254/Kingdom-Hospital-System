import { backupSelect } from "../server/backup-tables";
import { restorePlan, type Statement } from "../server/restore-plan";
import { setStateStatement } from "./state";
import { APP_CONFIG_SELECT, copyTables, readRows, replaceAppConfig } from "./tables";
import type { Db } from "./types";

/**
 * Copies the whole cloud database onto the PC in one transaction, then notes how far along the cloud's audit trail it was.
 * The position is read first: a change that lands while the tables are read is simply copied again by the next cycle.
 */
export async function copyAll(cloud: Db, local: Db): Promise<{ tables: number; rows: number; pos: number }> {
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
    ...restorePlan(tables, "offline copy"),
    ...replaceAppConfig(appConfig),
    setStateStatement("followed_pos", pos),
    setStateStatement("copied_at", new Date().toISOString()),
  ];
  await local.transaction(plan.map((s) => local.query(s.text, s.params)));
  return { tables: names.length, rows, pos: Number(pos) };
}
