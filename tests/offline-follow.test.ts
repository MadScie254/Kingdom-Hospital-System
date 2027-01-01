import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { after, before, test } from "node:test";
import pg from "pg";
import { checkTables } from "../lib/offline/check";
import { copyAll } from "../lib/offline/copy";
import { catchUp, followOnce } from "../lib/offline/follow";
import { currentMode } from "../lib/offline/guard";
import { exhaustedNote, RETURNING_NOTE } from "../lib/offline/mode";
import { getState, isModeChanged, setState, setStateStatement } from "../lib/offline/state";
import { NUMBERED, reserveIfNeeded, takeBlock } from "../lib/offline/reserve";
import { takeOver } from "../lib/offline/switch";
import { copyTables, tableOfCollection } from "../lib/offline/tables";
import type { Db } from "../lib/offline/types";
import { pgConnect, type PgSql } from "../lib/server/db-pg";
import { handle, ok } from "../lib/server/http";
import { CLOUD, holdDb, PC, reset } from "./helpers/offline-db";

const skip = !(CLOUD && PC);
let cloud: PgSql;
let pc: PgSql;
const releases: (() => Promise<void>)[] = [];

before(async () => {
  if (skip) return;
  releases.push(await holdDb(CLOUD!)); // CLOUD first, always
  releases.push(await holdDb(PC!));
  cloud = pgConnect(CLOUD!);
  pc = pgConnect(PC!);
});
after(async () => {
  if (skip) return;
  await cloud.end();
  await pc.end();
  for (const release of releases.reverse()) await release();
});

/** A clean cloud (the web app's schema) and a clean PC (the same schema plus the PC's own tables). */
const fresh = async () => {
  await reset(cloud, ["db/schema.sql"]);
  await reset(pc, ["db/schema.sql", "db/offline.sql"]);
};

test("state is empty, then set, then replaced", { skip }, async () => {
  await fresh();
  assert.equal(await getState(pc, "followed_pos"), null);
  await setState(pc, "followed_pos", "5");
  assert.equal(await getState(pc, "followed_pos"), "5");
  await setState(pc, "followed_pos", "9");
  assert.equal(await getState(pc, "followed_pos"), "9");
});

test("applying the PC tables twice is harmless", { skip }, async () => {
  await reset(pc, ["db/schema.sql", "db/offline.sql", "db/offline.sql"]);
  const rows = await pc.query("select key, value from offline_state");
  assert.deepEqual(rows.map((r) => [r.key, r.value]), [["mode", "following"]]); // the mode row always exists: copies lock it
});

test("the list of changes to check exists on the PC, refuses a repeated entry and an unknown kind, and is not in the web app's schema", { skip }, async () => {
  await fresh();
  const add = async (dedupe: string, kind: string) => {
    await pc.query(`insert into offline_review (dedupe, kind, collection, record_id, actor) values ($1, $2, 'patients', '7', 'ann@x.c')`, [dedupe, kind]);
  };
  await add("k1", "field");
  await assert.rejects(add("k1", "field"), (e: any) => e.code === "23505");
  await assert.rejects(add("k2", "bogus"), (e: any) => e.code === "23514");
  for (const kind of ["gone", "kept", "rejected"]) await add(`k-${kind}`, kind);
  assert.equal((await pc.query("select count(*)::int as n from offline_review"))[0].n, 4);
  assert.equal((await cloud.query("select to_regclass('public.offline_review') is null as gone"))[0].gone, true);
});

test("a follow cycle waits for a take-over in progress, then refuses and leaves the PC as it was", { skip, timeout: 30000 }, async () => {
  await fresh();
  await cloud.query(`insert into patients (data) values ($1::jsonb)`, [JSON.stringify({ name: "Amina" })]);
  await copyAll(cloud, pc);
  await cloud.query(`insert into patients (data) values ($1::jsonb)`, [JSON.stringify({ name: "Baraka" })]);
  const holder = new pg.Client({ connectionString: PC });
  await holder.connect();
  let run: Promise<{ error: any }> | undefined;
  try {
    await holder.query("begin");
    await holder.query("select value from offline_state where key = 'mode' for update"); // a take-over has the row
    let finished = false;
    run = followOnce(cloud, pc).then(() => ({ error: null as any }), (error) => ({ error })).finally(() => { finished = true; });
    await new Promise((r) => setTimeout(r, 300));
    assert.equal(finished, false); // it waits for the take-over instead of racing it
    await holder.query("update offline_state set value = 'offline' where key = 'mode'");
    await holder.query("commit");
  } finally {
    await holder.end(); // a transaction left open by a failed assertion is rolled back here, so no lock is left behind
  }
  assert.ok(isModeChanged((await run!).error));
  assert.equal((await pc.query("select count(*)::int as n from patients"))[0].n, 1); // nothing of the cycle was kept
});

