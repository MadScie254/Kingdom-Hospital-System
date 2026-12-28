import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import pg from "pg";
import { TABLE } from "../lib/collections";
import { probeDb } from "../lib/offline/probe";
import { finishStatements, KEYS, resumeOffline, startReturn, takeOver } from "../lib/offline/switch";
import { getState, setState } from "../lib/offline/state";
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
  await setState(pc, "mode", "returning");
  const done = finishStatements({ applied: 4, same: 1, toCheck: 2 }, new Date("2026-12-28T12:00:00Z"));
  await pc.transaction(done.map((s) => pc.query(s.text, s.params)));
  assert.equal(await getState(pc, "mode"), "following");
  for (const key of [KEYS.reason, KEYS.since, KEYS.takeoverPos, KEYS.takeoverLogPos, KEYS.pushHead, KEYS.pushNext]) assert.equal(await getState(pc, key), null, key);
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
