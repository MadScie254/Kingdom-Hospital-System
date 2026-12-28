import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { buildChangeSet, foldLines, type Line } from "../lib/offline/changes";
import { takeOver } from "../lib/offline/switch";
import { pgConnect, type PgSql } from "../lib/server/db-pg";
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

/** A record that was there when the outage began: put in with the audit trail switched off, so it has no line. */
const seed = async (data: Record<string, unknown>, id?: number) =>
  (await pc.transaction([
    pc.query(`select set_config('app.bulk_load', 'on', true)`),
    pc.query(`insert into patients (${id ? "id, " : ""}data) values (${id ? "$2, " : ""}$1::jsonb) returning id`, id ? [JSON.stringify(data), id] : [JSON.stringify(data)]),
  ]))[1][0].id as number;

const patch = (actor: string, id: number, data: Record<string, unknown>) =>
  act(actor, `update patients set data = data || $2::jsonb, updated_at = now() where id = $1`, [id, JSON.stringify(data)]);

test("a record made offline is one insert with its final data and the last editor, and one made and deleted offline is nothing", { skip }, async () => {
  await fresh();
  await takeOver(pc, "auto");
  const id = (await act("ann@x.c", `insert into patients (data) values ($1::jsonb) returning id`, [JSON.stringify({ name: "Amina", phone: "1" })]))[0].id;
  await patch("bea@x.c", id, { phone: "2" });
  const gone = (await act("ann@x.c", `insert into patients (data) values ('{"name":"Temp"}'::jsonb) returning id`))[0].id;
  await act("ann@x.c", `delete from patients where id = $1`, [gone]);
  const set = await buildChangeSet(pc);
  assert.equal(set.format, "kh-offline-changes/1");
  assert.equal(set.records.length, 1);
  const r = set.records[0];
  assert.equal(r.kind, "insert");
  assert.equal(r.id, id);
  assert.equal(r.table, "patients");
  assert.equal(r.collection, "patients");
  assert.equal(r.actor, "bea@x.c");
  if (r.kind === "insert") {
    assert.deepEqual(r.row.data, { name: "Amina", phone: "2" });
    assert.equal(r.row.id, id);
    assert.ok(r.row.created_at && r.row.updated_at);
  }
});

test("a record that was there is one update with what each changed key held before and holds now", { skip }, async () => {
  await fresh();
  const id = await seed({ name: "Amina", phone: "1", ward: "A" });
  const back = await seed({ name: "Baraka" });
  await takeOver(pc, "auto");
  await patch("ann@x.c", id, { name: "Amy" });
  await patch("bea@x.c", id, { name: "Amina Wanjiru", phone: "2", nick: "A" });
  await act("bea@x.c", `update patients set data = data - 'ward' where id = $1`, [id]);
  await patch("ann@x.c", back, { name: "Other" }); // changed and changed back: no net change
  await patch("ann@x.c", back, { name: "Baraka" });
  const set = await buildChangeSet(pc);
  assert.equal(set.records.length, 1);
  const r = set.records[0];
  assert.equal(r.kind, "update");
  if (r.kind !== "update") return;
  assert.equal(r.id, id);
  assert.deepEqual(r.base, { name: "Amina", phone: "1", nick: null, ward: "A" }); // the first thing each key held, an absent key as null
  assert.deepEqual(r.set, { name: "Amina Wanjiru", phone: "2", nick: "A" });
  assert.deepEqual(r.remove, ["ward"]);
  assert.equal(r.actor, "bea@x.c");
});

test("a record that was edited and then deleted is one delete holding the record as it was when the outage began", { skip }, async () => {
  await fresh();
  const id = await seed({ name: "Amina", phone: "1" });
  const asBefore = (await pc.query(`select audit_doc(data) as d from patients where id = $1`, [id]))[0].d;
  await takeOver(pc, "auto");
  await patch("ann@x.c", id, { name: "Amy", nick: "A" });
  await act("bea@x.c", `delete from patients where id = $1`, [id]);
  const set = await buildChangeSet(pc);
  assert.equal(set.records.length, 1);
  const r = set.records[0];
  assert.equal(r.kind, "delete");
  if (r.kind === "delete") assert.deepEqual(r.base, asBefore);
  assert.equal(r.actor, "bea@x.c");
});

