import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import pg from "pg";
import { TABLE } from "../lib/collections";
import { finishOffline, getStatus, setCopyDir, startOffline } from "../lib/offline/admin";
import { offlineApi } from "../lib/offline/api";
import { currentMode } from "../lib/offline/guard";
import { probeDb } from "../lib/offline/probe";
import type { Clash } from "../lib/offline/push";
import { addReview, listReview, localSink, markChecked } from "../lib/offline/review";
import { finishStatements, KEYS, resumeOffline, startReturn, takeOver } from "../lib/offline/switch";
import { getState, setState } from "../lib/offline/state";
import { pgConnect, type PgSql } from "../lib/server/db-pg";
import { handle } from "../lib/server/http";
import { holdDb, PC, reset } from "./helpers/offline-db";

const skip = !PC;
let pc: PgSql;
let release: () => Promise<void>;
before(async () => {
  if (skip) return;
  release = await holdDb(PC!);
  pc = pgConnect(PC!);
});
after(async () => {
  if (skip) return;
  await pc.end();
  await release();
});

const fresh = () => reset(pc, ["db/schema.sql", "db/offline.sql"]);

/** One audited write on the PC, made the way the app makes it: the actor is set first, in the same transaction. */
const act = async (actor: string, text: string, params: unknown[] = []) =>
  (await pc.transaction([pc.query(`select set_config('app.actor', $1, true)`, [actor]), pc.query(text, params)]))[1];

test("taking over records where the offline work starts", { skip }, async () => {
  await fresh();
  await act("ann@x.c", `insert into patients (data) values ('{"name":"Amina"}'::jsonb)`);
  const logBefore = (await pc.query(`select max(chain_pos)::text as m from audit_log`))[0].m;
  const at = new Date("2026-12-28T09:00:00Z");
  const { since } = await takeOver(pc, "auto", at);
  assert.equal(since, "2026-12-28T09:00:00.000Z");
  assert.equal(await getState(pc, "mode"), "offline");
  assert.equal(await getState(pc, KEYS.takeoverPos), "1"); // one audited change before the outage
  assert.equal(await getState(pc, KEYS.takeoverLogPos), logBefore);
  assert.equal(await getState(pc, KEYS.reason), "auto");
  assert.equal(await getState(pc, KEYS.since), since);
  const lines = await pc.query(`select actor, collection, detail, chain_pos::text as pos from audit_log where action = 'offline.start'`);
  assert.deepEqual(lines.map((l) => [l.actor, l.collection, l.detail]), [["hospital PC", "session", "auto"]]);
  await act("bea@x.c", `insert into patients (data) values ('{"name":"Baraka"}'::jsonb)`);
  assert.equal((await pc.query(`select max(chain_pos)::text as m from audit_changes`))[0].m, "2"); // offline work is everything after position 1
  assert.ok(Number((await pc.query(`select max(chain_pos)::text as m from audit_log`))[0].m) > Number(logBefore) + 1);
});

test("plain ids jump to a range no cloud sequence reaches, in every record table", { skip }, async () => {
  await fresh();
  await pc.query(`insert into patients (id, data) values (1500000000, '{}'::jsonb)`);
  await takeOver(pc, "manual");
  assert.equal((await pc.query(`insert into patients (data) values ('{}'::jsonb) returning id`))[0].id, 1500000001); // above what is there
  assert.equal((await pc.query(`insert into ${TABLE.visits} (data) values ('{}'::jsonb) returning id`))[0].id, 1000000001); // its own sequence
  for (const table of new Set(Object.values(TABLE))) {
    const id = Number((await pc.query(`select nextval(pg_get_serial_sequence($1, 'id'))::text as n`, [table]))[0].n);
    assert.ok(id > 1000000000, `${table} would hand out ${id}`);
  }
});

test("taking over twice changes nothing, and a take-over cannot start while work is being sent", { skip }, async () => {
  await fresh();
  const first = await takeOver(pc, "auto", new Date("2026-12-28T09:00:00Z"));
  const again = await takeOver(pc, "manual", new Date("2026-12-28T11:00:00Z"));
  assert.equal(again.since, first.since);
  assert.equal(await getState(pc, KEYS.reason), "auto"); // the first reason stands
  assert.equal((await pc.query(`select count(*)::int as n from audit_log where action = 'offline.start'`))[0].n, 1);
  await setState(pc, "mode", "returning");
  await assert.rejects(takeOver(pc, "auto"), /The PC is sending its offline work\./);
  assert.equal(await getState(pc, "mode"), "returning");
});

