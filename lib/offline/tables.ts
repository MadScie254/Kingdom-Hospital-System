import { HIE_BACKUP_TABLES, backupTables } from "../server/backup-tables";
import { TABLE } from "../collections";
import type { Statement } from "../server/restore-plan";
import type { Db } from "./types";

/**
 * Small tables the audit trail does not watch, so every cycle copies them whole. app_config is copied only for the
 * check-in keys: the mail relay token and the alert addresses stay in the cloud, because email waits for the web app.
 */
export const WHOLE_TABLES = ["duty_people", "duty_devices", "duty_codes", "duty_screens", "app_config"] as const;

/** The rows of app_config that go to the PC. */
export const APP_CONFIG_LIKE = "duty\\_%";
export const APP_CONFIG_SELECT = `select * from app_config where key like '${APP_CONFIG_LIKE}'`;

/** The audit trail names a collection by its app name (labOrders); this gives the table (lab_orders). The staff accounts are their own table. */
export const tableOfCollection = (collection: string): string | undefined =>
  collection === "app_users" ? "app_users" : Object.hasOwn(TABLE, collection) ? TABLE[collection as keyof typeof TABLE] : undefined;

/** Every table the PC copies: the nightly backup's tables without the SHA ones, plus app_config when the cloud has it. */
export async function copyTables(cloud: Db): Promise<string[]> {
  const base = await backupTables(async (text, params) => await cloud.query(text, params));
  const names = base.filter((n) => !(HIE_BACKUP_TABLES as readonly string[]).includes(n));
  const [{ ok }] = await cloud.query(`select to_regclass('public.app_config') is not null as ok`);
  return ok ? [...names, "app_config"] : names;
}

/** Replaces the check-in keys of app_config with the cloud's rows. Keys the PC keeps for itself are left alone. */
export const replaceAppConfig = (rows: unknown[]): Statement[] => [
  { text: `delete from app_config where key like '${APP_CONFIG_LIKE}'`, params: [] },
  ...(rows.length
    ? [{ text: `insert into app_config select * from jsonb_populate_recordset(null::app_config, $1::jsonb)`, params: [JSON.stringify(rows)] }]
    : []),
];
