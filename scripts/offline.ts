/**
 * The offline hospital PC's commands. Run with `npx tsx scripts/offline.ts <command>`.
 *   setup            applies the schema and the PC's own tables to LOCAL_DATABASE_URL
 *   copy             copies the whole cloud database onto the PC, then takes blocks of numbers
 *   follow [--once]  keeps copying what changed (every 15 minutes by day, every 2 hours by night), takes blocks of numbers
 *                    when they run low, and checks every night; --once runs a single cycle and stops
 *   check            catches up, then compares every record table with the cloud's and copies again what differs
 *   push-file <file> sends a saved file of offline work (offline-changes-*.json) to the web app's database, for the day the PC is dead.
 *                    It reads CLOUD_DATABASE_URL only and never touches a PC database. Run it once per file: a second run changes
 *                    no record again but adds its own lines to the audit trail. What could not go in as it was is written to <file>.to-check.json
 * CLOUD_DATABASE_URL is the web app's database and is only read, except for the blocks of numbers. LOCAL_DATABASE_URL is the PC's own.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { copyAll } from "../lib/offline/copy";
import { checkTables } from "../lib/offline/check";
import { readChangeFile } from "../lib/offline/file";
import { catchUp } from "../lib/offline/follow";
import { pushChanges, type Clash } from "../lib/offline/push";
import { redact } from "../lib/offline/redact";
import { reserveIfNeeded } from "../lib/offline/reserve";
import { checkDue, nextDelayMs } from "../lib/offline/schedule";
import { getState, setState } from "../lib/offline/state";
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

const fullCopy = async (cloud: Db, local: Db) => {
  const c = await copyAll(cloud, local);
  line(`copy: ${c.tables} tables, ${c.rows} rows, cloud position ${c.pos}`);
};

async function numbers(cloud: Db, local: Db) {
  for (const b of await reserveIfNeeded(cloud, local)) line(`numbers: ${b.seq} from ${b.first} to ${b.last}`);
}

async function nightlyCheck(cloud: Db, local: Db) {
  const again = await checkTables(cloud, local);
  await setState(local, "checked_at", new Date().toISOString());
  line(again.length ? `check: copied again ${again.join(", ")}` : "check: nothing differs");
}

async function copy() {
  const { cloud, local, end } = open();
  try {
    await fullCopy(cloud, local);
    await numbers(cloud, local);
  } finally {
    await end();
  }
}

/** One cycle. A step that fails is logged and the next steps still get their turn, except that a cloud that cannot be read ends the cycle. */
async function cycle(cloud: Db, local: Db, secrets: string[]) {
  try { await catchUp(cloud, local, line); } catch (e) { return line(`follow: could not copy, will try again later (${why(e, secrets)})`); }
  try { await numbers(cloud, local); } catch (e) { line(`numbers: could not take a block (${why(e, secrets)})`); }
  try {
    const last = await getState(local, "checked_at");
    if (checkDue(new Date(), last ? new Date(last) : null)) await nightlyCheck(cloud, local);
  } catch (e) { line(`check: could not run (${why(e, secrets)})`); }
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
      await cycle(cloud, local, secrets);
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
    await nightlyCheck(cloud, local);
  } finally {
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

const tasks: Record<string, () => Promise<void>> = { setup, copy, follow, check, "push-file": pushFile };
const [cmd = ""] = process.argv.slice(2);
if (!tasks[cmd]) fail("Use one of: " + Object.keys(tasks).join(", "));
tasks[cmd]().catch((e) => fail(redact(e?.message || String(e), [process.env.CLOUD_DATABASE_URL || "", process.env.LOCAL_DATABASE_URL || ""])));