test("the return moves one step at a time", { skip }, async () => {
  await fresh();
  assert.equal(await startReturn(pc), false); // following: nothing to return
  await resumeOffline(pc);
  assert.equal(await getState(pc, "mode"), "following");
  await takeOver(pc, "auto");
  assert.equal(await startReturn(pc), true);
  assert.equal(await getState(pc, "mode"), "returning");
  assert.equal(await startReturn(pc), true); // a restarted engine finds it already returning
  await resumeOffline(pc);
  assert.equal(await getState(pc, "mode"), "offline");
});

test("finishing clears what the outage left and records the return", { skip }, async () => {
  await fresh();
  await takeOver(pc, "auto");
  await setState(pc, KEYS.pushNext, "3");
  await setState(pc, KEYS.pushHead, "5:9");
  await setState(pc, KEYS.pushCounts, "{}");
  await setState(pc, KEYS.returnError, "The web app could not be reached.");
  await setState(pc, "mode", "returning");
  const done = finishStatements({ applied: 4, same: 1, toCheck: 2 }, new Date("2026-12-28T12:00:00Z"));
  await pc.transaction(done.map((s) => pc.query(s.text, s.params)));
  assert.equal(await getState(pc, "mode"), "following");
  for (const key of [KEYS.reason, KEYS.since, KEYS.takeoverPos, KEYS.takeoverLogPos, KEYS.pushHead, KEYS.pushNext, KEYS.pushCounts, KEYS.returnError]) assert.equal(await getState(pc, key), null, key);
  assert.equal(await getState(pc, KEYS.returnedAt), "2026-12-28T12:00:00.000Z");
  assert.deepEqual(JSON.parse((await getState(pc, KEYS.lastReturn))!), { applied: 4, same: 1, toCheck: 2, at: "2026-12-28T12:00:00.000Z" });
});

test("a take-over waits for a copy that is running", { skip, timeout: 30000 }, async () => {
  await fresh();
  const holder = new pg.Client({ connectionString: PC });
  await holder.connect();
  let run: Promise<unknown> | undefined;
  let finished = false;
  try {
    await holder.query("begin");
    await holder.query("select value from offline_state where key = 'mode' for share"); // a copy has the row
    run = takeOver(pc, "auto").finally(() => { finished = true; });
    await new Promise((r) => setTimeout(r, 300));
    assert.equal(finished, false);
    assert.equal(await getState(pc, "mode"), "following");
    await holder.query("commit");
  } finally {
    await holder.end();
  }
  await run;
  assert.equal(await getState(pc, "mode"), "offline");
});

test("the database probe says true for a database that answers and false for one that is not there", { skip }, async () => {
  assert.equal(await probeDb(pc), true);
  const gone = pgConnect("postgresql://root@localhost:1/x");
  try {
    assert.equal(await probeDb(gone), false);
  } finally {
    await gone.end();
  }
});

const clash = (over: Partial<Clash> = {}): Clash => ({
  kind: "field", collection: "patients", recordId: "1", field: "name", base: "Amina", pc: "Amy", cloud: "Aminah",
  why: "The web app changed this field too, so the web app's value was kept.", actor: "ann@x.c", at: "2026-12-28T11:05:00.000Z", ...over,
});

test("a change to check is kept once however often it is sent, and leaves the list when checked", { skip }, async () => {
  await fresh();
  assert.equal(await addReview(pc, [clash()]), 1);
  assert.equal(await addReview(pc, [clash()]), 0); // the same clash sent again after a restart
  assert.equal(await addReview(pc, [clash({ pc: "Anna" })]), 1); // another value for the same field is another change to check
  await localSink(pc).review([clash({ kind: "gone", field: null, pc: { name: "Amy" }, cloud: null })]);
  const open = await listReview(pc, false);
  assert.equal(open.length, 3);
  const first = open.find((r) => r.pc === "Amy")!;
  assert.deepEqual([first.kind, first.collection, first.recordId, first.field, first.base, first.cloud, first.actor], ["field", "patients", "1", "name", "Amina", "Aminah", "ann@x.c"]);
  assert.equal(first.offlineAt, "2026-12-28T11:05:00.000Z");
  assert.equal(first.checkedAt, null);
  assert.equal(await markChecked(pc, first.id, "admin@x.c", "re-entered"), true);
  assert.equal(await markChecked(pc, first.id, "admin@x.c", "again"), false); // already checked
  assert.equal(await markChecked(pc, 999999, "admin@x.c", ""), false);
  assert.equal((await listReview(pc, false)).length, 2);
  const done = await listReview(pc, true);
  assert.deepEqual(done.map((r) => [r.id, r.checkedBy, r.note]), [[first.id, "admin@x.c", "re-entered"]]);
  assert.ok(done[0].checkedAt);
});