test("a full copy runs only in the mode it expects, and runs its closing statements in the same transaction", { skip }, async () => {
  await fresh();
  await cloud.query(`insert into patients (data) values ($1::jsonb)`, [JSON.stringify({ name: "Amina" })]);
  await assert.rejects(copyAll(cloud, pc, { expect: "returning" }), isModeChanged); // the row says following
  assert.equal((await pc.query("select count(*)::int as n from patients"))[0].n, 0);
  await setState(pc, "mode", "offline");
  await assert.rejects(copyAll(cloud, pc), isModeChanged);
  await setState(pc, "mode", "returning");
  await assert.rejects(catchUp(cloud, pc), isModeChanged); // a refused cycle is not mistaken for a clash and copied in full
  await copyAll(cloud, pc, { expect: "returning", after: [setStateStatement("probe", "yes"), setStateStatement("mode", "following")] });
  assert.equal(await getState(pc, "probe"), "yes");
  assert.equal(await getState(pc, "mode"), "following");
  assert.equal((await pc.query("select count(*)::int as n from patients"))[0].n, 1);
});

test("the nightly check and the number top-up stand down when the PC is not following", { skip }, async () => {
  await fresh();
  await cloud.query(`insert into patients (data) values ($1::jsonb)`, [JSON.stringify({ name: "Amina" })]);
  await copyAll(cloud, pc);
  await pc.query(`delete from patients`); // a difference for the check to repair
  await setState(pc, "mode", "offline");
  await assert.rejects(checkTables(cloud, pc), isModeChanged);
  assert.equal((await pc.query("select count(*)::int as n from patients"))[0].n, 0);
  const seqBefore = (await cloud.query(`select last_value::text as v from patient_mrn_seq`))[0].v;
  assert.deepEqual(await reserveIfNeeded(cloud, pc), []); // takes nothing, so no numbers are wasted
  assert.equal((await cloud.query(`select last_value::text as v from patient_mrn_seq`))[0].v, seqBefore);
});

test("an entrance screen set up on the PC survives every copy, and its ids stay above the cloud's", { skip }, async () => {
  await fresh();
  await cloud.query(`insert into duty_screens (name) values ('Main gate'), ('Side gate')`);
  await copyAll(cloud, pc);
  const ids = async () => (await pc.query(`select id from duty_screens order by id`)).map((r) => r.id);
  assert.deepEqual(await ids(), [1, 2]);
  const own = (await pc.query(`insert into duty_screens (name) values ('PC gate') returning id`))[0].id;
  assert.equal(own, 1000000001);
  await followOnce(cloud, pc); // the small tables are replaced whole each cycle
  assert.deepEqual(await ids(), [1, 2, 1000000001]);
  await copyAll(cloud, pc);
  assert.deepEqual(await ids(), [1, 2, 1000000001]);
  assert.equal((await pc.query(`insert into duty_screens (name) values ('PC gate 2') returning id`))[0].id, 1000000002);
  await cloud.query(`delete from duty_screens where id = 2`);
  await followOnce(cloud, pc);
  assert.deepEqual(await ids(), [1, 1000000001, 1000000002]); // a cloud screen that was removed goes, the PC's own stay
});

test("setup refuses a database that is not on this computer, before it connects", () => {
  const r = spawnSync("npx", ["tsx", "scripts/offline.ts", "setup"], {
    env: { ...process.env, LOCAL_DATABASE_URL: "postgresql://u:p@ep-a.neon.tech/db" },
    encoding: "utf8",
  });
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /LOCAL_DATABASE_URL must point at a database on this computer/);
  assert.doesNotMatch(r.stderr, /neon\.tech/);
});

