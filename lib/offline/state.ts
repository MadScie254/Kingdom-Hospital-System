import type { Statement } from "../server/restore-plan";
import type { PcMode } from "./guard";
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

const MODES: readonly string[] = ["following", "offline", "returning"];

/**
 * Put first in every local transaction that copies from the cloud. It reads the mode row with a lock that a take-over cannot pass, and stops
 * the transaction with error code KH001 when the mode is not the one the step expects, so a copy and a take-over never overlap. A row that is
 * missing or says anything else counts as "following", as the app reads it. A `do` block takes no parameters, so `expect` is checked against
 * the three names before it goes into the text.
 */
export const modeGuardStatement = (expect: PcMode): Statement => {
  if (!MODES.includes(expect)) throw new Error(`Unknown PC mode: ${expect}`);
  return {
    text: `do $$ declare m text; begin
      select value into m from offline_state where key = 'mode' for share;
      if (case when m in ('offline', 'returning') then m else 'following' end) <> '${expect}' then
        raise exception 'The PC is not in the mode this step needs.' using errcode = 'KH001';
      end if;
    end $$`,
    params: [],
  };
};

/** True for the error the mode guard raises: the mode changed under a copy, which is not a failure of the copy. */
export const isModeChanged = (e: unknown): boolean => (e as { code?: string } | null)?.code === "KH001";