test("work offline now asks for the administrator's own password", { skip }, async () => {
  await fresh();
  const [u] = await pc.query(`insert into app_users (email, name, role, password_hash) values ('admin@x.c', 'Admin', 'admin', crypt('pw', gen_salt('bf', 4))) returning id`);
  const me = { id: u.id as number, email: "admin@x.c" };
  await assert.rejects(startOffline(pc, me, "wrong"), (e: any) => e.status === 403 && /That password is not right\./.test(e.message));
  assert.equal(await getState(pc, "mode"), "following");
  assert.equal(await startOffline(pc, me, "pw"), "started");
  assert.equal(await getState(pc, "mode"), "offline");
  assert.equal(await getState(pc, KEYS.reason), "manual");
  assert.equal(await startOffline(pc, me, "pw"), "already");
  await pc.query(`update app_users set status = 'declined' where id = $1`, [u.id]);
  await assert.rejects(startOffline(pc, me, "pw"), (e: any) => e.status === 403); // an account that is switched off cannot start it
  await setState(pc, "mode", "returning");
  await assert.rejects(startOffline(pc, { ...me, id: u.id }, "pw"), (e: any) => e.status === 403);
  await pc.query(`update app_users set status = 'active' where id = $1`, [u.id]);
  await assert.rejects(startOffline(pc, me, "pw"), (e: any) => e.status === 409 && /sending/.test(e.message));
});

test("send offline work and go back online starts the return only from offline", { skip }, async () => {
  await fresh();
  assert.equal(await finishOffline(pc), false);
  assert.equal(await getState(pc, "mode"), "following");
  await takeOver(pc, "manual");
  assert.equal(await finishOffline(pc), true);
  assert.equal(await getState(pc, "mode"), "returning");
});

test("the status tells the mode, the time of the copy, the numbers left and what is to check", { skip }, async () => {
  await fresh();
  const calm = await getStatus(pc);
  assert.deepEqual([calm.mode, calm.reason, calm.since, calm.copiedAt, calm.toCheck, calm.returned, calm.error, calm.copyDir], ["following", null, null, null, 0, null, null, null]);
  assert.deepEqual(calm.numbers, [{ label: "Patient numbers", left: 0 }, { label: "Invoice numbers", left: 0 }, { label: "Cash-up numbers", left: 0 }]);
  await setState(pc, "copied_at", "2026-12-28T10:00:00.000Z");
  await setCopyDir(pc, "D:\\Backup");
  await pc.transaction([
    pc.query(`alter sequence "patient_mrn_seq" start with 5001 minvalue 5001 maxvalue 5200 restart with 5001`),
    pc.query(`insert into offline_blocks (seq, first, last, taken_at) values ('patient_mrn_seq', 5001, 5200, now())`),
  ]);
  await takeOver(pc, "manual", new Date("2026-12-28T11:00:00Z"));
  await pc.query(`select nextval('patient_mrn_seq')`);
  await addReview(pc, [clash(), clash({ field: "phone", pc: "2" })]);
  await setState(pc, KEYS.fileAt, "2026-12-28T11:30:00.000Z");
  await setState(pc, KEYS.fileStatus, "saved");
  await setState(pc, KEYS.error, "The web app could not be reached.");
  const s = await getStatus(pc);
  assert.deepEqual([s.mode, s.reason, s.since, s.copiedAt, s.toCheck, s.copyDir], ["offline", "manual", "2026-12-28T11:00:00.000Z", "2026-12-28T10:00:00.000Z", 2, "D:\\Backup"]);
  assert.deepEqual(s.numbers[0], { label: "Patient numbers", left: 199 });
  assert.deepEqual(s.file, { at: "2026-12-28T11:30:00.000Z", status: "saved" });
  assert.equal(s.error, "The web app could not be reached.");
  await setState(pc, KEYS.returnError, "Sending the offline work failed: the connection was cut.");
  assert.equal((await getStatus(pc)).error, "Sending the offline work failed: the connection was cut."); // the return's problem is the one to show
  await pc.query(`delete from offline_state where key = $1`, [KEYS.returnError]);
  await setCopyDir(pc, "");
  assert.equal((await getStatus(pc)).copyDir, null);
  const done = finishStatements({ applied: 4, same: 1, toCheck: 2 }, new Date("2026-12-28T12:00:00Z"));
  await pc.transaction(done.map((x) => pc.query(x.text, x.params)));
  assert.deepEqual((await getStatus(pc)).returned, { at: "2026-12-28T12:00:00.000Z", applied: 4, same: 1, toCheck: 2 });
});