test("the table list leaves out SHA and adds app_config", { skip }, async () => {
  await fresh();
  const t = await copyTables(cloud);
  assert.ok(["patients", "app_users", "app_config", "duty_people"].every((n) => t.includes(n)));
  assert.ok(!t.some((n) => n.startsWith("hie_")));
});

test("a full copy brings rows, password hashes and a very large value, and notes the position", { skip }, async () => {
  await fresh();
  await cloud.query(`insert into patients (data) values ($1::jsonb)`, [JSON.stringify({ name: "Amina", scan: "x".repeat(30000) })]);
  await cloud.query(`insert into app_users (email, name, role, password_hash) values ('a@b.c', 'A', 'admin', crypt('pw', gen_salt('bf', 4)))`);
  const pos = (await cloud.query(`select max(chain_pos)::text as p from audit_changes`))[0].p;
  await copyAll(cloud, pc);
  assert.equal((await pc.query(`select length(data->>'scan')::int as n from patients`))[0].n, 30000);
  assert.deepEqual(await pc.query(`select password_hash from app_users`), await cloud.query(`select password_hash from app_users`));
  assert.equal(await getState(pc, "followed_pos"), pos);
  await copyAll(cloud, pc); // again: the same result
  assert.equal((await pc.query(`select count(*)::int as n from patients`))[0].n, 1);
});

test("only the check-in settings of app_config reach the PC, never the mail relay token", { skip }, async () => {
  await fresh();
  await cloud.query(`insert into app_config (key, value) values ('duty_place', 'Ward 1'), ('mail_relay_token', 'secret'), ('alert_emails', 'a@b.c')`);
  await copyAll(cloud, pc);
  assert.deepEqual(await pc.query(`select key from app_config order by key`), [{ key: "duty_place" }]);
});

test("tableOfCollection maps names", () => {
  assert.equal(tableOfCollection("labOrders"), "lab_orders");
  assert.equal(tableOfCollection("app_users"), "app_users");
  for (const n of ["nope", "constructor", "__proto__"]) assert.equal(tableOfCollection(n), undefined);
});

const same = async (sql: string) => assert.deepEqual(await pc.query(sql), await cloud.query(sql));
const addPatient = async (name: string, more: object = {}) =>
  (await cloud.query(`insert into patients (data) values ($1::jsonb) returning id`, [JSON.stringify({ name, ...more })]))[0].id as number;

test("creates, updates and deletes in the cloud reach the PC", { skip }, async () => {
  await fresh();
  const a = await addPatient("A");
  const b = await addPatient("B");
  await copyAll(cloud, pc);
  await addPatient("C");
  await cloud.query(`update patients set data = data || '{"name":"A2"}'::jsonb where id = $1`, [a]);
  await cloud.query(`delete from patients where id = $1`, [b]);
  const r = await followOnce(cloud, pc);
  assert.equal(r.resync, false);
  await same(`select id, data from patients order by id`);
  assert.equal((await pc.query(`select count(*)::int as n from patients`))[0].n, 2);
});

test("a changed password reaches the PC though the change list never holds the hash", { skip }, async () => {
  await fresh();
  await cloud.query(`insert into app_users (email, name, role, password_hash) values ('a@b.c', 'A', 'admin', crypt('pw', gen_salt('bf', 4)))`);
  await copyAll(cloud, pc);
  await cloud.query(`update app_users set password_hash = crypt('new', gen_salt('bf', 4)) where email = 'a@b.c'`);
  const line = (await cloud.query(`select after from audit_changes where collection = 'app_users' order by chain_pos desc limit 1`))[0];
  assert.doesNotMatch(String(line.after), /\$2[aby]\$/);
  await followOnce(cloud, pc);
  await same(`select email, password_hash from app_users`);
  assert.equal((await pc.query(`select (password_hash = crypt('new', password_hash)) as ok from app_users`))[0].ok, true);
});

test("a very large record arrives whole though the change list holds only its fingerprint", { skip }, async () => {
  await fresh();
  const id = await addPatient("Big");
  await copyAll(cloud, pc);
  await cloud.query(`update patients set data = data || $2::jsonb where id = $1`, [id, JSON.stringify({ scan: "y".repeat(30000) })]);
  await followOnce(cloud, pc);
  assert.equal((await pc.query(`select length(data->>'scan')::int as n from patients where id = $1`, [id]))[0].n, 30000);
});

