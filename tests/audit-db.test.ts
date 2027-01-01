import assert from "node:assert/strict";
import { execFile, execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { before, describe, test } from "node:test";
import { promisify } from "node:util";
import { eventSql, logEvent } from "../lib/server/audit-events";
import { auditSql, parseAuditQuery } from "../lib/server/audit-read";
import { deleteRecord, guard, guardRead, updateRecord } from "../lib/server/db";
import { restorePlan, trailPlan } from "../lib/server/restore-plan";
import { HEAD_LINE, TRAIL_TABLES, archiveTrail, linesToLoad } from "../lib/server/trail-archive";
import { clearPlan, seedPlan } from "../scripts/db-plan";
import { split } from "../scripts/split-sql";

/**
 * The tamper-evident audit trail lives in the database, so it is checked on a real PostgreSQL.
 * Runs only when PGTEST_DB names a disposable local database that psql can reach:
 *   createdb kh_audit_it && PGTEST_DB=kh_audit_it npx tsx --test tests/audit-db.test.ts
 * It drops and rebuilds the schema audit_it in that database. Nothing else is touched.
 */
const DB = process.env.PGTEST_DB;
const env = { ...process.env, PGOPTIONS: "-c search_path=audit_it,public -c client_min_messages=warning" };
const psql = (sql: string): string =>
  execFileSync("psql", ["-X", "-q", "-d", DB!, "-v", "ON_ERROR_STOP=1", "-Atc", sql], { env, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
const rows = <T = any>(query: string): T[] => JSON.parse(psql(`select coalesce(json_agg(t), '[]') from (${query}) t`));
const count = (table: string) => Number(psql(`select count(*) from ${table}`));
/** Runs as one transaction, stamped with who is doing it, the way the app's writes are. */
const as = (actor: string, ...statements: string[]) => psql([`select set_config('app.actor', '${actor}', true)`, ...statements].join("; "));
const refused = (sql: string) => assert.throws(() => psql(sql), /cannot be changed or deleted/);
const verify = async (table: "audit_log" | "audit_changes") => {
  const { verifySql } = await import("../lib/server/audit-verify");
  return rows<{ checked: number; bad: number | null }>(verifySql(table))[0];
};
/** Hands back the text and values a function would send, so they can be run here against PostgreSQL. */
const asQuery = { query: (text: string, params: unknown[] = []) => ({ text, params }) } as any;
const literal = (v: unknown): string => (Array.isArray(v) ? `'{${v.join(",")}}'` : v === null || v === undefined ? "null" : typeof v === "number" ? String(v) : `'${String(v).replace(/'/g, "''")}'`);
const send = (q: any) => psql(`prepare q as ${q.text}; execute q(${q.params.map(literal).join(", ")})`);
const lastChange = () => rows(`select actor, collection, record_id, op, tx, before::jsonb as before, after::jsonb as after from audit_changes order by chain_pos desc limit 1`)[0];
const lastEntry = () => rows(`select * from audit_log order by chain_pos desc limit 1`)[0];

describe("audit trail in PostgreSQL", { skip: DB ? false : "set PGTEST_DB to a disposable local database" }, () => {
  before(() => {
    psql("drop schema if exists audit_it cascade; create schema audit_it");
    // the audit table as it was before this change, with two entries already in it
    psql(`create table audit_log (id bigserial primary key, at timestamptz not null default now(), actor text not null, action text not null, collection text, record_id text)`);
    psql(`insert into audit_log (actor, action, collection, record_id) values ('old@kh.test', 'create', 'patients', '1'), ('old@kh.test', 'update', 'patients', '1')`);
    for (const statement of split(readFileSync(new URL("../db/schema.sql", import.meta.url), "utf8"))) psql(statement);
    // a login that may read and write but owns nothing, like the hospital PC's cloud login
    psql(`do $$ begin if not exists (select 1 from pg_roles where rolname = 'audit_it_login') then create role audit_it_login nologin; end if; end $$`);
    psql(`grant audit_it_login to current_user; grant usage on schema audit_it to audit_it_login; grant select, insert, update, delete on all tables in schema audit_it to audit_it_login; grant usage on all sequences in schema audit_it to audit_it_login`);
  });

  /** Runs as that login. */
  const asOtherLogin = (...statements: string[]) => psql(["set role audit_it_login", ...statements].join("; "));

  test("entries written before the chain existed are chained, in their order, when the schema is applied", async () => {
    const all = rows(`select chain_pos, prev_hash, hash from audit_log order by id`);
    assert.equal(all.length, 2);
    assert.equal(all[0].prev_hash, null);
    assert.equal(all[1].prev_hash, all[0].hash);
    assert.deepEqual(await verify("audit_log"), { checked: 2, bad: null });
  });

  test("applying the schema a second time changes nothing", () => {
    const before_ = rows(`select id, hash from audit_log order by id`);
    for (const statement of split(readFileSync(new URL("../db/schema.sql", import.meta.url), "utf8"))) psql(statement);
    assert.deepEqual(rows(`select id, hash from audit_log order by id`), before_);
  });

  test("adding a record keeps the whole of what was added, and who added it", () => {
    as("nurse@kh.test", `insert into patients (data) values ('{"name":"Amina","phone":"0700","age":"30"}')`);
    const c = lastChange();
    assert.equal(c.op, "create");
    assert.equal(c.collection, "patients");
    assert.equal(c.actor, "nurse@kh.test");
    assert.equal(c.before, null);
    assert.deepEqual(c.after, { name: "Amina", phone: "0700", age: "30" });
  });

  test("a change keeps only what changed, before and after, and joins the action in the same transaction", () => {
    as("doctor@kh.test",
      `update patients set data = data || '{"phone":"0711"}' where data->>'name' = 'Amina'`,
      `insert into audit_log (actor, action, collection, record_id) values ('doctor@kh.test', 'update', 'patients', '1')`);
    const c = lastChange();
    assert.equal(c.op, "update");
    assert.deepEqual(c.before, { phone: "0700" });
    assert.deepEqual(c.after, { phone: "0711" });
    assert.equal(c.actor, "doctor@kh.test");
    assert.equal(c.tx, lastEntry().tx);
    assert.equal(lastEntry().actor, "doctor@kh.test");
  });

  test("saving the same values again adds no change", () => {
    const n = count("audit_changes");
    as("doctor@kh.test", `update patients set data = data || '{"phone":"0711"}', updated_at = now() where data->>'name' = 'Amina'`);
    assert.equal(count("audit_changes"), n);
  });

  test("a key added or removed is part of the change", () => {
    as("a@kh.test", `update patients set data = (data - 'age') || '{"village":"Malaha"}' where data->>'name' = 'Amina'`);
    const c = lastChange();
    assert.deepEqual(c.before, { age: "30", village: null });
    assert.deepEqual(c.after, { age: null, village: "Malaha" });
  });

  test("deleting keeps the whole record as it was", () => {
    as("admin@kh.test", `insert into expenses (data) values ('{"item":"Fuel","amount":500}')`);
    as("admin@kh.test", `delete from expenses where data->>'item' = 'Fuel'`);
    const c = lastChange();
    assert.equal(c.op, "delete");
    assert.equal(c.collection, "expenses");
    assert.deepEqual(c.before, { item: "Fuel", amount: 500 });
    assert.equal(c.after, null);
  });

  test("a table with two words in its name is recorded by the name the app uses", () => {
    as("lab@kh.test", `insert into lab_orders (data) values ('{"testId":1}')`);
    assert.equal(lastChange().collection, "labOrders");
  });

  test("a write that did not say who made it is recorded as such, not left blank", () => {
    psql(`insert into departments (data) values ('{"name":"Dental"}')`);
    assert.equal(lastChange().actor, "not recorded");
  });

  test("a very large value is recorded by its size and fingerprint, not copied", () => {
    as("admin@kh.test", `insert into documents (data) values (jsonb_build_object('name', 'scan', 'file', repeat('x', 50000)))`);
    const file = lastChange().after.file;
    assert.equal(file.omitted, 50002);
    assert.match(file.sha256, /^[0-9a-f]{64}$/);
  });

  test("staff account changes never carry the password hash, and a sign-in time alone is not a change", () => {
    as("admin@kh.test", `insert into app_users (email, name, role, password_hash) values ('new@kh.test', 'New', 'staff', crypt('secret-one', gen_salt('bf', 4)))`);
    const made = lastChange();
    assert.equal(made.collection, "app_users");
    assert.equal(made.after.password_hash, undefined);
    assert.equal(made.after.email, "new@kh.test");
    as("admin@kh.test", `update app_users set password_hash = crypt('secret-two', gen_salt('bf', 4)), role = 'admin' where email = 'new@kh.test'`);
    const c = lastChange();
    assert.deepEqual(c.before, { role: "staff", password: "set" });
    assert.deepEqual(c.after, { role: "admin", password: "changed" });
    assert.doesNotMatch(JSON.stringify(rows(`select before, after from audit_changes`)), /\$2[abxy]\$|password_hash/);
    const n = count("audit_changes");
    psql(`update app_users set last_login_at = now() where email = 'new@kh.test'`);
    assert.equal(count("audit_changes"), n);
  });

  test("the trail cannot be changed, deleted or emptied", () => {
    for (const table of ["audit_log", "audit_changes"]) {
      refused(`update ${table} set actor = 'someone else'`);
      refused(`delete from ${table}`);
      refused(`truncate ${table}`);
    }
  });

  test("every entry is linked to the one before it, also when one statement writes many", async () => {
    as("a@kh.test", `insert into symptoms (data) select jsonb_build_object('name', 'S' || g) from generate_series(1, 25) g`);
    as("a@kh.test", `insert into audit_log (actor, action, collection, record_id) select 'a@kh.test', 'create', 'symptoms', g::text from generate_series(1, 25) g`);
    assert.deepEqual(await verify("audit_log"), { checked: count("audit_log"), bad: null });
    assert.deepEqual(await verify("audit_changes"), { checked: count("audit_changes"), bad: null });
    assert.ok(count("audit_changes") >= 25);
  });

  test("a change that wrote no line of its own still gets one, once for the whole transaction", () => {
    as("hie@kh.test", `insert into holidays (data) values ('{"name":"A"}'), ('{"name":"B"}')`);
    const e = lastEntry();
    assert.deepEqual([e.actor, e.action, e.collection], ["hie@kh.test", "create", "holidays"]);
    assert.equal(rows(`select 1 from audit_log where tx = ${e.tx}`).length, 1);
    assert.equal(rows(`select 1 from audit_changes where tx = ${e.tx}`).length, 2);
    const n = count("audit_log");
    as("hie@kh.test", `update holidays set data = data || '{"note":"x"}' where data->>'name' = 'A'`, `insert into audit_log (actor, action, collection, record_id) values ('hie@kh.test', 'update', 'holidays', '1')`);
    assert.equal(count("audit_log"), n + 1);
  });

  test("what a new line says about its own time and place is ignored", () => {
    const last = lastEntry();
    psql(`insert into audit_log (id, at, actor, action, chain_pos, prev_hash, hash) values (99999, '2001-01-01', 'x@kh.test', 'backdated', 1, 'f', repeat('b', 64))`);
    const forced = lastEntry();
    assert.equal(forced.id, 99999);
    assert.equal(forced.chain_pos, last.chain_pos + 1);
    assert.equal(forced.prev_hash, last.hash);
    assert.notEqual(forced.hash, "b".repeat(64));
    assert.doesNotMatch(forced.at, /^2001/);
  });

  test("a bulk load records no changes, and lines put back by a restore keep their own chain", async () => {
    const changes = count("audit_changes");
    const last = lastEntry();
    psql(`select set_config('app.bulk_load', 'on', true); insert into holidays (data) values ('{"name":"Restored"}')`);
    assert.equal(count("audit_changes"), changes);
    assert.equal(lastEntry().id, last.id);
    psql(`select set_config('app.bulk_load', 'on', true); insert into audit_log (id, at, actor, action, chain_pos, prev_hash, hash) values (100000, now(), 'x@kh.test', 'restored', ${last.chain_pos + 1000}, '${last.hash}', repeat('a', 64))`);
    assert.equal(rows(`select hash from audit_log where id = 100000`)[0].hash, "a".repeat(64));
    // a line whose hash does not match what it says is found, however it got there
    assert.equal((await verify("audit_log")).bad, last.chain_pos + 1000);
    psql(`alter table audit_log disable trigger user; delete from audit_log where id = 100000; alter table audit_log enable trigger user`);
    assert.equal((await verify("audit_log")).bad, null);
  });

  test("a login that does not own the trail cannot switch the recording off or forge a line", () => {
    const changes = count("audit_changes");
    const lines = count("audit_log");
    const quiet = `set app.bulk_load = 'on'`;
    assert.throws(() => asOtherLogin(quiet, `insert into holidays (data) values ('{"name":"Unrecorded"}')`), /Only the owner of the audit trail/);
    assert.throws(
      () => asOtherLogin(quiet, `insert into audit_log (id, at, actor, action, chain_pos, prev_hash, hash) values (100001, '2001-01-01', 'x@kh.test', 'backdated', 999999, 'f', repeat('c', 64))`),
      /Only the owner of the audit trail/,
    );
    assert.equal(count("audit_changes"), changes);
    assert.equal(count("audit_log"), lines);
    assert.equal(count(`holidays where data->>'name' = 'Unrecorded'`), 0);
  });

  test("temporary tables with the trail's names cannot catch the record of a change", async () => {
    const changes = count("audit_changes");
    const lines = count("audit_log");
    asOtherLogin(
      "create temp table audit_changes (like audit_it.audit_changes including defaults)",
      "create temp table audit_log (like audit_it.audit_log including defaults)",
      `insert into holidays (data) values ('{"name":"Seen"}')`,
    );
    assert.equal(count("audit_changes"), changes + 1);
    assert.equal(count("audit_log"), lines + 1);
    assert.equal((await verify("audit_changes")).bad, null);
    assert.equal((await verify("audit_log")).bad, null);
  });

  test("a temporary table with the trail's name does not make a login its owner", () => {
    assert.throws(
      () => asOtherLogin("create temp table audit_log (id int)", `set app.bulk_load = 'on'`, `insert into holidays (data) values ('{"name":"Unrecorded"}')`),
      /Only the owner of the audit trail/,
    );
  });

  test("writes made at the same moment are chained one after another and none is lost to a deadlock", async () => {
    as("a@kh.test", `insert into patients (data) values ('{"name":"Busy","n":0}')`);
    const run = promisify(execFile);
    const bump = `update patients set data = data || jsonb_build_object('n', (data->>'n')::int + 1) where data->>'name' = 'Busy'`;
    const line = `insert into audit_log (actor, action, collection, record_id) values ('a@kh.test', 'update', 'patients', '1')`;
    // half write their own line in the same transaction, as the app does; half are a lone statement
    const scripts = Array.from({ length: 16 }, (_, i) => (i % 2 ? bump : [`select set_config('app.actor', 'a@kh.test', true)`, bump, `select pg_sleep(0.02)`, line].join("; ")));
    await Promise.all(scripts.map((sql) => run("psql", ["-X", "-q", "-d", DB!, "-v", "ON_ERROR_STOP=1", "-Atc", sql], { env })));
    assert.equal(rows(`select data->>'n' as n from patients where data->>'name' = 'Busy'`)[0].n, "16");
    assert.deepEqual(await verify("audit_log"), { checked: count("audit_log"), bad: null });
    assert.deepEqual(await verify("audit_changes"), { checked: count("audit_changes"), bad: null });
  });

  test("changing or deleting a record that is not there writes no line", () => {
    const n = count("audit_log");
    assert.equal(send(updateRecord(asQuery, "patients", 999999, { phone: "1" }, "a@kh.test")), "");
    assert.equal(send(deleteRecord(asQuery, "patients", 999999, "a@kh.test")), "");
    assert.equal(count("audit_log"), n);
  });

  test("changing and deleting a record write one line each, naming it", () => {
    as("a@kh.test", `insert into advice (data) values ('{"name":"Rest"}')`);
    const id = Number(rows(`select id from advice`)[0].id);
    const n = count("audit_log");
    assert.match(send(updateRecord(asQuery, "advice", id, { name: "Rest more" }, "a@kh.test")), /Rest more/);
    assert.equal(send(deleteRecord(asQuery, "advice", id, "a@kh.test")), String(id));
    assert.deepEqual(rows(`select action, collection, record_id from audit_log order by chain_pos desc limit 2`), [
      { action: "delete", collection: "advice", record_id: String(id) },
      { action: "update", collection: "advice", record_id: String(id) },
    ]);
    assert.equal(count("audit_log"), n + 2);
  });

  test("the guard statements run on PostgreSQL and turn away an out of date session", () => {
    const id = Number(rows(`select id from app_users where email = 'new@kh.test'`)[0].id);
    for (const make of [guard, guardRead]) {
      send(make(asQuery, { uid: id, role: "admin", sv: 0 }));
      assert.throws(() => send(make(asQuery, { uid: id, role: "admin", sv: 5 })), /division by zero/);
    }
  });

  test("an event that repeats is written once in its window, and every time without one", () => {
    const n = count("audit_log");
    const seen = { actor: "n@kh.test", action: "patient.view", collection: "patients", recordId: 1, detail: "file" };
    send(eventSql(seen, 10));
    send(eventSql(seen, 10));
    assert.equal(count("audit_log"), n + 1);
    send(eventSql({ ...seen, detail: "lab report" }, 10));
    send(eventSql({ ...seen, recordId: 2 }, 10));
    assert.equal(count("audit_log"), n + 3);
    send(eventSql(seen));
    assert.equal(count("audit_log"), n + 4);
  });

  test("the trail's own page query runs on PostgreSQL and brings each entry's changes", () => {
    as("page@kh.test", `insert into expenses (data) values ('{"item":"Gloves","amount":90}')`);
    for (const [role, shows] of [["admin", true], ["accounts", true]] as const) {
      const q = auditSql(parseAuditQuery(new URLSearchParams("q=page@kh.test&limit=5"), role)).rows;
      const [first] = rows(`select * from (${q.text.replace(/\$(\d+)/g, (_, n) => literal(q.params[Number(n) - 1]))}) page`);
      assert.equal(first.actor, "page@kh.test");
      assert.equal(first.changes.length, shows ? 1 : 0);
      assert.equal(first.changes[0].after.item, "Gloves");
    }
    as("page@kh.test", `insert into advice (data) values ('{"name":"Walk"}')`);
    const money = auditSql(parseAuditQuery(new URLSearchParams("q=page@kh.test&limit=5"), "accounts")).rows;
    assert.equal(rows(`select * from (${money.text.replace(/\$(\d+)/g, (_, n) => literal(money.params[Number(n) - 1]))}) page`).length, 1);
  });

  // ---------- copying the trail out, and putting it back ----------
  const fill = (text: string, params: unknown[] = []) => text.replace(/\$(\d+)/g, (_, n) => literal(params[Number(n) - 1]));
  const run = (plan: { text: string; params: unknown[] }[]) => psql(plan.map((q) => fill(q.text, q.params)).join("; "));
  const query = async (text: string, params: unknown[] = []) => rows(fill(text, params));
  const store = () => {
    const kv = new Map<string, string>();
    return { kv, get: async (k: string) => kv.get(k) ?? null, put: async (k: string, v: string) => { kv.set(k, v); } };
  };
  const off = (sql: string) => psql(`alter table audit_log disable trigger user; alter table audit_changes disable trigger user; ${sql}; alter table audit_log enable trigger user; alter table audit_changes enable trigger user`);

  test("a lost database gets its records back, and the whole trail still sealed", async () => {
    const copy = store();
    assert.equal((await archiveTrail(query, copy, () => 7)).lines, count("audit_log") + count("audit_changes"));
    as("a@kh.test", `insert into advice (data) values ('{"name":"Since the last copy"}')`);
    assert.equal((await archiveTrail(query, copy, () => 7)).lines, 2);
    const copied = (table: string) => [...copy.kv].filter(([k]) => k.includes(`/${table}/`)).flatMap(([, v]) => JSON.parse(v));
    const missing = (table: "audit_log" | "audit_changes") => linesToLoad(copied(table), rows(HEAD_LINE(table))[0]);
    // a database that still has its trail is missing nothing
    assert.deepEqual([missing("audit_log"), missing("audit_changes")], [[], []]);

    const records = new Map(["patients", "advice"].map((t) => [t, rows(`select * from ${t}`)]));
    const [lines, changes, people] = [count("audit_log"), count("audit_changes"), count("patients")];
    off(`truncate audit_log, audit_changes`);
    psql(`truncate patients, advice`);
    for (const table of TRAIL_TABLES) for (const piece of trailPlan(table, missing(table)!, 5)) run(piece);
    run(restorePlan(records, "backup of 2026-12-20"));

    assert.equal(count("patients"), people);
    assert.equal(count("audit_changes"), changes, "putting records back is not a change");
    assert.deepEqual(await verify("audit_log"), { checked: lines + 1, bad: null });
    assert.deepEqual(await verify("audit_changes"), { checked: changes, bad: null });
    assert.equal(lastEntry().action, "data.restore");
    as("a@kh.test", `insert into advice (data) values ('{"name":"After"}')`);
    assert.equal((await verify("audit_log")).bad, null);
    assert.equal((await verify("audit_changes")).bad, null);
  });

  test("the same opening reported twice at the same moment is written once", async () => {
    const start = (plan: { text: string; params: unknown[] }[]) =>
      promisify(execFile)("psql", ["-X", "-q", "-d", DB!, "-v", "ON_ERROR_STOP=1", "-Atc", plan.map((q) => fill(q.text, q.params)).join("; ")], { env });
    const s = {
      query: (text: string, params: unknown[] = []) => {
        const q = { text, params, then: (ok: (v: unknown) => unknown, no: (e: unknown) => unknown) => start([q]).then(ok, no) };
        return q;
      },
      transaction: (plan: { text: string; params: unknown[] }[]) => start(plan),
    } as any;
    const n = count("audit_log");
    // both reports are made to wait on the trail's lock, so they are certain to overlap
    const holder = start([{ text: "select pg_advisory_xact_lock(hashtext('kh_audit'))", params: [] }, { text: "select pg_sleep(1.5)", params: [] }]);
    await new Promise((done) => setTimeout(done, 400));
    const seen = { actor: "twice@kh.test", action: "patient.view", collection: "patients", recordId: 7, detail: "file" };
    await Promise.all([holder, logEvent(s, seen, { onceInMinutes: 10 }), logEvent(s, seen, { onceInMinutes: 10 })]);
    assert.equal(count("audit_log"), n + 1);
  });

  test("lines from a backup made before the seals keep their times when they are put back", async () => {
    const old = [{ id: 200000, at: "2026-01-05T08:30:00.000Z", actor: "old@kh.test", action: "update", collection: "patients", record_id: "1" }];
    for (const piece of trailPlan("audit_log", old, 10)) run(piece);
    const [line] = rows(`select to_char(at at time zone 'UTC', 'YYYY-MM-DD HH24:MI') as at, hash from audit_log where id = 200000`);
    assert.equal(line.at, "2026-01-05 08:30");
    assert.ok(line.hash, "sealed on the way in");
    assert.equal((await verify("audit_log")).bad, null);
  });

  test("clearing the records keeps the trail and says so, and loading sample data is one line", async () => {
    const lines = count("audit_log");
    run(clearPlan());
    assert.equal(count("patients"), 0);
    assert.equal(count("audit_log"), lines + 1);
    assert.equal(lastEntry().action, "data.clear");
    const changes = count("audit_changes");
    run(seedPlan({ patients: [{ id: 1, name: "Sample" }] }));
    assert.equal(count("patients"), 1);
    assert.equal(count("audit_changes"), changes);
    assert.equal(lastEntry().action, "data.seed");
    assert.equal((await verify("audit_log")).bad, null);
  });

  test("an entry changed or removed behind the database's back is found", async () => {
    const [second, third] = rows(`select id, chain_pos, actor from audit_log order by chain_pos offset 1 limit 2`);
    const off = (sql: string) => psql(`alter table audit_log disable trigger user; ${sql}; alter table audit_log enable trigger user`);
    off(`update audit_log set actor = 'forged@kh.test' where id = ${second.id}`);
    assert.equal((await verify("audit_log")).bad, second.chain_pos);
    off(`update audit_log set actor = '${second.actor}' where id = ${second.id}`);
    assert.equal((await verify("audit_log")).bad, null);
    off(`delete from audit_log where id = ${second.id}`);
    assert.equal((await verify("audit_log")).bad, third.chain_pos);
  });
});
