/**
 * The offline hospital PC's commands. Run with `npx tsx scripts/offline.ts <command>`.
 *   setup            applies the schema and the PC's own tables to LOCAL_DATABASE_URL
 *   copy             copies the whole cloud database onto the PC, then takes blocks of numbers
 *   follow [--once]  keeps copying what changed (every 15 minutes by day, every 2 hours by night), takes blocks of numbers
 *                    when they run low, and checks every night; --once runs a single cycle and stops
 *   run [--once]     the engine for the offline system: looks at the web app every 30 seconds, follows it, takes over when it is gone,
 *                    saves the offline work every hour and sends it back when the web app returns. Also KH_ONLINE_URL (the web app's
 *                    address) and KH_OFFLINE_DIR (the folder for the hourly file, default ./offline-changes); the second folder is set
 *                    on the administration page. It replaces `follow`, which does only the following.
 *   check            catches up, then compares every record table with the cloud's and copies again what differs
 *   push-file <file> sends a saved file of offline work (offline-changes-*.json) to the web app's database, for the day the PC is dead.
 *                    It reads CLOUD_DATABASE_URL only and never touches a PC database. Run it once per file: a second run changes
 *                    no record again but adds its own lines to the audit trail. What could not go in as it was is written to <file>.to-check.json
 * CLOUD_DATABASE_URL is the web app's database and is only read, except for the blocks of numbers. LOCAL_DATABASE_URL is the PC's own.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { cycle, fullCopy, nightlyCheck, newMemory, numbers, tick, type EngineIO } from "../lib/offline/engine";
import { readChangeFile } from "../lib/offline/file";
import { catchUp } from "../lib/offline/follow";
import { ONLINE_URL } from "../lib/offline/mode";
import { PROBE_EVERY_MS, probeDb, probeWeb } from "../lib/offline/probe";
import { pushChanges, type Clash } from "../lib/offline/push";
import { redact } from "../lib/offline/redact";
import { nextDelayMs } from "../lib/offline/schedule";
import { getState } from "../lib/offline/state";
import { KEYS } from "../lib/offline/switch";
import type { Db } from "../lib/offline/types";
import { connect, isLocalUrl, sameDatabase } from "./connect";
import { split } from "./split-sql";

const fail = (message: string): never => { console.error(message); process.exit(1); };

/** The PC's own database. Anything that is not on this computer is refused before a connection is made. */
function localUrl(): string {
  const url = process.env.LOCAL_DATABASE_URL;
  if (!url) fail("Set LOCAL_DATABASE_URL first.");
  if (!isLocalUrl(url!)) fail("LOCAL_DATABASE_URL must point at a database on this computer.");
  return url!;
}

/** Both addresses, checked: the cloud's must be set and must not be the PC's own database, which the copy would empty. */
function addresses(): { cloudUrl: string; local: string } {
  const local = localUrl();
  const cloudUrl = process.env.CLOUD_DATABASE_URL;
  if (!cloudUrl) fail("Set CLOUD_DATABASE_URL first.");
  if (cloudUrl === local || sameDatabase(cloudUrl!, local)) fail("CLOUD_DATABASE_URL and LOCAL_DATABASE_URL must be different databases.");
  return { cloudUrl: cloudUrl!, local };
}

function open() {
  const { cloudUrl, local } = addresses();
  const cloud = connect(cloudUrl);
  const db = connect(local);
  return { cloud: cloud as Db, local: db as Db, secrets: [cloudUrl, local], end: async () => { await cloud.end(); await db.end(); } };
}

/** One line per event: counts and positions only. An address or a password never reaches the log. */
const line = (what: string) => console.log(`${new Date().toISOString().slice(0, 19)}Z ${what}`);
const why = (e: any, secrets: string[]) => redact(e?.message || String(e), secrets);

async function setup() {
  const db = connect(localUrl());
  try {
    let n = 0;
    for (const file of ["db/schema.sql", "db/offline.sql"]) {
      for (const statement of split(readFileSync(file, "utf8"))) { await db.query(statement); n++; }
    }
    console.log(`Applied ${n} statements to the PC database.`);
  } finally {
    await db.end();
  }
}

async function copy() {
  const { cloud, local, end } = open();
  try {
    await fullCopy(cloud, local, line);
    await numbers(cloud, local, line);
  } finally {
    await end();
  }
}