test("a cycle that fails changes nothing, and the next one catches up", { skip }, async () => {
  await fresh();
  const a = await addPatient("A");
  await copyAll(cloud, pc);
  const before = await getState(pc, "followed_pos");
  await cloud.query(`update patients set data = data || '{"name":"A2"}'::jsonb where id = $1`, [a]);
  const noCloud: Db = { query: async () => { throw new Error("cloud went away"); }, transaction: async () => { throw new Error("cloud went away"); } };
  await assert.rejects(followOnce(noCloud, pc), /cloud went away/);
  const failsMidway: Db = { query: (t, p) => pc.query(t, p), transaction: (qs) => pc.transaction([...qs, pc.query("select 1 / 0")]) };
  await assert.rejects(followOnce(cloud, failsMidway), (e: any) => e.code === "22012");
  assert.equal(await getState(pc, "followed_pos"), before);
  assert.equal((await pc.query(`select data->>'name' as name from patients where id = $1`, [a]))[0].name, "A");
  await followOnce(cloud, pc);
  assert.equal((await pc.query(`select data->>'name' as name from patients where id = $1`, [a]))[0].name, "A2");
});

test("a position the cloud does not have, or too many waiting changes, ask for a new full copy", { skip }, async () => {
  await fresh();
  await addPatient("A");
  await copyAll(cloud, pc);
  const top = Number(await getState(pc, "followed_pos"));
  await setState(pc, "followed_pos", String(top + 10));
  const ahead = await followOnce(cloud, pc);
  assert.equal(ahead.resync, true);
  await setState(pc, "followed_pos", String(top));
  await addPatient("B");
  await addPatient("C");
  const many = await followOnce(cloud, pc, 2);
  assert.equal(many.resync, true);
  assert.equal((await followOnce(cloud, pc, 3)).resync, false);
});

test("check-in settings are copied whole, and a cycle writes no trail on the PC", { skip }, async () => {
  await fresh();
  await copyAll(cloud, pc);
  await cloud.query(`insert into app_config (key, value) values ('duty_place', 'Ward 2'), ('mail_relay_token', 'secret')`);
  const trail = async () => (await pc.query(`select (select count(*) from audit_changes)::int as c, (select count(*) from audit_log)::int as l`))[0];
  const before = await trail();
  await followOnce(cloud, pc);
  assert.deepEqual(await pc.query(`select key, value from app_config order by key`), [{ key: "duty_place", value: "Ward 2" }]);
  assert.deepEqual(await trail(), before);
});

const MICRO = `select to_char(created_at at time zone 'UTC', 'YYYY-MM-DD HH24:MI:SS.US') as t from patients order by id`;
const addOld = () => cloud.query(`insert into patients (data, created_at) values ('{}'::jsonb, '2026-01-02 03:04:05.123456+00')`);

test("a full copy keeps timestamps to the microsecond", { skip }, async () => {
  await fresh();
  await addOld();
  await copyAll(cloud, pc);
  await same(MICRO);
  assert.match((await pc.query(MICRO))[0].t, /\.123456$/);
});

test("a followed record keeps timestamps to the microsecond", { skip }, async () => {
  await fresh();
  await copyAll(cloud, pc);
  await addOld();
  await followOnce(cloud, pc);
  await same(MICRO);
});

test("a record gone from the cloud by the time it is read is removed from the PC", { skip }, async () => {
  await fresh();
  const id = await addPatient("A");
  await copyAll(cloud, pc);
  await cloud.query(`update patients set data = data || '{"name":"A2"}'::jsonb where id = $1`, [id]);
  const racing: Db = {
    query: async (t, p) => {
      const rows = await cloud.query(t, p);
      if (/from audit_changes where chain_pos >/.test(t)) await cloud.query(`delete from patients where id = $1`, [id]); // deleted after its change line was read
      return rows;
    },
    transaction: (qs) => cloud.transaction(qs),
  };
  await followOnce(racing, pc);
  assert.equal((await pc.query(`select count(*)::int as n from patients`))[0].n, 0);
  await followOnce(cloud, pc); // the next cycle reads the delete line and has nothing more to do
  assert.equal((await pc.query(`select count(*)::int as n from patients`))[0].n, 0);
});

