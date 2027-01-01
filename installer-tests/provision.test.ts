import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { after, before, test } from "node:test";
import pg from "pg";
import { provisionDatabase, waitForDatabase } from "../lib/pc/provision";
import { split } from "../scripts/split-sql";

/** These tests run against the local PostgreSQL as its superuser and make their own role and databases, which they drop at the end. */
const CLOUD = process.env.PGTEST_CLOUD;
const skip = !(CLOUD && process.env.PGTEST_PC);

const suffix = randomBytes(4).toString("hex");
const role = `kh_it_app_${suffix}`;
const dbName = `kh_it_db_${suffix}`;
const refName = `kh_it_ref_${suffix}`;
const password = randomBytes(24).toString("hex");

let adminUrl = "";
let port = "";
const asRole = (db = dbName, pw = password) => `postgresql://${role}:${pw}@127.0.0.1:${port}/${db}`;

async function withClient<T>(url: string, fn: (c: pg.Client) => Promise<T>): Promise<T> {
  const client = new pg.Client({ connectionString: url });
  await client.connect();
  try {
    return await fn(client);
  } finally {
    await client.end();
  }
}

before(async () => {
  if (skip) return;
  const u = new URL(CLOUD!);
  u.pathname = "/postgres";
  adminUrl = u.toString();
  port = await withClient(adminUrl, async (c) => (await c.query("show port")).rows[0].port);
});

after(async () => {
  if (skip) return;
  await withClient(adminUrl, async (c) => {
    for (const name of [dbName, refName]) await c.query(`drop database if exists ${c.escapeIdentifier(name)} with (force)`);
    await c.query(`drop role if exists ${c.escapeIdentifier(role)}`);
  });
});

const tables = (url: string) =>
  withClient(url, async (c) => (await c.query("select table_name from information_schema.tables where table_schema = 'public' and table_type = 'BASE TABLE' order by 1")).rows.map((r) => r.table_name as string));

const runSetup = () => spawnSync("npx", ["tsx", "scripts/offline.ts", "setup"], { encoding: "utf8", timeout: 120_000, env: { ...process.env, LOCAL_DATABASE_URL: asRole(), KH_SQL_DIR: "db" } });

test("provisionDatabase makes a login role that is not a superuser, and a database it owns", { skip }, async () => {
  await provisionDatabase({ adminUrl, appRole: role, appPassword: password, dbName });
  await withClient(adminUrl, async (c) => {
    const r = (await c.query("select rolcanlogin, rolsuper, rolcreatedb, rolcreaterole, rolreplication, rolbypassrls from pg_roles where rolname = $1", [role])).rows[0];
    assert.deepEqual(r, { rolcanlogin: true, rolsuper: false, rolcreatedb: false, rolcreaterole: false, rolreplication: false, rolbypassrls: false });
    const d = (await c.query("select pg_get_userbyid(datdba) as owner, pg_encoding_to_char(encoding) as encoding, datcollate, datctype from pg_database where datname = $1", [dbName])).rows[0];
    assert.deepEqual(d, { owner: role, encoding: "UTF8", datcollate: "C", datctype: "C" });
  });
  const who = await withClient(asRole(), async (c) => (await c.query("select current_user as u, current_database() as d")).rows[0]);
  assert.deepEqual(who, { u: role, d: dbName }, "the role logs in with its password");
});

test("the engine's setup applies the whole schema as that role", { skip }, async () => {
  const run = runSetup();
  assert.equal(run.status, 0, `${run.stdout}\n${run.stderr}`.slice(-600));
  // The same two files applied by the superuser to a scratch database give the reference.
  await withClient(adminUrl, async (c) => void (await c.query(`create database ${c.escapeIdentifier(refName)}`)));
  const refUrl = adminUrl.replace("/postgres", `/${refName}`);
  await withClient(refUrl, async (c) => {
    for (const file of ["db/schema.sql", "db/offline.sql"]) for (const statement of split(readFileSync(file, "utf8"))) await c.query(statement);
  });
  const reference = await tables(refUrl);
  assert.ok(reference.length > 20, `the reference schema has ${reference.length} tables`);
  assert.deepEqual(await tables(asRole()), reference);
  const hash = await withClient(asRole(), async (c) => (await c.query("select length(crypt('x', gen_salt('bf'))) as n")).rows[0].n);
  assert.equal(hash, 60, "pgcrypto works for the app's role");
});

test("running it twice changes nothing", { skip }, async () => {
  const snapshot = () =>
    withClient(adminUrl, async (c) => ({
      roles: (await c.query("select oid, rolname, rolsuper from pg_roles where rolname = $1", [role])).rows,
      dbs: (await c.query("select oid, datname, pg_get_userbyid(datdba) as owner from pg_database where datname = $1", [dbName])).rows,
    }));
  const before = await snapshot();
  const tablesBefore = await tables(asRole());
  await provisionDatabase({ adminUrl, appRole: role, appPassword: password, dbName });
  assert.deepEqual(await snapshot(), before, "the same role and the same database");
  const again = runSetup();
  assert.equal(again.status, 0, `${again.stdout}\n${again.stderr}`.slice(-600));
  assert.deepEqual(await tables(asRole()), tablesBefore);
});

test("the role's password is set from the settings file every time", { skip }, async () => {
  const next = randomBytes(24).toString("hex");
  await provisionDatabase({ adminUrl, appRole: role, appPassword: next, dbName });
  await assert.rejects(withClient(asRole(), async () => {}), /password authentication failed/);
  await withClient(asRole(dbName, next), async (c) => void (await c.query("select 1")));
  await provisionDatabase({ adminUrl, appRole: role, appPassword: password, dbName });
  await withClient(asRole(), async (c) => void (await c.query("select 1")));
});

test("a role name or password with odd characters is quoted, not run as SQL", { skip }, async () => {
  const odd = `kh_it_odd_${suffix}`;
  const pw = `it's "quoted"; drop role ${role}; --`;
  try {
    await provisionDatabase({ adminUrl, appRole: odd, appPassword: pw, dbName: `${dbName}_odd` });
    await withClient(`postgresql://${odd}:${encodeURIComponent(pw)}@127.0.0.1:${port}/${dbName}_odd`, async (c) => void (await c.query("select 1")));
    await withClient(adminUrl, async (c) => assert.equal((await c.query("select 1 from pg_roles where rolname = $1", [role])).rowCount, 1, "the other role is still there"));
  } finally {
    await withClient(adminUrl, async (c) => {
      await c.query(`drop database if exists ${c.escapeIdentifier(`${dbName}_odd`)} with (force)`);
      await c.query(`drop role if exists ${c.escapeIdentifier(odd)}`);
    });
  }
});

test("waitForDatabase returns once the database answers, and gives up in plain words when it never does", { skip }, async () => {
  await waitForDatabase(adminUrl, 5000, 100);
  const started = Date.now();
  await assert.rejects(waitForDatabase("postgresql://nobody:nothing@127.0.0.1:1/postgres", 1200, 200), (e: unknown) => {
    assert.ok(e instanceof Error);
    assert.match(e.message, /did not answer within 1 second/);
    assert.doesNotMatch(e.message, /nothing@/, "no password in the message");
    return true;
  });
  assert.ok(Date.now() - started < 6000, "it gave up near the limit");
});
