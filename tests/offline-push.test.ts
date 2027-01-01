import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { after, before, test } from "node:test";
import { buildChangeSet, type ChangeSet } from "../lib/offline/changes";
import { copyAll } from "../lib/offline/copy";
import { followOnce } from "../lib/offline/follow";
import { actorText, BATCH, pushChanges, TRAIL_PIECE, type Clash } from "../lib/offline/push";
import { NUMBERED, takeBlock } from "../lib/offline/reserve";
import { takeOver } from "../lib/offline/switch";
import type { Db } from "../lib/offline/types";
import { pgConnect, type PgSql } from "../lib/server/db-pg";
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
  await dropRole();
  await cloud.end();
  await pc.end();
  for (const release of releases.reverse()) await release();
});

const fresh = async () => {
  await reset(cloud, ["db/schema.sql"]);
  await reset(pc, ["db/schema.sql", "db/offline.sql"]);
};

/** One audited write on the PC, made the way the app makes it: the actor is set first, in the same transaction. */
const act = async (actor: string, text: string, params: unknown[] = []) =>
  (await pc.transaction([pc.query(`select set_config('app.actor', $1, true)`, [actor]), pc.query(text, params)]))[1];

/** A record both sides hold when the outage begins: made in the cloud as the web app makes one, copied to the PC with no audit line there. */
const both = async (id: number, data: Record<string, unknown>, table = "patients") => {
  const json = JSON.stringify(data);
  await cloud.query(`insert into ${table} (id, data) values ($1, $2::jsonb)`, [id, json]);
  await pc.transaction([
    pc.query(`select set_config('app.bulk_load', 'on', true)`),
    pc.query(`insert into ${table} (id, data) values ($1, $2::jsonb)`, [id, json]),
  ]);
};
const patch = (actor: string, id: number, data: Record<string, unknown>) =>
  act(actor, `update patients set data = data || $2::jsonb, updated_at = now() where id = $1`, [id, JSON.stringify(data)]);
const inCloud = async (id: number, table = "patients") => (await cloud.query(`select data from ${table} where id = $1`, [id]))[0]?.data;
const collect = () => {
  const items: Clash[] = [];
  return { items, sink: { review: async (c: Clash[]) => { items.push(...c); } } };
};
const send = async (db: Db = cloud) => {
  const set = await buildChangeSet(pc);
  const { items, sink } = collect();
  const res = await pushChanges(db, set, sink);
  return { set, items, res };
};

test("the actor reads as the person, then where and when in Nairobi time", () => {
  assert.equal(actorText("ann@x.c", "2026-12-28T11:05:00.000Z"), "ann@x.c (offline on the hospital PC, 2026-12-28 14:05)");
  assert.equal(actorText("ann@x.c", "2026-12-28T22:30:00.123456+00:00"), "ann@x.c (offline on the hospital PC, 2026-12-29 01:30)");
  assert.equal(BATCH, 100);
  assert.equal(TRAIL_PIECE, 500);
});

test("a change list that names a table the web app does not have is refused before anything is sent", async () => {
  let calls = 0;
  const spy: Db = { query: () => { calls++; return Promise.resolve([]); }, transaction: async () => { calls++; return []; } };
  const set: ChangeSet = {
    format: "kh-offline-changes/1", pc: "x", since: "2026-12-28T00:00:00.000Z", takeoverPos: 0, head: 0, logHead: 0, at: "2026-12-28T00:00:00.000Z",
    records: [{ kind: "delete", collection: "patients", table: 'patients"; drop table patients; --', id: 1, base: {}, actor: "a@x.c", at: "2026-12-28T00:00:00.000Z" }],
    skipped: [], trail: { log: [], changes: [] },
  };
  await assert.rejects(pushChanges(spy, set, collect().sink), /not a record table/);
  assert.equal(calls, 0);
});