test("with no copy yet, the full copy has to come first", { skip }, async () => {
  await fresh();
  await assert.rejects(followOnce(cloud, pc), /full copy first/);
});

test("check-in people, phones and codes are copied whole, and a person's removal takes their codes", { skip }, async () => {
  await fresh();
  await copyAll(cloud, pc);
  await cloud.query(`insert into duty_people (id, staff_no, name, area) values (1, 'S1', 'Wanjiru', 'Ward 1'), (2, 'S2', 'Otieno', 'Lab')`);
  await cloud.query(`insert into duty_devices (person_id, token_hash) values (1, 'h1')`);
  await cloud.query(`insert into duty_codes (person_id, code_hash, expires_at) values (2, 'c2', now() + interval '1 day')`);
  await followOnce(cloud, pc);
  for (const t of ["duty_people", "duty_devices", "duty_codes"]) await same(`select * from ${t} order by id`);
  await cloud.query(`delete from duty_people where id = 2`);
  await followOnce(cloud, pc);
  await same(`select id from duty_people order by id`);
  assert.equal((await pc.query(`select count(*)::int as n from duty_codes`))[0].n, 0);
});

const addUser = () => cloud.query(`insert into app_users (email, name, role, password_hash) values ('a@b.c', 'A', 'admin', crypt('pw', gen_salt('bf', 4)))`);

test("after a full copy the check finds nothing", { skip }, async () => {
  await fresh();
  await addPatient("A", { scan: "x".repeat(30000) });
  await addOld();
  await addUser();
  await cloud.query(`insert into duty_people (staff_no, name, area) values ('S1', 'Wanjiru', 'Ward 1')`);
  await copyAll(cloud, pc);
  assert.deepEqual(await checkTables(cloud, pc), []);
});

test("a change the change list never saw is found and repaired", { skip }, async () => {
  await fresh();
  await addPatient("A");
  await addPatient("B");
  await copyAll(cloud, pc);
  await cloud.transaction([cloud.query(`select set_config('app.bulk_load', 'on', true)`), cloud.query(`update patients set data = data || '{"name":"Changed"}'::jsonb`)]);
  assert.deepEqual(await checkTables(cloud, pc), ["patients"]);
  await same(`select id, data from patients order by id`);
  assert.deepEqual(await checkTables(cloud, pc), []);
});

test("a row only the PC has is removed", { skip }, async () => {
  await fresh();
  await addPatient("A");
  await copyAll(cloud, pc);
  await pc.query(`insert into patients (id, data) values (999, '{}'::jsonb)`);
  assert.deepEqual(await checkTables(cloud, pc), ["patients"]);
  await same(`select id from patients order by id`);
});

test("a sign-in time and a session number alone are not a difference", { skip }, async () => {
  await fresh();
  await addUser();
  await copyAll(cloud, pc);
  await cloud.query(`update app_users set last_login_at = now(), session_version = session_version + 1`);
  assert.deepEqual(await checkTables(cloud, pc), []);
  await cloud.query(`update app_users set role = 'doctor'`);
  assert.deepEqual(await checkTables(cloud, pc), ["app_users"]);
  await same(`select id, role from app_users order by id`);
});

test("the check gives the same answer when the PC computer keeps another time zone", { skip }, async () => {
  await fresh();
  await addOld();
  await addUser();
  await copyAll(cloud, pc);
  // another URL means another pool; the connection starts in the Nairobi time zone
  const far = pgConnect(`${PC}&options=${encodeURIComponent("-c TimeZone=Africa/Nairobi")}`);
  try {
    assert.equal((await far.query(`show timezone`))[0].TimeZone, "Africa/Nairobi");
    assert.deepEqual(await checkTables(cloud, far), []);
  } finally {
    await far.end();
  }
});

const nextOf = async (db: Db, seq: string) => Number((await db.query(`select nextval('${seq}') as n`))[0].n);

test("a block starts at the cloud's next number and the cloud carries on after it", { skip }, async () => {
  await fresh();
  const b = await takeBlock(cloud, NUMBERED[0]);
  assert.equal(b.first, 100300);
  assert.equal(b.last, 100499);
  assert.equal(await nextOf(cloud, "patient_mrn_seq"), 100500);
});

