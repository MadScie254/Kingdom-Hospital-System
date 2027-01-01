import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { finishOffline } from "../lib/offline/admin";
import { buildChangeSet, type ChangeSet } from "../lib/offline/changes";
import { checkTables } from "../lib/offline/check";
import { copyAll } from "../lib/offline/copy";
import { cycle, DRAIN_MS, newMemory, returnToOnline, tick, type EngineIO } from "../lib/offline/engine";
import { FILE_EVERY_MS, readChangeFile, writeChangeFile } from "../lib/offline/file";
import { PROBE_EVERY_MS, probeDb, RETURN_RETRY_MS } from "../lib/offline/probe";
import { getState } from "../lib/offline/state";
import { KEYS, startReturn, takeOver } from "../lib/offline/switch";
import type { Db } from "../lib/offline/types";
import { pgConnect, type PgSql } from "../lib/server/db-pg";
import { CLOUD, holdDb, PC, reset } from "./helpers/offline-db";

const skip = !(CLOUD && PC);
let cloud: PgSql;
let pc: PgSql;
const releases: (() => Promise<void>)[] = [];
const dirs: string[] = [];
before(async () => {
  if (skip) return;
  releases.push(await holdDb(CLOUD!)); // CLOUD first, always
  releases.push(await holdDb(PC!));
  cloud = pgConnect(CLOUD!);
  pc = pgConnect(PC!);
});
after(async () => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
  if (skip) return;
  await cloud.end();
  await pc.end();
  for (const release of releases.reverse()) await release();
});

const folder = () => { const d = mkdtempSync(join(tmpdir(), "kh-offline-")); dirs.push(d); return d; };
const set = (n = 0): ChangeSet => ({
  format: "kh-offline-changes/1", pc: "test-pc", since: "2026-12-28T08:00:00.000Z", takeoverPos: 0, head: n, logHead: 0, at: "2026-12-28T11:05:00.000Z",
  records: [], skipped: [], trail: { log: [], changes: [] },
});
const at = (hhmm: string) => new Date(`2026-12-28T${hhmm}:00Z`);

test("the hourly file is every hour", () => {
  assert.equal(FILE_EVERY_MS, 3_600_000);
});

test("the file is saved in every folder, named by the Nairobi time, and is the same in each", async () => {
  const [a, b] = [folder(), join(folder(), "second", "deeper")]; // the second folder does not exist yet
  const done = await writeChangeFile(set(5), [a, b], at("11:05"));
  assert.deepEqual(done.ok, [a, b]);
  assert.deepEqual(done.failed, []);
  assert.deepEqual(readdirSync(a), ["offline-changes-20261228-1405.json"]);
  assert.equal(readFileSync(join(a, "offline-changes-20261228-1405.json"), "utf8"), readFileSync(join(b, "offline-changes-20261228-1405.json"), "utf8"));
  assert.deepEqual(await readChangeFile(join(a, "offline-changes-20261228-1405.json")), set(5));
});

test("only the newest three files stay, and nothing else in the folder is touched", async () => {
  const [a, b] = [folder(), folder()];
  writeFileSync(join(a, "notes.txt"), "keep me");
  for (const [i, t] of ["08:00", "09:00", "10:00", "11:00", "12:00"].entries()) await writeChangeFile(set(i), [a, b], at(t));
  for (const d of [a, b]) {
    const files = readdirSync(d).filter((f) => f.startsWith("offline-changes-"));
    assert.deepEqual(files, ["offline-changes-20261228-1300.json", "offline-changes-20261228-1400.json", "offline-changes-20261228-1500.json"]); // 10:00, 11:00 and 12:00 UTC
  }
  assert.equal(readFileSync(join(a, "notes.txt"), "utf8"), "keep me");
  assert.equal(readdirSync(a).some((f) => f.endsWith(".tmp")), false); // no half-written file is left behind
});

test("a folder that cannot be written is reported and the other one is still written", async () => {
  const good = folder();
  const blocker = join(folder(), "a-file");
  writeFileSync(blocker, "not a folder");
  const bad = join(blocker, "inside");
  const done = await writeChangeFile(set(), [bad, good], at("11:05"));
  assert.deepEqual(done.ok, [good]);
  assert.equal(done.failed.length, 1);
  assert.equal(done.failed[0].dir, bad);
  assert.ok(done.failed[0].message.length > 0);
  assert.equal(readdirSync(good).length, 1);
});

