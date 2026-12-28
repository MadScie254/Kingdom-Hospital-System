import type { Statement } from "../server/restore-plan";
import { buildChangeSet, type ChangeSet } from "./changes";
import { checkTables } from "./check";
import { copyAll } from "./copy";
import { FILE_EVERY_MS, writeChangeFile } from "./file";
import { catchUp } from "./follow";
import type { PcMode } from "./guard";
import { decide, OFFLINE_AFTER_MS, RETURN_RETRY_MS, unreachable } from "./probe";
import { pushChanges } from "./push";
import { redact } from "./redact";
import { reserveIfNeeded } from "./reserve";
import { localSink } from "./review";
import { checkDue, nextDelayMs } from "./schedule";
import { getState, isModeChanged, setState, setStateStatement } from "./state";
import { finishStatements, KEYS, resumeOffline, startReturn, takeOver } from "./switch";
import type { Db } from "./types";

type Say = (line: string) => void;

/** Everything the engine touches, so a test can give it a clock, a web app and a cloud of its own. */
export type EngineIO = {
  cloud: Db;
  local: Db;
  webUrl: string;
  probeWeb: () => Promise<boolean>;
  probeDb: () => Promise<boolean | null>;
  now: () => Date;
  say: Say;
  /** The folders the hourly file goes to. */
  dirs: () => Promise<string[]>;
  wait: (ms: number) => Promise<void>;
  /** Tests only: records in one batch sent to the cloud. */
  batchSize?: number;
  /** Tests only: how long the web app may be silent before the PC takes over. */
  offlineAfterMs?: number;
  /** Addresses and passwords to take out of anything said or stored. */
  secrets?: string[];
};

/** What the engine remembers between looks. It is not kept across a restart: the database holds everything that must survive one. */
export type Memory = { downSince: number | null; okRun: number; nextCycleAt: number; returnRetryAt: number };
export const newMemory = (): Memory => ({ downSince: null, okRun: 0, nextCycleAt: 0, returnRetryAt: 0 });

/** The app keeps the mode for 5 seconds; after this long every request already sees "returning" and refuses new work. */
export const DRAIN_MS = 6_000;
const ROUNDS = 3;

const why = (e: unknown, secrets: readonly string[]) => redact((e as { message?: string } | null)?.message || String(e), secrets);

// ------------------------------------------------------------------ following: the plan 1 steps, moved here from scripts/offline.ts

export async function fullCopy(cloud: Db, local: Db, say: Say) {
  const c = await copyAll(cloud, local);
  say(`copy: ${c.tables} tables, ${c.rows} rows, cloud position ${c.pos}`);
}

export async function numbers(cloud: Db, local: Db, say: Say) {
  for (const b of await reserveIfNeeded(cloud, local)) say(`numbers: ${b.seq} from ${b.first} to ${b.last}`);
}

export async function nightlyCheck(cloud: Db, local: Db, say: Say, now: Date = new Date()) {
  const again = await checkTables(cloud, local);
  await setState(local, "checked_at", now.toISOString());
  say(again.length ? `check: copied again ${again.join(", ")}` : "check: nothing differs");
}

/**
 * One cycle. A step that fails is logged and the next steps still get their turn, except that a cloud that cannot be read ends the cycle.
 * True when the copy step worked, false when it failed because the cloud could not be reached, null for any other failure and when the mode
 * changed under it (the PC took over: it says so and stops, which is not a failure).
 */
export async function cycle(cloud: Db, local: Db, say: Say, secrets: readonly string[], now: () => Date = () => new Date()): Promise<boolean | null> {
  const stopped = (e: unknown) => {
    if (!isModeChanged(e)) return false;
    say("follow: the PC is not following now");
    return true;
  };
  try {
    await catchUp(cloud, local, say);
  } catch (e) {
    if (stopped(e)) return null;
    say(`follow: could not copy, will try again later (${why(e, secrets)})`);
    return unreachable(e) ? false : null;
  }
  try { await numbers(cloud, local, say); } catch (e) {
    if (stopped(e)) return null;
    say(`numbers: could not take a block (${why(e, secrets)})`);
  }
  try {
    const last = await getState(local, "checked_at");
    if (checkDue(now(), last ? new Date(last) : null)) await nightlyCheck(cloud, local, say, now());
  } catch (e) {
    if (stopped(e)) return null;
    say(`check: could not run (${why(e, secrets)})`);
  }
  return true;
}

// ------------------------------------------------------------------ the hourly file

async function fileDue(io: EngineIO): Promise<boolean> {
  const last = Date.parse((await getState(io.local, KEYS.fileAt)) ?? "");
  if (Number.isNaN(last)) return true;
  const since = Date.parse((await getState(io.local, KEYS.since)) ?? "");
  if (!Number.isNaN(since) && last < since) return true; // the last file is from an earlier outage
  return io.now().getTime() - last >= FILE_EVERY_MS;
}