test("a very large value is sent whole but compared by the fingerprint the change list kept", { skip }, async () => {
  await fresh();
  const id = await seed({ name: "Amina", scan: "x".repeat(30000) });
  await takeOver(pc, "auto");
  await patch("ann@x.c", id, { scan: "y".repeat(30000) });
  const r = (await buildChangeSet(pc)).records[0];
  assert.equal(r.kind, "update");
  if (r.kind !== "update") return;
  assert.equal(r.set.scan, "y".repeat(30000));
  const was = r.base.scan as { omitted: number; sha256: string };
  assert.ok(was.omitted > 20000);
  assert.match(was.sha256, /^[0-9a-f]{64}$/);
});

test("lines from before the take-over are ignored, and the head and the trail say where the work ends", { skip }, async () => {
  await fresh();
  await act("ann@x.c", `insert into patients (data) values ('{"name":"Before"}'::jsonb)`);
  const { since } = await takeOver(pc, "auto");
  await act("bea@x.c", `insert into patients (data) values ('{"name":"After"}'::jsonb)`);
  const set = await buildChangeSet(pc);
  assert.equal(set.since, since);
  assert.equal(set.takeoverPos, 1);
  assert.equal(set.head, 2);
  assert.equal(set.records.length, 1);
  const only = set.records[0];
  assert.equal(only.kind, "insert");
  assert.equal(only.kind === "insert" ? only.row.data.name : null, "After");
  assert.equal(set.trail.changes.length, 1);
  const top = (await pc.query(`select max(chain_pos)::int as m from audit_log`))[0].m;
  assert.equal(set.logHead, top);
  const actions = set.trail.log.map((l) => l.action);
  assert.ok(actions.includes("offline.start"));
  assert.equal(set.trail.log.every((l) => Number(l.chain_pos) > 1), true); // none from before the take-over
  assert.ok(set.pc.length > 0);
  assert.ok(!Number.isNaN(Date.parse(set.at)));
});

test("a staff account change is listed as skipped and never sent", { skip }, async () => {
  await fresh();
  await takeOver(pc, "auto");
  await act("root@x.c", `insert into app_users (email, name, role, password_hash) values ('n@x.c', 'N', 'admin', crypt('pw', gen_salt('bf', 4)))`);
  const set = await buildChangeSet(pc);
  assert.equal(set.records.length, 0);
  assert.equal(set.skipped.length, 1);
  assert.equal(set.skipped[0].collection, "app_users");
});

test("without a take-over there is no offline work to read", { skip }, async () => {
  await fresh();
  await assert.rejects(buildChangeSet(pc), /has not taken over/);
});

const line = (pos: number, op: Line["op"], before: unknown, after: unknown, id = "7", collection = "patients"): Line => ({
  chain_pos: pos, at: `2026-12-28T0${pos}:00:00Z`, actor: `u${pos}@x.c`, collection, record_id: id, op,
  before: before === null ? null : JSON.stringify(before), after: after === null ? null : JSON.stringify(after),
});

test("folding undoes the earlier edits from the deleted record's last state, and a key that was absent comes out absent", () => {
  const lines = [line(1, "update", { name: "A", nick: null }, { name: "B", nick: "x" }), line(2, "update", { name: "B" }, { name: "C" }), line(3, "delete", { name: "C", nick: "x", z: 9 }, null)];
  const { records, skipped } = foldLines(lines, new Map());
  assert.deepEqual(skipped, []);
  assert.equal(records.length, 1);
  assert.deepEqual(records[0].kind === "delete" ? records[0].base : null, { name: "A", z: 9 });
  assert.equal(records[0].actor, "u3@x.c");
});

test("folding skips a collection it cannot map and a record that vanished without a recorded delete", () => {
  const lines = [line(1, "create", null, { a: 1 }, "3", "nowhere"), line(2, "update", { a: 1 }, { a: 2 }, "9")];
  const { records, skipped } = foldLines(lines, new Map());
  assert.equal(records.length, 0);
  assert.deepEqual(skipped.map((s) => [s.collection, s.record_id]).sort(), [["nowhere", "3"], ["patients", "9"]]);
});
