import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { after, before, test } from "node:test";
import { copyAll } from "../lib/offline/copy";
import { getState, setState } from "../lib/offline/state";
import { copyTables, tableOfCollection } from "../lib/offline/tables";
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
  assert.equal((await pc.query("select count(*)::int as n from offline_state"))[0].n, 0);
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
