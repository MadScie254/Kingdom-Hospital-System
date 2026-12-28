import type { Statement } from "../server/restore-plan";
import type { Db } from "./types";

const UPSERT = `insert into offline_state (key, value, updated_at) values ($1, $2, now())
  on conflict (key) do update set value = excluded.value, updated_at = now()`;

export const getState = async (db: Db, key: string): Promise<string | null> =>
  (await db.query(`select value from offline_state where key = $1`, [key]))[0]?.value ?? null;

/** The upsert as text and parameters, to put inside a transaction with other statements. */
export const setStateStatement = (key: string, value: string): Statement => ({ text: UPSERT, params: [key, value] });

export const setState = async (db: Db, key: string, value: string): Promise<void> => {
  const s = setStateStatement(key, value);
  await db.query(s.text, s.params);
};