test("reserving sets the PC's sequence to the block, and gives out exactly the block", { skip }, async () => {
  await fresh();
  await copyAll(cloud, pc);
  await reserveIfNeeded(cloud, pc);
  assert.equal(await nextOf(pc, "invoice_no_seq"), 1271); // the first block of a fresh cloud
  await pc.query(`select setval('invoice_no_seq', 2270)`); // the block's last number
  await assert.rejects(async () => await pc.query(`select nextval('invoice_no_seq')`), /maximum value/);
  assert.equal(await nextOf(cloud, "invoice_no_seq"), 2271);
  assert.deepEqual(await pc.query(`select seq, first::int, last::int from offline_blocks order by seq`), [
    { seq: "cashup_no_seq", first: 1, last: 100 },
    { seq: "invoice_no_seq", first: 1271, last: 2270 },
    { seq: "patient_mrn_seq", first: 100300, last: 100499 },
  ]);
});

test("a block is replaced only when less than half of it is left", { skip }, async () => {
  await fresh();
  await copyAll(cloud, pc);
  await reserveIfNeeded(cloud, pc);
  assert.deepEqual(await reserveIfNeeded(cloud, pc), []); // everything unused: nothing taken
  await pc.query(`select setval('invoice_no_seq', 1271 + 499)`); // exactly half used: 500 left
  assert.deepEqual(await reserveIfNeeded(cloud, pc), []);
  await pc.query(`select setval('invoice_no_seq', 1271 + 600)`); // more than half used
  const taken = await reserveIfNeeded(cloud, pc);
  assert.deepEqual(taken.map((b) => [b.seq, b.first, b.last]), [["invoice_no_seq", 2271, 3270]]);
  assert.equal(await nextOf(pc, "invoice_no_seq"), 2271);
});

test("a block waits for an insert that is still open", { skip }, async () => {
  await fresh();
  const slow = cloud.transaction([cloud.query(`insert into patients (data) values ('{}'::jsonb)`), cloud.query(`select pg_sleep(1.5)`)]);
  const sleeping = async () =>
    (await cloud.query(`select count(*)::int as n from pg_stat_activity where datname = current_database() and state = 'active' and query like '%pg_sleep(1.5)%' and pid <> pg_backend_pid()`))[0].n > 0;
  for (let i = 0; i < 50 && !(await sleeping()); i++) await new Promise((r) => setTimeout(r, 50));
  assert.equal(await sleeping(), true);
  let done = false;
  const taking = takeBlock(cloud, NUMBERED[0]).then((b) => ((done = true), b));
  await new Promise((r) => setTimeout(r, 400));
  assert.equal(done, false);
  await slow;
  assert.equal((await taking).first, 100300);
});

/** Runs `fn` as the PC build would see the world: the PC switch on and DATABASE_URL naming the PC's own database. */
const asPc = async (fn: () => Promise<void>) => {
  const was = { flag: process.env.NEXT_PUBLIC_KH_OFFLINE_PC, url: process.env.DATABASE_URL };
  process.env.NEXT_PUBLIC_KH_OFFLINE_PC = "1";
  process.env.DATABASE_URL = PC; // the same text as the test's own connection, so both share one pool
  try { await fn(); } finally {
    for (const [k, v] of [["NEXT_PUBLIC_KH_OFFLINE_PC", was.flag], ["DATABASE_URL", was.url]] as const) {
      if (v === undefined) delete process.env[k]; else process.env[k] = v;
    }
  }
};

test("handle refuses a write on the PC and does not run it", { skip }, async () => {
  await fresh();
  await asPc(async () => {
    let ran = false;
    const res = await handle(async () => { ran = true; return ok({}); })(new Request("https://h.example/api/records/patients", { method: "POST" }), {});
    assert.equal(res.status, 409);
    assert.equal(ran, false);
    const login = await handle(async () => ok({ in: true }))(new Request("https://h.example/api/login", { method: "POST" }), {});
    assert.equal(login.status, 200);
    const read = await handle(async () => ok({ read: true }))(new Request("https://h.example/api/data", { method: "GET" }), {});
    assert.equal(read.status, 200);
  });
});

test("handle refuses every write, sign in included, while the PC is sending its offline work", { skip }, async () => {
  await fresh();
  await setState(pc, "mode", "returning");
  await asPc(async () => {
    assert.equal(await currentMode(0), "returning"); // the app keeps the mode for five seconds: read it afresh
    let ran = false;
    const res = await handle(async () => { ran = true; return ok({}); })(new Request("https://h.example/api/login", { method: "POST" }), {});
    assert.equal(res.status, 409);
    assert.deepEqual(await res.json(), { error: RETURNING_NOTE });
    assert.equal(ran, false);
  });
});