test("a new record arrives whole, with the person's name on it, and sending it twice changes nothing", { skip }, async () => {
  await fresh();
  await takeOver(pc, "auto");
  const made = (await act("ann@x.c", `insert into patients (data) values ($1::jsonb) returning id`, [JSON.stringify({ mrn: "KH-900", name: "Amina" })]))[0];
  assert.ok(made.id > 1_000_000_000);
  const first = await send();
  assert.deepEqual([first.res.applied, first.res.same, first.res.clashes, first.items.length], [1, 0, 0, 0]);
  assert.deepEqual(await inCloud(made.id), { mrn: "KH-900", name: "Amina" });
  const stamps = async (db: PgSql) => (await db.query(`select extract(epoch from created_at)::text as c, extract(epoch from updated_at)::text as u from patients where id = $1`, [made.id]))[0];
  assert.deepEqual(await stamps(cloud), await stamps(pc)); // the times it was made and last changed travel with it
  const lines = await cloud.query(`select op, actor from audit_changes where collection = 'patients' and record_id = $1`, [String(made.id)]);
  assert.equal(lines.length, 1);
  assert.equal(lines[0].op, "create");
  assert.match(lines[0].actor, /^ann@x\.c \(offline on the hospital PC, \d{4}-\d\d-\d\d \d\d:\d\d\)$/);
  const summary = await cloud.query(`select detail from audit_log where action = 'offline.batch'`);
  assert.equal(summary.length, 1);
  assert.deepEqual([JSON.parse(summary[0].detail).batch, JSON.parse(summary[0].detail).of, JSON.parse(summary[0].detail).records], [1, 1, 1]);
  const again = await send();
  assert.deepEqual([again.res.applied, again.res.same, again.res.clashes], [0, 1, 0]);
  assert.equal((await cloud.query(`select count(*)::int as n from patients`))[0].n, 1);
  assert.equal((await cloud.query(`select count(*)::int as n from audit_changes where collection = 'patients'`))[0].n, 1);
});

test("different fields of one record both survive", { skip }, async () => {
  await fresh();
  await both(1, { name: "Amina", phone: "1" });
  await takeOver(pc, "auto");
  await patch("ann@x.c", 1, { name: "Amina Wanjiru" });
  await cloud.query(`update patients set data = data || '{"phone":"2"}'::jsonb where id = 1`);
  const { items, res } = await send();
  assert.deepEqual(await inCloud(1), { name: "Amina Wanjiru", phone: "2" });
  assert.deepEqual([res.applied, res.clashes, items.length], [1, 0, 0]);
});

test("the same field keeps the web app's value, and the PC's version goes to the list", { skip }, async () => {
  await fresh();
  await both(1, { name: "Amina", ward: "A" });
  await takeOver(pc, "auto");
  await patch("ann@x.c", 1, { name: "Pc Name", ward: "B" });
  await cloud.query(`update patients set data = data || '{"name":"Cloud Name"}'::jsonb where id = 1`);
  const { items, res } = await send();
  assert.deepEqual(await inCloud(1), { name: "Cloud Name", ward: "B" }); // the web app's name stays, the other key still goes in
  assert.deepEqual([res.applied, res.clashes], [1, 1]);
  assert.equal(items.length, 1);
  const c = items[0];
  assert.deepEqual([c.kind, c.collection, c.recordId, c.field, c.actor], ["field", "patients", "1", "name", "ann@x.c"]);
  assert.deepEqual([c.base, c.pc, c.cloud], ["Amina", "Pc Name", "Cloud Name"]);
  assert.ok(!Number.isNaN(Date.parse(c.at)));
  assert.match(c.why, /web app/i);
});

