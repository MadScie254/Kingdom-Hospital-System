import { HIE_BACKUP_TABLES, backupTables } from "../server/backup-tables";
import { TABLE } from "../collections";
import type { Statement } from "../server/restore-plan";
import type { Db } from "./types";

/**
 * Small tables the audit trail does not watch, so every cycle copies them whole. app_config is copied only for the
 * check-in keys: the mail relay token and the alert addresses stay in the cloud, because email waits for the web app.
 */
export const WHOLE_TABLES = ["duty_people", "duty_devices", "duty_codes", "duty_screens", "app_config"] as const;

/** Ids from here up belong to the PC: rows it made while offline. No cloud sequence reaches them, and a copy from the cloud leaves them alone. */
export const PC_OWN_FIRST_ID = 1_000_000_000;

/** Of the whole-copied tables, the rows a copy keeps because the PC made them: entrance screens set up on the PC. */
export const WHOLE_KEEP: Readonly<Record<string, string>> = { duty_screens: `id >= ${PC_OWN_FIRST_ID}` };

/** Sets a table's id sequence so the next id the PC makes is above both its own ids and PC_OWN_FIRST_ID. */
export const keepSequenceStatement = (table: string): Statement => ({
  text: `select setval(pg_get_serial_sequence('"${table}"', 'id'), greatest(${PC_OWN_FIRST_ID}, coalesce((select max(id) from "${table}"), 0)))`,
  params: [],
});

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

/**
 * Reads rows as Postgres writes them in JSON. A row read the usual way carries timestamps as JavaScript dates, which cut
 * them to milliseconds, and the nightly check compares whole rows. Postgres keeps the microseconds when it writes them as text.
 */
export const readRows = async (db: Db, select: string, params: unknown[] = []): Promise<Record<string, any>[]> =>
  (await db.query(`select to_jsonb(r) as j from (${select}) r`, params)).map((x) => x.j);

/** Says "these rows are being put back", so nothing is recorded as a new change. It lasts for one transaction. */
export const bulkLoadStatement = (): Statement => ({ text: `select set_config('app.bulk_load', 'on', true)`, params: [] });

/** The insert a restore uses. The rows keep the ids they have in the cloud. */
export const insertRowsStatement = (table: string, rows: unknown[]): Statement => ({
  text: `insert into "${table}" select * from jsonb_populate_recordset(null::"${table}", $1::jsonb)`,
  params: [JSON.stringify(rows)],
});

/** Replaces the check-in keys of app_config with the cloud's rows. Keys the PC keeps for itself are left alone. */
export const replaceAppConfig = (rows: unknown[]): Statement[] => [
  { text: `delete from app_config where key like '${APP_CONFIG_LIKE}'`, params: [] },
  ...(rows.length ? [insertRowsStatement("app_config", rows)] : []),
];