async function follow() {
  const once = process.argv.includes("--once");
  const { cloud, local, secrets, end } = open();
  let stopping = false;
  let wake = () => {};
  const stop = () => { stopping = true; wake(); };
  process.on("SIGINT", stop);
  process.on("SIGTERM", stop);
  try {
    line(once ? "follow: one cycle" : "follow: started, stop with Ctrl+C");
    while (!stopping) {
      await cycle(cloud, local, line, secrets);
      if (once || stopping) break;
      await new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, nextDelayMs(new Date()));
        wake = () => { clearTimeout(timer); resolve(); };
      });
    }
    if (stopping) line("follow: stopped");
  } finally {
    process.off("SIGINT", stop);
    process.off("SIGTERM", stop);
    await end();
  }
}

async function check() {
  const { cloud, local, secrets, end } = open();
  try {
    try { await catchUp(cloud, local, line); } catch (e) { return fail(`The copy could not catch up before the check: ${why(e, secrets)}`); }
    await nightlyCheck(cloud, local, line);
  } finally {
    await end();
  }
}

/** The engine: looks at the web app every 30 seconds, follows it, takes over when it is gone, saves the offline work and sends it back. */
async function run() {
  const once = process.argv.includes("--once");
  const { cloud, local, secrets, end } = open();
  const webUrl = process.env.KH_ONLINE_URL || ONLINE_URL;
  const every = Number(process.env.KH_PROBE_EVERY_MS) > 0 ? Number(process.env.KH_PROBE_EVERY_MS) : PROBE_EVERY_MS;
  const silent = process.env.KH_OFFLINE_AFTER_MS;
  let stopping = false;
  let wake = () => {};
  const stop = () => { stopping = true; wake(); };
  const nap = (ms: number) => new Promise<void>((resolve) => {
    const timer = setTimeout(resolve, ms);
    wake = () => { clearTimeout(timer); resolve(); };
  });
  const io: EngineIO = {
    cloud, local, webUrl, secrets,
    probeWeb: () => probeWeb(webUrl),
    probeDb: () => probeDb(cloud),
    now: () => new Date(),
    say: line,
    dirs: async () => {
      const second = await getState(local, KEYS.copyDir);
      return [process.env.KH_OFFLINE_DIR || "./offline-changes", ...(second ? [second] : [])];
    },
    wait: nap,
    offlineAfterMs: silent !== undefined && silent !== "" && Number(silent) >= 0 ? Number(silent) : undefined, // tests only
  };
  const mem = newMemory();
  process.on("SIGINT", stop);
  process.on("SIGTERM", stop);
  try {
    line(once ? "run: one look" : "run: started, stop with Ctrl+C");
    while (!stopping) {
      try { await tick(io, mem); } catch (e) { line(`run: a look failed, will look again (${why(e, secrets)})`); }
      if (once || stopping) break;
      await nap(every);
    }
    if (stopping) line("run: stopped");
  } finally {
    process.off("SIGINT", stop);
    process.off("SIGTERM", stop);
    await end();
  }
}

/** For the day the PC is dead: sends a saved file of offline work to the web app's database. */
async function pushFile() {
  const path = process.argv[3];
  if (!path) fail("Give the file: push-file <file>");
  const cloudUrl = process.env.CLOUD_DATABASE_URL;
  if (!cloudUrl) fail("Set CLOUD_DATABASE_URL first.");
  const set = await readChangeFile(path!);
  const cloud = connect(cloudUrl!);
  const clashes: Clash[] = [];
  try {
    const done = await pushChanges(cloud as Db, set, { review: async (items) => { clashes.push(...items); } });
    console.log(`applied ${done.applied}, already there ${done.same}, to check ${clashes.length}`);
    if (clashes.length) {
      writeFileSync(`${path}.to-check.json`, JSON.stringify(clashes, null, 2), { mode: 0o600 });
      console.log(`The ${clashes.length} changes to check are in ${path}.to-check.json`);
    }
  } finally {
    await cloud.end();
  }
}

const tasks: Record<string, () => Promise<void>> = { setup, copy, follow, check, run, "push-file": pushFile };
const [cmd = ""] = process.argv.slice(2);
if (!tasks[cmd]) fail("Use one of: " + Object.keys(tasks).join(", "));
tasks[cmd]().catch((e) => fail(redact(e?.message || String(e), [process.env.CLOUD_DATABASE_URL || "", process.env.LOCAL_DATABASE_URL || ""])));