test("already there is not a clash", { skip }, async () => {
  await fresh();
  await both(1, { name: "Amina" });
  await takeOver(pc, "auto");
  await patch("ann@x.c", 1, { name: "Amy" });
  await cloud.query(`update patients set data = data || '{"name":"Amy"}'::jsonb where id = 1`);
  const before = (await cloud.query(`select count(*)::int as n from audit_changes`))[0].n;
  const { items, res } = await send();
  assert.deepEqual([res.applied, res.same, res.clashes, items.length], [0, 1, 0, 0]);
  assert.equal((await cloud.query(`select count(*)::int as n from audit_changes`))[0].n, before); // nothing was written
});

test("the web app deleted it: one clash and the record stays deleted", { skip }, async () => {
  await fresh();
  await both(1, { name: "Amina" });
  await takeOver(pc, "auto");
  await patch("ann@x.c", 1, { name: "Amy" });
  await cloud.query(`delete from patients where id = 1`);
  const { items } = await send();
  assert.equal(await inCloud(1), undefined);
  assert.equal(items.length, 1);
  assert.deepEqual([items[0].kind, items[0].field, items[0].pc], ["gone", null, { name: "Amy" }]);
});

test("deleting: removed when the web app did not touch it, kept when it did", { skip }, async () => {
  await fresh();
  await both(1, { name: "Amina", phone: "1" });
  await both(2, { name: "Baraka", phone: "1" });
  await takeOver(pc, "auto");
  await act("ann@x.c", `delete from patients where id in (1, 2)`);
  await cloud.query(`update patients set data = data || '{"phone":"9"}'::jsonb where id = 2`);
  const { items, res } = await send();
  assert.equal(await inCloud(1), undefined);
  assert.deepEqual(await inCloud(2), { name: "Baraka", phone: "9" });
  assert.deepEqual([res.applied, res.clashes], [1, 1]);
  assert.deepEqual([items[0].kind, items[0].recordId, items[0].pc, items[0].cloud], ["kept", "2", { name: "Baraka", phone: "1" }, { name: "Baraka", phone: "9" }]);
});

test("the same bed twice: that admission goes to the list and the rest of the batch still goes in", { skip }, async () => {
  await fresh();
  await cloud.query(`insert into admissions (id, data) values (1, '{"bedId":7,"patientId":1,"status":"Admitted"}'::jsonb)`);
  await takeOver(pc, "auto");
  await act("ann@x.c", `insert into patients (data) values ('{"name":"One"}'::jsonb)`);
  await act("ann@x.c", `insert into admissions (data) values ('{"bedId":7,"patientId":2,"status":"Admitted"}'::jsonb)`);
  await act("ann@x.c", `insert into patients (data) values ('{"name":"Two"}'::jsonb)`);
  const { items, res } = await send();
  assert.equal(items.length, 1);
  assert.equal(items[0].kind, "rejected");
  assert.equal(items[0].collection, "admissions");
  assert.match(items[0].why, /admissions_one_per_bed/);
  assert.ok(items[0].why.length <= 300);
  assert.deepEqual(items[0].pc, { bedId: 7, patientId: 2, status: "Admitted" });
  assert.deepEqual([res.applied, res.clashes], [2, 1]);
  assert.deepEqual((await cloud.query(`select data->>'name' as name from patients order by id`)).map((r) => r.name), ["One", "Two"]);
  assert.equal((await cloud.query(`select count(*)::int as n from admissions`))[0].n, 1);
});