test("the PC mode comes from offline_state, is cached for five seconds, and falls back to following", { skip }, async () => {
  await fresh();
  await asPc(async () => {
    assert.equal(await currentMode(0), "following"); // nothing set
    await setState(pc, "mode", "offline");
    assert.equal(await currentMode(), "following"); // still the answer from a moment ago
    assert.equal(await currentMode(0), "offline");
    await setState(pc, "mode", "returning");
    assert.equal(await currentMode(0), "returning");
    await setState(pc, "mode", "following");
    assert.equal(await currentMode(0), "following");
    await setState(pc, "mode", "nonsense");
    assert.equal(await currentMode(0), "following");
    await setState(pc, "mode", "offline");
    process.env.DATABASE_URL = "postgresql://root@localhost/kh_missing_it?host=/var/run/postgresql"; // cannot be read
    assert.equal(await currentMode(0), "following");
  });
});

test("a change that clashes with what the PC holds is cured by a full copy, not by failing every cycle", { skip }, async () => {
  await fresh();
  await cloud.query(`insert into app_users (email, name, role, password_hash) values ('old@x.c', 'A', 'admin', crypt('pw', gen_salt('bf', 4)))`);
  await copyAll(cloud, pc);
  // the PC holds a user the cloud no longer has, with the e-mail address the cloud's user changes to
  await pc.query(`insert into app_users (id, email, name, role, password_hash) values (77, 'new@x.c', 'Stale', 'admin', 'x')`);
  await cloud.query(`update app_users set email = 'new@x.c'`);
  await assert.rejects(followOnce(cloud, pc), (e: any) => e.code === "23505"); // the follower alone fails on it, every cycle
  const said: string[] = [];
  await catchUp(cloud, pc, (l) => said.push(l));
  assert.match(said.join("\n"), /copying everything .*clash/);
  await same(`select id, email from app_users order by id`);
});

test("catching up with nothing to do says so, and with no copy yet copies everything", { skip }, async () => {
  await fresh();
  await addPatient("A");
  const said: string[] = [];
  await catchUp(cloud, pc, (l) => said.push(l)); // no copy yet
  assert.match(said.join("\n"), /copying everything \(no copy yet\)/);
  assert.equal((await pc.query(`select count(*)::int as n from patients`))[0].n, 1);
  said.length = 0;
  await catchUp(cloud, pc, (l) => said.push(l));
  assert.deepEqual(said, [`follow: 0 changes, 0 tables, cloud position ${await getState(pc, "followed_pos")}`]);
});

test("when the numbers kept on the PC run out, the third patient gets a plain 409 and the PC goes on", { skip }, async () => {
  await fresh();
  await takeOver(pc, "auto");
  // a block of two patient numbers, applied the way the top-up applies one
  await pc.query(`alter sequence "patient_mrn_seq" start with 100300 minvalue 100300 maxvalue 100301 restart with 100300`);
  await asPc(async () => {
    assert.equal(await currentMode(0), "offline");
    const register = () => handle(async () => { await pc.query(`select nextval('patient_mrn_seq')`); return ok({ done: true }); })(new Request("https://h.example/api/records/patients", { method: "POST" }), {});
    assert.equal((await register()).status, 200);
    assert.equal((await register()).status, 200);
    const third = await register();
    assert.equal(third.status, 409);
    assert.deepEqual(await third.json(), { error: exhaustedNote({ code: "2200H", message: 'sequence "patient_mrn_seq"' }) });
    const other = await handle(async () => ok({ other: true }))(new Request("https://h.example/api/records/visits", { method: "POST" }), {});
    assert.equal(other.status, 200); // other work goes on
  });
});

test("the web app's handle does not turn a used-up sequence into a note", async () => {
  const res = await handle(async () => { throw Object.assign(new Error('nextval: reached maximum value of sequence "patient_mrn_seq" (9)'), { code: "2200H" }); })(new Request("https://h.example/api/records/patients", { method: "POST" }), {});
  assert.equal(res.status, 500);
});
