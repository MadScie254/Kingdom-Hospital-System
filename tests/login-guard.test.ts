import assert from "node:assert/strict";
import { after, before, beforeEach, describe, test } from "node:test";
import { POST as login } from "../app/api/login/route";
import { sourceOf } from "../lib/server/client-ip";
import { pgConnect, type PgSql } from "../lib/server/db-pg";
import { CLOUD, holdDb, reset } from "./helpers/offline-db";

const REAL = "Real-Password-123!";

test("an IPv6 caller is counted by its /64, an IPv4 caller by its address", () => {
  assert.equal(sourceOf("197.232.1.9"), "197.232.1.9");
  assert.equal(sourceOf("::ffff:197.232.1.9"), "197.232.1.9");
  assert.equal(sourceOf("2c0f:fe38:2400:1:aaaa:bbbb:cccc:dddd"), "2c0f:fe38:2400:1::/64");
  assert.equal(sourceOf("2C0F:FE38:2400:0001::5"), "2c0f:fe38:2400:1::/64");
  assert.equal(sourceOf("2c0f:fe38::7"), "2c0f:fe38:0:0::/64");
  assert.equal(sourceOf(""), "");
});

describe("sign-in lockout in PostgreSQL", { skip: CLOUD ? false : "set PGTEST_CLOUD to a disposable local database" }, () => {
  let db: PgSql;
  let release: () => Promise<void>;

  /** The status of one sign-in from one address, sent the way the web host sends it. */
  const attempt = async (email: string, password: string, ip: string) => {
    const headers = { "content-type": "application/json", "x-requested-with": "kh", "cf-connecting-ip": ip };
    const res = await login(new Request("http://kh.test/api/login", { method: "POST", headers, body: JSON.stringify({ email, password }) }), {} as any);
    return res.status;
  };
  const times = async (n: number, make: (i: number) => Promise<number>) => {
    const seen: number[] = [];
    for (let i = 0; i < n; i++) seen.push(await make(i));
    return seen;
  };
  const tally = (statuses: number[]) => Object.fromEntries([...new Set(statuses)].sort().map((s) => [s, statuses.filter((x) => x === s).length]));

  before(async () => {
    release = await holdDb(CLOUD!);
    process.env.DATABASE_URL = CLOUD;
    process.env.AUTH_SECRET = "a".repeat(40);
    process.env.NEXT_PUBLIC_KH_OFFLINE_PC = "1"; // the driver for a local PostgreSQL; sign-in is the same code
    delete process.env.VERCEL;
    db = pgConnect(CLOUD!);
    await reset(db, ["db/schema.sql", "db/offline.sql"]);
    for (const name of ["amina", "baraka", "chidi", "dalia", "eve", "femi", "gift"])
      await db.query(`insert into app_users (email, name, role, password_hash) values ($1, $2, 'nurse', crypt($3, gen_salt('bf', 4)))`, [`${name}@kh.test`, name, REAL]);
  });

  beforeEach(async () => {
    await db.query("delete from login_attempts");
  });

  after(async () => {
    await db.end();
    await release();
  });

  test("wrong passwords sent all at once are still stopped at five", async () => {
    const statuses = await Promise.all(Array.from({ length: 40 }, (_, i) => attempt("amina@kh.test", `wrong-${i}`, "203.0.113.5")));
    assert.deepEqual(tally(statuses), { 401: 5, 429: 35 });
    assert.equal(await attempt("amina@kh.test", REAL, "203.0.113.5"), 429);
  });

  test("someone guessing from elsewhere does not lock the real person out", async () => {
    await times(8, (i) => attempt("baraka@kh.test", `wrong-${i}`, "203.0.113.66"));
    assert.equal(await attempt("baraka@kh.test", REAL, "198.51.100.10"), 200);
  });

  test("one address trying one password on many accounts is stopped", async () => {
    const people = ["amina", "baraka", "chidi", "dalia", "eve", "femi", "gift"];
    const statuses = await times(35, (i) => attempt(`${people[i % 7]}@kh.test`, "Spring2026!!", "203.0.113.77"));
    assert.deepEqual(tally(statuses), { 401: 30, 429: 5 });
    assert.equal(await attempt("amina@kh.test", REAL, "198.51.100.11"), 200);
  });

  test("guesses at one account from many addresses are capped", async () => {
    const statuses = await times(60, (i) => attempt("chidi@kh.test", `wrong-${i}`, `192.0.2.${i + 1}`));
    assert.deepEqual(tally(statuses), { 401: 50, 429: 10 });
  });

  test("changing address inside one IPv6 /64 does not give more tries", async () => {
    const statuses = await times(8, (i) => attempt("dalia@kh.test", `wrong-${i}`, `2001:db8:1:2::${i + 1}`));
    assert.deepEqual(tally(statuses), { 401: 5, 429: 3 });
  });

  test("a right password is not counted against the person", async () => {
    const statuses = await times(8, () => attempt("eve@kh.test", REAL, "198.51.100.12"));
    assert.deepEqual(tally(statuses), { 200: 8 });
  });
});