test("a file that is not an offline changes file is refused", async () => {
  const d = folder();
  writeFileSync(join(d, "other.json"), JSON.stringify({ ...set(), format: "something-else/9" }));
  await assert.rejects(readChangeFile(join(d, "other.json")), /not an offline changes file/i);
  writeFileSync(join(d, "broken.json"), "{ not json");
  await assert.rejects(readChangeFile(join(d, "broken.json")), /not an offline changes file/i);
  await assert.rejects(readChangeFile(join(d, "missing.json")));
});

test("push-file sends a file by hand, reads only the cloud's address and can be run twice", { skip }, async () => {
  await reset(cloud, ["db/schema.sql"]);
  await reset(pc, ["db/schema.sql", "db/offline.sql"]);
  await takeOver(pc, "auto");
  await pc.transaction([
    pc.query(`select set_config('app.actor', 'ann@x.c', true)`),
    pc.query(`insert into patients (data) values ('{"name":"Amina"}'::jsonb)`),
  ]);
  const d = folder();
  const done = await writeChangeFile(await buildChangeSet(pc), [d], at("11:05"));
  assert.deepEqual(done.failed, []);
  const file = join(d, "offline-changes-20261228-1405.json");
  const run = () => spawnSync("npx", ["tsx", "scripts/offline.ts", "push-file", file], {
    encoding: "utf8", env: { ...process.env, CLOUD_DATABASE_URL: CLOUD!, LOCAL_DATABASE_URL: "" },
  });
  const first = run();
  assert.equal(first.status, 0, first.stderr);
  assert.match(first.stdout, /applied 1, already there 0, to check 0/);
  assert.equal((await cloud.query(`select count(*)::int as n from patients`))[0].n, 1);
  const second = run();
  assert.equal(second.status, 0, second.stderr);
  assert.match(second.stdout, /applied 0, already there 1, to check 0/);
  assert.equal((await cloud.query(`select count(*)::int as n from patients`))[0].n, 1);
  assert.doesNotMatch(first.stdout + first.stderr, /postgresql:\/\//); // the address is never printed
});

test("push-file refuses a file that is not an offline changes file, and a missing address", () => {
  const d = folder();
  writeFileSync(join(d, "x.json"), JSON.stringify({ hello: 1 }));
  const bad = spawnSync("npx", ["tsx", "scripts/offline.ts", "push-file", join(d, "x.json")], { encoding: "utf8", env: { ...process.env, CLOUD_DATABASE_URL: "postgresql://nobody@localhost:1/none" } });
  assert.notEqual(bad.status, 0);
  assert.match(bad.stderr, /not an offline changes file/i);
  const none = spawnSync("npx", ["tsx", "scripts/offline.ts", "push-file", join(d, "x.json")], { encoding: "utf8", env: { ...process.env, CLOUD_DATABASE_URL: "" } });
  assert.notEqual(none.status, 0);
  assert.match(none.stderr, /CLOUD_DATABASE_URL/);
});

// ---------------------------------------------------------------- the engine

const T0 = Date.parse("2026-12-28T10:00:00Z"); // 13:00 in Nairobi
const fresh = async () => {
  await reset(cloud, ["db/schema.sql"]);
  await reset(pc, ["db/schema.sql", "db/offline.sql"]);
};
/** Both sides hold the same records and the PC has made its first copy. */
const synced = async (...rows: [string, Record<string, unknown>][]) => {
  await fresh();
  for (const [table, data] of rows) await cloud.query(`insert into ${table} (data) values ($1::jsonb)`, [JSON.stringify(data)]);
  await copyAll(cloud, pc);
};
/** One audited write on the PC, made the way the app makes it: the actor is set first, in the same transaction. */
const work = (actor: string, text: string, params: unknown[] = []) =>
  pc.transaction([pc.query(`select set_config('app.actor', $1, true)`, [actor]), pc.query(text, params)]);
const addPatient = (name: string) => work("ann@x.c", `insert into patients (data) values ($1::jsonb)`, [JSON.stringify({ name, mrn: `M-${name}` })]);
const names = async () => (await cloud.query(`select data->>'name' as n from patients order by id`)).map((r) => r.n);
const count = async (db: PgSql, table: string) => (await db.query(`select count(*)::int as n from ${table}`))[0].n as number;

/** A PC with a fake clock, fake looks at the web app and the database, and a wait that returns at once. */
const rig = (over: Partial<EngineIO> = {}) => {
  const clock = { t: T0 };
  const probes: { web: boolean; db: boolean | null } = { web: true, db: true };
  const said: string[] = [];
  const waits: number[] = [];
  const dir = folder();
  const io: EngineIO = {
    cloud, local: pc, webUrl: "https://web.example",
    probeWeb: async () => probes.web,
    probeDb: async () => probes.db,
    now: () => new Date(clock.t),
    say: (l) => { said.push(l); },
    dirs: async () => [dir],
    wait: async (ms) => { waits.push(ms); },
    secrets: [CLOUD!],
    ...over,
  };
  return { io, clock, probes, said, waits, dir, mem: newMemory() };
};
type Rig = ReturnType<typeof rig>;
const tickAt = (r: Rig, seconds: number) => { r.clock.t = T0 + seconds * 1000; return tick(r.io, r.mem); };
const step = (r: Rig) => { r.clock.t += PROBE_EVERY_MS; return tick(r.io, r.mem); };
const counting = (db: PgSql) => {
  let n = 0;
  const wrapped = { query: (text: string, params?: unknown[]) => { n++; return db.query(text, params); }, transaction: (q: any[]) => { n++; return db.transaction(q); } } as unknown as Db;
  return { db: wrapped, count: () => n };
};

test("a healthy PC does not wake the database", { skip }, async () => {
  await synced();
  const seen = counting(cloud);
  const r = rig({ cloud: seen.db, probeDb: () => probeDb(seen.db) }); // the real look at the database, on a cloud that counts
  r.mem.nextCycleAt = T0 + 10 * 3_600_000;
  for (let i = 0; i < 10; i++) await step(r);
  assert.equal(seen.count(), 0);
  assert.equal(await getState(pc, "mode"), "following");
});

test("a due cycle copies what the web app changed, and the next one is a quarter of an hour away by day", { skip }, async () => {
  await synced(["patients", { name: "Ann", mrn: "M-Ann" }]);
  await cloud.query(`insert into patients (data) values ('{"name":"Bea","mrn":"M-Bea"}'::jsonb)`);
  const r = rig();
  await tickAt(r, 0);
  assert.equal(await count(pc, "patients"), 2);
  assert.equal(r.mem.nextCycleAt, T0 + 15 * 60_000);
});

test("it takes over after two minutes, not before, and saves a file at once; an answer starts the count again", { skip }, async () => {
  await synced();
  const r = rig();
  r.mem.nextCycleAt = Infinity;
  r.probes.web = false;
  for (const s of [0, 30, 60, 90]) { await tickAt(r, s); assert.equal(await getState(pc, "mode"), "following", `at ${s} s`); }
  await tickAt(r, 120);
  assert.equal(await getState(pc, "mode"), "offline");
  assert.equal(await getState(pc, KEYS.reason), "auto");
  assert.equal(readdirSync(r.dir).filter((f) => f.startsWith("offline-changes-")).length, 1);
  assert.match(await getState(pc, KEYS.fileStatus) ?? "", /saved in 1 folder/);

  await fresh(); await copyAll(cloud, pc);
  const q = rig();
  q.mem.nextCycleAt = Infinity;
  q.probes.web = false;
  await tickAt(q, 0); await tickAt(q, 30);
  q.probes.web = true; await tickAt(q, 60); // the web app answered: the count starts again
  q.probes.web = false;
  for (const s of [90, 120, 150, 180]) { await tickAt(q, s); assert.equal(await getState(pc, "mode"), "following", `at ${s} s`); }
  await tickAt(q, 210);
  assert.equal(await getState(pc, "mode"), "offline");
});

test("a copy that cannot reach the database counts as down, any other failure does not", { skip }, async () => {
  await synced();
  const broken = (code: string) => {
    const fail = () => Promise.reject(Object.assign(new Error("boom"), { code }));
    return { query: fail, transaction: fail } as unknown as Db;
  };
  const r = rig({ cloud: broken("ECONNREFUSED") });
  await tickAt(r, 0);
  assert.notEqual(r.mem.downSince, null);
  let asked = 0;
  r.io.probeDb = async () => { asked++; return false; };
  r.mem.nextCycleAt = Infinity;
  await tickAt(r, 30);
  assert.equal(asked, 1); // while it is thought down, the database is asked at each look
  const other = rig({ cloud: broken("42501") });
  await tickAt(other, 0);
  assert.equal(other.mem.downSince, null); // a refused statement is not an outage
});

test("a cycle on a PC that is not following says so and stops", { skip }, async () => {
  await synced();
  await takeOver(pc, "manual", new Date(T0));
  const said: string[] = [];
  assert.equal(await cycle(cloud, pc, (l) => said.push(l), [], () => new Date(T0)), null);
  assert.deepEqual(said, ["follow: the PC is not following now"]);
});

test("work offline, then send it back: the whole story", { skip }, async () => {
  await synced(["patients", { name: "Ann", phone: "1", mrn: "M-1" }], ["visits", { patientId: "1", status: "Open" }]);
  await takeOver(pc, "auto", new Date(T0));
  await work("ann@x.c", `insert into patients (data) values ('{"name":"Zed","mrn":"M-PC-1"}'::jsonb)`);
  await work("ann@x.c", `update patients set data = data || '{"name":"Anna"}'::jsonb where id = 1`);
  await work("ann@x.c", `delete from visits where id = 1`);
  await work("bo@x.c", `insert into admissions (data) values ('{"patientId":"2","bedId":"7","status":"Admitted"}'::jsonb)`);
  await work("bo@x.c", `insert into attendance (data) values ('{"personId":"p1","inAt":"2026-12-28T10:05:00.000Z"}'::jsonb)`);
  // meanwhile in the web app: a phone number changed, and someone else took bed 7
  await cloud.query(`update patients set data = data || '{"phone":"2"}'::jsonb where id = 1`);
  await cloud.query(`insert into admissions (data) values ('{"patientId":"9","bedId":"7","status":"Admitted"}'::jsonb)`);
  const r = rig();
  await step(r);
  assert.equal(await getState(pc, "mode"), "offline"); // one good look is not enough
  assert.equal(r.mem.okRun, 1);
  assert.equal(readdirSync(r.dir).filter((f) => f.startsWith("offline-changes-")).length, 1); // the hourly file, made on the first look
  await step(r);
  assert.equal(await getState(pc, "mode"), "following");
  assert.equal(r.waits[0], DRAIN_MS);
  const patients = await cloud.query(`select id::int as id, data from patients order by id`);
  assert.equal(patients.length, 2);
  assert.deepEqual(patients[0].data, { name: "Anna", phone: "2", mrn: "M-1" }); // both changes kept
  assert.ok(patients[1].id >= 1_000_000_000);
  assert.equal(patients[1].data.name, "Zed");
  assert.equal(await count(cloud, "visits"), 0);
  assert.equal(await count(cloud, "attendance"), 1);
  assert.deepEqual((await cloud.query(`select data->>'patientId' as p from admissions`)).map((x) => x.p), ["9"]);
  assert.deepEqual(await pc.query(`select kind, collection from offline_review`), [{ kind: "rejected", collection: "admissions" }]);
  assert.deepEqual(await checkTables(cloud, pc), []);
  assert.ok(await getState(pc, KEYS.returnedAt));
  const last = JSON.parse((await getState(pc, KEYS.lastReturn))!);
  assert.deepEqual([last.applied, last.same, last.toCheck], [4, 0, 1]);
  assert.equal(await getState(pc, KEYS.reason), null);
  assert.equal(await getState(pc, KEYS.returnError), null);
});

test("a late write is not lost: it is seen after the first round and sent in a second", { skip }, async () => {
  await synced(["patients", { name: "Ann", mrn: "M-Ann" }]);
  await takeOver(pc, "auto", new Date(T0));
  await addPatient("A");
  let waited = 0;
  let batches = 0;
  const hooked = {
    query: (text: string, params?: unknown[]) => cloud.query(text, params),
    transaction: async (queries: any[]) => { const done = await cloud.transaction(queries); if (++batches === 1) await addPatient("C"); return done; },
  } as unknown as Db;
  const r = rig({ cloud: hooked, wait: async () => { if (!waited++) await addPatient("B"); } });
  await startReturn(pc);
  assert.equal(await returnToOnline(r.io, r.mem), "done");
  assert.deepEqual(await names(), ["Ann", "A", "B", "C"]);
  assert.equal(await count(pc, "offline_review"), 0);
  assert.equal(r.said.filter((l) => /^return: round \d/.test(l)).length, 2);
  assert.equal(await getState(pc, "mode"), "following");
  const last = JSON.parse((await getState(pc, KEYS.lastReturn))!);
  assert.deepEqual([last.applied, last.same], [3, 0]); // three records went in; the two the second round found already there are not counted twice
});

test("if the PC took work while the closing copy was read, the copy is not applied and the work goes next time", { skip }, async () => {
  await synced();
  await takeOver(pc, "auto", new Date(T0));
  await addPatient("A");
  let late = false;
  const hooked = {
    query: (text: string, params?: unknown[]) =>
      !late && /coalesce\(max\(chain_pos\), 0\)::text as pos from audit_changes/.test(text)
        ? { then: (res: any, rej: any) => { late = true; return addPatient("B").then(() => cloud.query(text, params)).then(res, rej); } }
        : cloud.query(text, params),
    transaction: (queries: any[]) => cloud.transaction(queries),
  } as unknown as Db;
  const r = rig({ cloud: hooked });
  await startReturn(pc);
  assert.equal(await returnToOnline(r.io, r.mem), "failed");
  assert.equal(await getState(pc, "mode"), "offline");
  assert.equal(await count(pc, "patients"), 2); // B is still on the PC
  assert.match((await getState(pc, KEYS.returnError))!, /took new work/);
  await startReturn(pc);
  assert.equal(await returnToOnline(r.io, r.mem), "done");
  assert.deepEqual(await names(), ["A", "B"]);
});

test("a cloud that fails half way: the work stays, the retry waits, carries on and counts nothing twice", { skip }, async () => {
  await synced();
  await takeOver(pc, "auto", new Date(T0));
  for (const n of ["A", "B", "C"]) await addPatient(n);
  const address = "postgresql://kingdom:hunter2@ep-secret-host.neon.tech/db";
  let calls = 0;
  let healed = false;
  const flaky = {
    query: (text: string, params?: unknown[]) => cloud.query(text, params),
    transaction: async (queries: any[]) => { if (++calls === 2 && !healed) throw new Error(`fetch failed: ${address}`); return cloud.transaction(queries); },
  } as unknown as Db;
  const r = rig({ cloud: flaky, batchSize: 1, secrets: [address] });
  await startReturn(pc);
  assert.equal(await returnToOnline(r.io, r.mem), "failed");
  assert.equal(await getState(pc, "mode"), "offline");
  assert.equal(await getState(pc, KEYS.pushNext), "1");
  const err = (await getState(pc, KEYS.returnError))!;
  assert.match(err, /Sending the offline work failed/);
  assert.doesNotMatch(err, /hunter2|neon\.tech|ep-secret-host/);
  assert.match(err, /try again in 5 minutes/);
  await addPatient("D"); // the PC takes work again
  healed = true;
  await tickAt(r, 30);
  await tickAt(r, 60); // two good looks, but the retry time has not come
  assert.equal(await getState(pc, "mode"), "offline");
  assert.equal(r.waits.length, 1);
  await tickAt(r, RETURN_RETRY_MS / 1000 + 30);
  assert.equal(await getState(pc, "mode"), "following");
  assert.deepEqual(await names(), ["A", "B", "C", "D"]);
  const last = JSON.parse((await getState(pc, KEYS.lastReturn))!);
  assert.deepEqual([last.applied, last.same, last.toCheck], [4, 0, 0]);
  assert.equal(await getState(pc, KEYS.returnError), null);
});

test("manual offline never returns by itself, and goes back when an administrator says so", { skip }, async () => {
  await synced();
  await takeOver(pc, "manual", new Date(T0));
  await addPatient("A");
  const r = rig();
  for (let i = 0; i < 5; i++) await step(r);
  assert.equal(await getState(pc, "mode"), "offline");
  assert.equal(await count(cloud, "patients"), 0);
  assert.equal(await finishOffline(pc), true);
  await step(r);
  assert.equal(await getState(pc, "mode"), "following");
  assert.deepEqual(await names(), ["A"]);
});

test("a restart in the middle of a return finishes the return", { skip }, async () => {
  await synced();
  await takeOver(pc, "manual", new Date(T0));
  await addPatient("A");
  await startReturn(pc); // the engine stopped right after this
  const r = rig();
  await step(r);
  assert.equal(await getState(pc, "mode"), "following");
  assert.deepEqual(await names(), ["A"]);
});

test("while offline the PC saves a file at once and then every hour; a folder that fails is shown and later cleared", { skip }, async () => {
  await synced();
  await takeOver(pc, "manual", new Date(T0));
  const good = folder();
  const blocker = join(folder(), "a-file");
  writeFileSync(blocker, "not a folder");
  let asked = 0;
  const r = rig({ dirs: async () => { asked++; return [good, join(blocker, "inside")]; } });
  await step(r);
  assert.equal(asked, 1);
  assert.equal(await getState(pc, KEYS.fileStatus), "saved in 1 of 2 folders");
  assert.match((await getState(pc, KEYS.error))!, /could not be saved/);
  await step(r);
  assert.equal(asked, 1); // not again within the hour
  r.io.dirs = async () => { asked++; return [good]; };
  r.clock.t += FILE_EVERY_MS;
  await tick(r.io, r.mem);
  assert.equal(asked, 2);
  assert.equal(await getState(pc, KEYS.fileStatus), "saved in 1 folder");
  assert.equal(await getState(pc, KEYS.error), null);
});

test("a retry of the same work carries on at the batch it stopped at, and the counts add up across the two tries", { skip }, async () => {
  await synced();
  await takeOver(pc, "manual", new Date(T0));
  for (const n of ["A", "B", "C"]) await addPatient(n);
  let calls = 0;
  const flaky = {
    query: (text: string, params?: unknown[]) => cloud.query(text, params),
    transaction: async (queries: any[]) => { if (++calls === 2) throw new Error("fetch failed"); return cloud.transaction(queries); },
  } as unknown as Db;
  const r = rig({ cloud: flaky, batchSize: 1 });
  await startReturn(pc);
  assert.equal(await returnToOnline(r.io, r.mem), "failed");
  assert.match((await getState(pc, KEYS.returnError))!, /Press Send offline work/); // a manual outage waits for the administrator
  await startReturn(pc);
  assert.equal(await returnToOnline(r.io, r.mem), "done");
  assert.deepEqual(await names(), ["A", "B", "C"]);
  assert.equal((await cloud.query(`select count(*)::int as n from audit_log where action = 'offline.batch'`))[0].n, 3); // batch 1 was not sent twice
  const last = JSON.parse((await getState(pc, KEYS.lastReturn))!);
  assert.deepEqual([last.applied, last.same], [3, 0]);
});

test("a file from an earlier outage does not hold back the first file of this one", { skip }, async () => {
  await synced();
  await takeOver(pc, "manual", new Date(T0));
  await pc.query(`insert into offline_state (key, value) values ($1, $2) on conflict (key) do update set value = excluded.value`, [KEYS.fileAt, new Date(T0 - 300_000).toISOString()]);
  let asked = 0;
  const r = rig({ dirs: async () => { asked++; return [folder()]; } });
  await step(r);
  assert.equal(asked, 1);
});

test("run --once on a PC whose web app is gone takes over, and follow --once then says the PC is not following", { skip }, async () => {
  await synced();
  const d = folder();
  const env = { ...process.env, CLOUD_DATABASE_URL: CLOUD!, LOCAL_DATABASE_URL: PC!, KH_ONLINE_URL: "http://127.0.0.1:1", KH_OFFLINE_AFTER_MS: "0", KH_OFFLINE_DIR: d };
  const ran = spawnSync("npx", ["tsx", "scripts/offline.ts", "run", "--once"], { encoding: "utf8", env });
  assert.equal(ran.status, 0, ran.stderr);
  assert.match(ran.stdout, /taking over/);
  assert.equal(await getState(pc, "mode"), "offline");
  assert.equal(await getState(pc, KEYS.reason), "auto");
  assert.ok(readdirSync(d).some((f) => f.startsWith("offline-changes-")));
  const followed = spawnSync("npx", ["tsx", "scripts/offline.ts", "follow", "--once"], { encoding: "utf8", env });
  assert.equal(followed.status, 0, followed.stderr);
  assert.match(followed.stdout, /follow: the PC is not following now/);
  assert.doesNotMatch(ran.stdout + ran.stderr + followed.stdout + followed.stderr, /postgresql:\/\//); // no address is ever printed
});
