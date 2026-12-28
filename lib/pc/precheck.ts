import pg from "pg";
import { KEYS } from "../offline/switch";
import { getState } from "../offline/state";
import { parseEnv } from "./config";
import { type Fs, nodeFs } from "./fs";
import type { Flavor, PcPaths } from "./paths";
import type { Runner } from "./runner";
import { SERVICE } from "./services";

export const OFFLINE_MESSAGE = "The PC is working offline or sending offline work. Wait until the banner says it has gone back, then run the installer again.";
export const UNREADABLE_MESSAGE = `The PC's state could not be read. Start the "${SERVICE.db}" service and run the installer again.`;

export type PrecheckResult = { code: 0 | 10 | 11; message: string };

export type PcState = { mode: string; copiedAt: string | null; error: string | null };

/**
 * What the PC's database says about the PC: its mode, when it last copied the web app's data and the engine's last error. Throws when the database
 * cannot be reached. Before the PC's tables exist nothing can be offline, so that reads as `following`. A client of its own, never the app's shared pool.
 */
export async function readPcState(url: string): Promise<PcState> {
  const client = new pg.Client({ connectionString: url, connectionTimeoutMillis: 5000 });
  client.on("error", () => {});
  try {
    await client.connect();
    const db = {
      query: async (text: string, params?: unknown[]) => (await client.query(text, params)).rows,
      transaction: async () => {
        throw new Error("not used here");
      },
    };
    try {
      return { mode: (await getState(db, KEYS.mode)) ?? "following", copiedAt: await getState(db, "copied_at"), error: await getState(db, KEYS.error) };
    } catch (e) {
      if ((e as { code?: string }).code === "42P01") return { mode: "following", copiedAt: null, error: null };
      throw e;
    }
  } finally {
    await client.end().catch(() => {});
  }
}

/** The PC's mode (`following`, `offline`, `returning`), or null when its database cannot be reached. */
export async function readPcMode(url: string): Promise<string | null> {
  try {
    return (await readPcState(url)).mode;
  } catch {
    return null;
  }
}

export type PrecheckOptions = {
  paths: PcPaths;
  runner: Runner;
  flavor: Flavor;
  fs?: Fs;
  readMode?: (url: string) => Promise<string | null>;
  sleep?: (ms: number) => Promise<void>;
};

/**
 * Run by the installer before it stops or replaces anything: may an install go over this PC? Only when the PC follows the web app. A PC that works
 * offline, or is sending its offline work, must not have its services stopped. No settings file means there is nothing to protect.
 * Code 0: go on. 10: refused, with the reason. 11: the PC's state could not be read, so nothing can be said.
 */
export async function precheck(o: PrecheckOptions): Promise<PrecheckResult> {
  const fs = o.fs ?? nodeFs();
  const sleep = o.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  const readMode = o.readMode ?? readPcMode;
  const text = await fs.readText(o.paths.configFile);
  const url = text === null ? undefined : parseEnv(text).DATABASE_URL;
  // The settings are written before the database is made, and the marker after: an install that stopped in between has nothing to protect.
  if (!url || !(await fs.exists(o.paths.markerFile))) return { code: 0, message: "No earlier install with a finished database was found on this PC." };

  // An installed database service that is stopped (the PC was just switched on, or it crashed) is started, and given 30 seconds to take connections.
  let waits = 1;
  try {
    const q = await o.runner.run("sc.exe", ["query", SERVICE.db], { allowFail: true });
    if (q.code === 0 && /STOPPED/.test(q.stdout)) {
      await o.runner.run("sc.exe", ["start", SERVICE.db], { allowFail: true });
      waits = 30;
    }
  } catch {
    // Windows could not be asked: the read below says whether the database answers.
  }
  let mode: string | null = null;
  for (let i = 0; i < waits; i++) {
    mode = await readMode(url);
    if (mode !== null) break;
    if (i < waits - 1) await sleep(1000);
  }
  if (mode === null) return { code: 11, message: UNREADABLE_MESSAGE };
  if (mode === "following") return { code: 0, message: "The PC is following the web app, so it can be updated." };
  return { code: 10, message: OFFLINE_MESSAGE };
}