test("a cut connection stops the push, and the next call carries on where the last one marked", { skip }, async () => {
  await fresh();
  await takeOver(pc, "auto");
  for (const n of ["One", "Two", "Three"]) await act("ann@x.c", `insert into patients (data) values ($1::jsonb)`, [JSON.stringify({ name: n })]);
  const set = await buildChangeSet(pc);
  let calls = 0;
  const flaky: Db = {
    query: (t, p) => cloud.query(t, p),
    transaction: async (qs) => {
      calls++;
      if (calls === 2) throw Object.assign(new Error("fetch failed"), { code: "ECONNRESET" });
      return cloud.transaction(qs);
    },
  };
  const marks: number[] = [];
  const sofar: { applied: number; same: number; clashes: number }[] = [];
  const mark = async (n: number, counts: { applied: number; same: number; clashes: number }) => { marks.push(n); sofar.push({ ...counts }); };
  await assert.rejects(pushChanges(flaky, set, collect().sink, { batchSize: 1, mark }), /fetch failed/);
  assert.deepEqual(marks, [1]);
  assert.equal((await cloud.query(`select count(*)::int as n from patients`))[0].n, 1);
  const rest = await pushChanges(flaky, set, collect().sink, { batchSize: 1, resume: 1, mark });
  assert.deepEqual(marks, [1, 2, 3, 4]); // three record batches, then the trail
  assert.deepEqual(sofar.at(-1), { applied: rest.applied, same: rest.same, clashes: rest.clashes }); // the count so far of this call comes with every mark
  assert.ok(sofar[2].applied >= sofar[1].applied && sofar[2].applied === sofar[3].applied);
  assert.equal(rest.batches, 3);
  const mine = async (db: PgSql) => (await db.query(`select id, data from patients order by id`)).map((r) => JSON.stringify(r));
  assert.deepEqual(await mine(cloud), await mine(pc)); // the cloud holds exactly what a clean run leaves, each record once
});

test("the PC's own trail goes in as pieces of 500, log lines first", { skip }, async () => {
  await fresh();
  const entry = (i: number) => ({ chain_pos: i, op: "create", collection: "patients", record_id: String(i) });
  const set: ChangeSet = {
    format: "kh-offline-changes/1", pc: "test-pc", since: "2026-12-28T00:00:00.000Z", takeoverPos: 0, head: 0, logHead: 0, at: "2026-12-28T00:00:00.000Z",
    records: [], skipped: [],
    trail: { log: Array.from({ length: 200 }, (_, i) => ({ chain_pos: i + 1, action: "offline.start" })), changes: Array.from({ length: 1000 }, (_, i) => entry(i + 1)) },
  };
  const res = await pushChanges(cloud, set, collect().sink);
  assert.equal(res.batches, 3);
  const lines = await cloud.query(`select actor, detail from audit_log where action = 'offline.trail' order by id`);
  const parts = lines.map((l) => JSON.parse(l.detail));
  assert.deepEqual(parts.map((p) => p.entries.length), [500, 500, 200]);
  assert.deepEqual(parts.map((p) => [p.piece, p.of, p.pc]), [[1, 3, "test-pc"], [2, 3, "test-pc"], [3, 3, "test-pc"]]);
  assert.equal(parts[0].entries[0].action, "offline.start");
  assert.equal(parts[0].entries[200].op, "create");
  assert.equal(lines[0].actor, "hospital PC (offline)");
  assert.equal((await cloud.query(`select count(*)::int as n from audit_log where action = 'offline.batch'`))[0].n, 0); // no records, no record batch
});

test("a very large value is compared by its fingerprint: both changed is a clash, only the PC is applied", { skip }, async () => {
  await fresh();
  await both(1, { name: "Amina", scan: "x".repeat(30000) });
  await both(2, { name: "Baraka", scan: "x".repeat(30000) });
  await takeOver(pc, "auto");
  await patch("ann@x.c", 1, { scan: "y".repeat(30000) });
  await patch("ann@x.c", 2, { scan: "y".repeat(30000) });
  await cloud.query(`update patients set data = data || jsonb_build_object('scan', repeat('z', 30000)) where id = 1`);
  const { items } = await send();
  assert.equal((await inCloud(1)).scan, "z".repeat(30000));
  assert.equal((await inCloud(2)).scan, "y".repeat(30000));
  assert.equal(items.length, 1);
  assert.equal(items[0].field, "scan");
  assert.equal((items[0].base as { omitted: number }).omitted > 20000, true);
  assert.equal(items[0].pc, "y".repeat(30000));
  assert.match((items[0].cloud as { sha256: string }).sha256, /^[0-9a-f]{64}$/);
});