/** Saves the offline work so far in every folder and says how it went on the administration page. */
async function saveFile(io: EngineIO): Promise<void> {
  const secrets = io.secrets ?? [];
  const at = io.now();
  try {
    const done = await writeChangeFile(await buildChangeSet(io.local, at), await io.dirs(), at);
    const n = done.ok.length + done.failed.length;
    await setState(io.local, KEYS.fileAt, at.toISOString());
    await setState(io.local, KEYS.fileStatus, !done.failed.length ? `saved in ${n} folder${n === 1 ? "" : "s"}` : done.ok.length ? `saved in ${done.ok.length} of ${n} folders` : "not saved");
    if (done.failed.length) {
      const text = `The file of the offline work could not be saved in ${done.failed.map((f) => f.dir).join(", ")}: ${redact(done.failed[0].message, secrets)}`;
      await setState(io.local, KEYS.error, text);
      io.say(`file: ${text}`);
    } else {
      await io.local.query(`delete from offline_state where key = $1`, [KEYS.error]);
      io.say(`file: saved in ${n} folder${n === 1 ? "" : "s"}`);
    }
  } catch (e) {
    const text = `The file of the offline work could not be made: ${why(e, secrets)}`;
    try { await setState(io.local, KEYS.error, text); } catch { /* the local database is down as well */ }
    io.say(`file: ${text}`);
  }
}

// ------------------------------------------------------------------ one look

/**
 * One look at the PC, every 30 seconds. It reads the mode from the PC's own database, never from the app's cache. While following it looks at
 * the web app and runs a cycle when one is due; it asks the cloud database nothing else unless the web app or a cycle has just failed. While
 * offline it saves the hourly file and, after an outage nobody started by hand, looks for the web app and the database to come back. While
 * returning (also after a restart) it finishes the return.
 */
export async function tick(io: EngineIO, mem: Memory): Promise<void> {
  const raw = await getState(io.local, KEYS.mode);
  const mode: PcMode = raw === "offline" || raw === "returning" ? raw : "following";
  if (mode === "returning") return void (await returnToOnline(io, mem));
  if (mode === "offline") return offlineLook(io, mem);
  return followingLook(io, mem);
}

async function followingLook(io: EngineIO, mem: Memory): Promise<void> {
  const secrets = io.secrets ?? [];
  const web = await io.probeWeb();
  let db: boolean | null = null;
  let cycled = false;
  if (io.now().getTime() >= mem.nextCycleAt) {
    db = await cycle(io.cloud, io.local, io.say, secrets, io.now);
    cycled = true;
    mem.nextCycleAt = io.now().getTime() + nextDelayMs(io.now());
  }
  // A web app that answers while the database is thought down: ask the database itself. A silent web app already counts as down.
  if (!cycled && web && mem.downSince !== null) db = await io.probeDb();
  const d = decide({ mode: "following", reason: "auto", now: io.now().getTime(), downSince: mem.downSince, okRun: mem.okRun, web, db, offlineAfterMs: io.offlineAfterMs });
  mem.downSince = d.downSince;
  mem.okRun = d.okRun;
  if (d.action !== "takeover") return;
  try {
    await takeOver(io.local, "auto", io.now());
  } catch (e) {
    io.say(`offline: could not take over (${why(e, secrets)})`);
    return;
  }
  mem.downSince = null;
  mem.okRun = 0;
  mem.returnRetryAt = 0;
  io.say(`offline: the web app at ${io.webUrl} has not answered for ${Math.round((io.offlineAfterMs ?? OFFLINE_AFTER_MS) / 1000)} seconds; the PC is taking over`);
  await saveFile(io);
}

async function offlineLook(io: EngineIO, mem: Memory): Promise<void> {
  if (await fileDue(io)) await saveFile(io);
  // only an outage the PC started itself ends by itself; anything else, or a reason that cannot be read, waits for an administrator
  if ((await getState(io.local, KEYS.reason)) !== "auto") return void (mem.okRun = 0);
  const web = await io.probeWeb();
  const db = web ? await io.probeDb() : null;
  const t = io.now().getTime();
  const d = decide({ mode: "offline", reason: "auto", now: t, downSince: null, okRun: mem.okRun, web, db });
  mem.downSince = null;
  mem.okRun = d.okRun;
  if (d.action !== "return" || t < mem.returnRetryAt) return;
  if (!(await startReturn(io.local))) return;
  io.say("return: the web app is back; sending the offline work");
  await returnToOnline(io, mem);
}

// ------------------------------------------------------------------ the return

type Counts = { done: number; applied: number; same: number };

