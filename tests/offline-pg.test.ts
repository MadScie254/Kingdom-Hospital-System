import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { after, before, test } from "node:test";
import { guard } from "../lib/server/db";
import { pgConnect, type PgSql } from "../lib/server/db-pg";
import { isLocalUrl, isNeonUrl } from "../scripts/connect";
import { holdDb, PC, reset } from "./helpers/offline-db";

const skip = !PC;
let s: PgSql;
let release: () => Promise<void>;
before(async () => {
  if (skip) return;
  release = await holdDb(PC!);
  s = pgConnect(PC!);
  await reset(s, ["db/schema.sql"]);
  await s.query("create table pg_t (n int)");
});
after(async () => {
  if (skip) return;
  await s.end();
  await release();
});

test("a query returns the rows as objects", { skip }, async () => assert.deepEqual(await s.query("select $1::int as n", [7]), [{ n: 7 }]));

test("a query waits until it is awaited", { skip }, async () => {
  const q = s.query("insert into pg_t values (1)");
  assert.equal((await s.query("select count(*)::int as n from pg_t"))[0].n, 0);
  await q;
  assert.equal((await s.query("select count(*)::int as n from pg_t"))[0].n, 1);
});

test("a transaction returns each statement's rows and commits them together", { skip }, async () => {
  const [a, b] = await s.transaction([s.query("insert into pg_t values (2) returning n"), s.query("select count(*)::int as n from pg_t")]);
  assert.deepEqual(a, [{ n: 2 }]);
  assert.deepEqual(b, [{ n: 2 }]);
});

test("a failing statement rolls everything back and keeps the error code", { skip }, async () => {
  await assert.rejects(s.transaction([s.query("insert into pg_t values (3)"), s.query("select 1 / 0")]), (e: any) => e.code === "22012");
  assert.equal((await s.query("select count(*)::int as n from pg_t where n = 3"))[0].n, 0);
});

test("the app's own guard fails the transaction for a user that does not exist", { skip }, async () => {
  await assert.rejects(s.transaction([guard(s as any, { uid: 999999, role: "admin" }) as any]), (e: any) => e.code === "22012");
});

test("addresses are told apart", () => {
  assert.equal(isNeonUrl("postgresql://u:p@ep-a-pooler.eu-central-1.aws.neon.tech/db"), true);
  assert.equal(isNeonUrl("postgresql://root@localhost/db?host=/var/run/postgresql"), false);
  assert.equal(isLocalUrl("postgresql://root@localhost/db?host=/var/run/postgresql"), true);
  assert.equal(isLocalUrl("postgresql://u:p@ep-a.neon.tech/db"), false);
});

test("the adapter loads pg with require, so the bundler keeps the module synchronous", () => {
  // A static import of pg makes Turbopack compile the module as async, and then require("./db-pg") in sql() returns a promise.
  const source = readFileSync("lib/server/db-pg.ts", "utf8");
  assert.doesNotMatch(source, /^import\s+(?!type\b)[^;]*from\s+["']pg["']/m);
  assert.match(source, /require\(["']pg["']\)/);
});