const ROLE = "kh_pc_it";
/** The login lives for one test: its rights are in the cloud test database, the role itself is for the whole cluster. */
async function dropRole() {
  if ((await cloud.query(`select 1 from pg_roles where rolname = '${ROLE}'`)).length) {
    await cloud.query(`drop owned by ${ROLE}`);
    await cloud.query(`drop role ${ROLE}`);
  }
}

test("the PC's cloud login follows, takes numbers and sends offline work, and can do nothing else", { skip }, async () => {
  await fresh();
  await dropRole(); // one left by a run that was cut short
  const dbname = new URL(CLOUD!).pathname.slice(1);
  const statements = readFileSync("docs/offline/pc-role.sql", "utf8")
    .replace(/--.*$/gm, "")
    .replace(/\bkh_pc\b/g, ROLE)
    .replace(/\bkingdom_hospital\b/g, dbname)
    .replace("REPLACE-WITH-A-LONG-RANDOM-PASSWORD", "test-only-password")
    .split(";").map((s) => s.trim()).filter(Boolean);
  for (const s of statements) await cloud.query(s);
  const kc = pgConnect(`${CLOUD}&options=${encodeURIComponent(`-c role=${ROLE}`)}`);
  try {
    await cloud.query(`insert into patients (id, data) values (1, '{"name":"Amina"}'::jsonb), (2, '{"name":"Baraka"}'::jsonb)`);
    await copyAll(kc, pc);
    await cloud.query(`update patients set data = data || '{"phone":"1"}'::jsonb where id = 1`);
    await followOnce(kc, pc);
    assert.equal((await pc.query(`select data->>'phone' as p from patients where id = 1`))[0].p, "1");
    const block = await takeBlock(kc, NUMBERED[0]);
    assert.ok(block.last > block.first);

    await takeOver(pc, "auto");
    const made = (await act("ann@x.c", `insert into patients (data) values ('{"name":"Chidi"}'::jsonb) returning id`))[0].id;
    await patch("ann@x.c", 1, { name: "Amy" });
    await act("bea@x.c", `delete from patients where id = 2`);
    const { items, sink } = collect();
    const res = await pushChanges(kc, await buildChangeSet(pc), sink);
    assert.deepEqual([res.applied, res.clashes, items.length], [3, 0, 0]);
    assert.equal((await inCloud(made)).name, "Chidi");
    assert.equal((await inCloud(1)).name, "Amy");
    assert.equal(await inCloud(2), undefined);
    const actors = (await cloud.query(`select actor from audit_changes where actor like '%(offline on the hospital PC, %' order by id`)).map((r) => r.actor.split(" (")[0]);
    assert.deepEqual(actors, ["ann@x.c", "ann@x.c", "bea@x.c"]);
    assert.equal((await cloud.query(`select count(*)::int as n from audit_log where action = 'offline.batch'`))[0].n, 1);

    const refused: [string, string][] = [
      ["reading the web app's audit lines", `select * from audit_log`],
      ["reading old and new values", `select before from audit_changes`],
      ["changing a staff account", `update app_users set name = 'x'`],
      ["adding a staff account", `insert into app_users (email, name, role, password_hash) values ('z@x.c', 'Z', 'admin', 'x')`],
      ["removing a staff account", `delete from app_users`],
      ["changing a setting", `insert into app_config (key, value) values ('k', 'v')`],
      ["rewriting the change list", `update audit_changes set actor = 'x'`],
      ["removing audit lines", `delete from audit_log`],
      ["reading the SHA log", `select * from hie_log`],
      ["reading the mail log", `select * from email_log`],
      ["reading reset links", `select * from password_resets`],
      ["emptying a record table", `truncate patients`],
      ["dropping a record table", `drop table patients`],
    ];
    for (const [what, text] of refused) await assert.rejects(async () => kc.query(text), (e: any) => e.code === "42501", what);
  } finally {
    await kc.end();
  }
});