/** The counts of a return in progress. `done` is what earlier rounds applied: the same records come back as "already there" in a later round. */
const readCounts = (text: string | null): Counts => {
  try {
    const c = JSON.parse(text ?? "null");
    if (c && [c.done, c.applied, c.same].every((n) => Number.isSafeInteger(n) && n >= 0)) return c as Counts;
  } catch { /* unreadable counts start from nothing */ }
  return { done: 0, applied: 0, same: 0 };
};

/** Sends one round: it carries on from the batch marked last when the set is the one that was being sent, otherwise it starts again. */
async function sendRound(io: EngineIO, set: ChangeSet): Promise<void> {
  const head = `${set.head}:${set.logHead}`;
  const stored = readCounts(await getState(io.local, KEYS.pushCounts));
  const resuming = (await getState(io.local, KEYS.pushHead)) === head;
  const base: Counts = resuming ? stored : { done: stored.done + stored.applied, applied: 0, same: 0 };
  const resume = resuming ? Math.max(0, Number(await getState(io.local, KEYS.pushNext)) || 0) : 0;
  await pushChanges(io.cloud, set, localSink(io.local), {
    batchSize: io.batchSize,
    resume,
    mark: async (next, sofar) => {
      const rows: Statement[] = [
        setStateStatement(KEYS.pushNext, String(next)),
        setStateStatement(KEYS.pushHead, head),
        setStateStatement(KEYS.pushCounts, JSON.stringify({ done: base.done, applied: base.applied + sofar.applied, same: base.same + sofar.same })),
      ];
      await io.local.transaction(rows.map((s) => io.local.query(s.text, s.params)));
    },
  });
}

/** Stops the closing copy, and rolls it back, if the PC took a record change after the set was read: the copy would write over it. */
const headGuard = (head: number): Statement => ({
  text: `do $$ begin
    if (select coalesce(max(chain_pos), 0) from audit_changes) <> ${Number(head)} then
      raise exception 'The PC took new work while it was sending.' using errcode = 'KH002';
    end if;
  end $$`,
  params: [],
});

/**
 * Sends everything the PC did offline to the web app, then copies the web app down once more and goes back to following. It waits first so every
 * request in flight has finished, then goes round up to three times: read the work, save a last file, send it; if the PC took more record
 * changes while it was sending, go round again. Audit lines that only record a read do not count: no record changes with them. A failure
 * anywhere puts the PC back to offline, so it takes work again, and says why on the administration page.
 */
export async function returnToOnline(io: EngineIO, mem: Memory): Promise<"done" | "failed"> {
  const secrets = io.secrets ?? [];
  try {
    await io.wait(DRAIN_MS);
    for (let round = 1; round <= ROUNDS; round++) {
      const set = await buildChangeSet(io.local, io.now());
      io.say(`return: round ${round}, ${set.records.length} records`);
      try { await writeChangeFile(set, await io.dirs(), io.now()); } catch (e) { io.say(`return: the last file could not be saved (${why(e, secrets)})`); }
      await sendRound(io, set);
      const [{ pos }] = await io.local.query(`select coalesce(max(chain_pos), 0)::text as pos from audit_changes`);
      if (Number(pos) !== set.head) {
        io.say("return: the PC took more work while sending, going round again");
        continue;
      }
      const counts = readCounts(await getState(io.local, KEYS.pushCounts));
      const since = (await getState(io.local, KEYS.since)) ?? new Date(0).toISOString();
      const [{ n }] = await io.local.query(`select count(*)::int as n from offline_review where created_at >= $1::timestamptz`, [since]);
      const summary = { applied: counts.done + counts.applied, same: Math.max(0, counts.same - counts.done), toCheck: n as number };
      await copyAll(io.cloud, io.local, { expect: "returning", after: [headGuard(set.head), ...finishStatements(summary, io.now())] });
      mem.downSince = null;
      mem.okRun = 0;
      mem.returnRetryAt = 0;
      mem.nextCycleAt = io.now().getTime() + nextDelayMs(io.now());
      io.say(`return: done, ${summary.applied} changes sent, ${summary.same} already there, ${summary.toCheck} to check`);
      return "done";
    }
    throw new Error("The PC kept taking work while it was sending.");
  } catch (e) {
    const again = (await getState(io.local, KEYS.reason).catch(() => null)) === "auto";
    const text = `Sending the offline work failed: ${why(e, secrets)}. ${again ? `The PC works offline and will try again in ${RETURN_RETRY_MS / 60_000} minutes.` : "The PC works offline. Press Send offline work and go back online to try again."}`;
    try {
      await resumeOffline(io.local);
      await setState(io.local, KEYS.returnError, text);
    } catch { /* the local database is down as well: a restart finds the mode as it is */ }
    mem.returnRetryAt = io.now().getTime() + RETURN_RETRY_MS;
    io.say(`return: ${text}`);
    return "failed";
  }
}