const asPc = async (fn: () => Promise<void>) => {
  const was = { flag: process.env.NEXT_PUBLIC_KH_OFFLINE_PC, url: process.env.DATABASE_URL };
  process.env.NEXT_PUBLIC_KH_OFFLINE_PC = "1";
  process.env.DATABASE_URL = PC;
  try { await fn(); } finally {
    for (const [k, v] of [["NEXT_PUBLIC_KH_OFFLINE_PC", was.flag], ["DATABASE_URL", was.url]] as const) {
      if (v === undefined) delete process.env[k]; else process.env[k] = v;
    }
  }
};
/** Calls the route the way the app does: thrown errors become answers. */
const call = async (name: string, method: string, user: { uid: number; email: string; role: string }, body?: unknown) => {
  const req = new Request(`https://pc.example/api/offline/${name}`, { method, body: body === undefined || method === "GET" ? undefined : JSON.stringify(body), headers: { "x-requested-with": "kh" } });
  const res = await handle((r) => offlineApi(name, r, user as never))(req, {});
  return { status: res.status, json: await res.json() };
};

test("the offline routes: the status for anyone signed in, everything else for an administrator", { skip }, async () => {
  await fresh();
  const [u] = await pc.query(`insert into app_users (email, name, role, password_hash) values ('admin@x.c', 'Admin', 'admin', crypt('pw', gen_salt('bf', 4))) returning id`);
  const admin = { uid: u.id as number, email: "admin@x.c", role: "admin" };
  const nurse = { uid: 9, email: "n@x.c", role: "nurse" };
  await asPc(async () => {
    assert.deepEqual([(await call("status", "GET", nurse)).status, (await call("status", "GET", nurse)).json.mode], [200, "following"]);
    for (const [name, method] of [["review", "GET"], ["start", "POST"], ["finish", "POST"], ["copy-dir", "POST"], ["checked", "POST"]] as const) {
      assert.equal((await call(name, method, nurse, {})).status, 403, name);
    }
    assert.equal((await call("nothing", "GET", admin)).status, 404);
    assert.equal((await call("status", "POST", admin, {})).status, 404); // a route answers only its own method
    assert.equal((await call("start", "POST", admin, { password: "wrong" })).status, 403);
    assert.equal((await call("start", "POST", admin, { password: "pw" })).json.result, "started");
    assert.equal(await currentMode(), "offline"); // the guard sees the new mode at once, not after the five seconds it keeps the old one
    assert.equal((await call("copy-dir", "POST", admin, { path: "E:\\Copies" })).status, 200);
    assert.equal((await call("status", "GET", admin)).json.copyDir, "E:\\Copies");
    await addReview(pc, [clash()]);
    const listed = (await call("review", "GET", admin)).json.items;
    assert.equal(listed.length, 1);
    assert.equal((await call("checked", "POST", admin, { id: listed[0].id, note: "done" })).status, 200);
    assert.equal((await call("checked", "POST", admin, { id: listed[0].id, note: "done" })).status, 404);
    assert.equal((await call("finish", "POST", admin)).json.started, true);
    assert.equal(await currentMode(), "returning");
    assert.equal((await call("status", "GET", nurse)).json.mode, "returning");
  });
});
