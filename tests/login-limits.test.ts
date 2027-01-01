import assert from "node:assert/strict";
import { execFile, execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { before, beforeEach, describe, test } from "node:test";
import { promisify } from "node:util";
import { sourceOf } from "../lib/server/client-ip";
import { takeTry } from "../lib/server/login-limits";
import { split } from "../scripts/split-sql";

/**
 * The sign-in limits live in the statements the route sends, so they are checked on a real PostgreSQL.
 * Runs only when PGTEST_DB names a disposable local database that psql can reach.
 * It drops and rebuilds the schema login_it in that database. Nothing else is touched.
 */
const DB = process.env.PGTEST_DB;
const env = { ...process.env, PGOPTIONS: "-c search_path=login_it,public -c client_min_messages=warning" };
const args = (sql: string) => ["-X", "-q", "-d", DB!, "-v", "ON_ERROR_STOP=1", "-Atc", sql];
const psql = (sql: string): string => execFileSync("psql", args(sql), { env, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
const asQuery = { query: (text: string, params: unknown[] = []) => ({ text, params }) } as any;
const literal = (v: unknown) => `'${String(v).replace(/'/g, "''")}'`;

/** One try as the route makes it: its statements in one transaction. Prints the new try's id, or nothing when locked out. */
const script = (email: string, from: string) =>
  (takeTry(asQuery, email, from) as unknown as { text: string; params: unknown[] }[])
    .map((q, i) => `prepare q${i} as ${q.text}; execute q${i}(${q.params.map(literal).join(", ")})`)
    .join("; ");
const letIn = (email: string, from: string) => psql(script(email, from)) !== "";
const howMany = (n: number, make: (i: number) => [email: string, from: string]) => Array.from({ length: n }, (_, i) => letIn(...make(i))).filter(Boolean).length;

test("an IPv6 caller is counted by its /64, an IPv4 caller by its address", () => {
  assert.equal(sourceOf("197.232.1.9"), "197.232.1.9");
  assert.equal(sourceOf("::ffff:197.232.1.9"), "197.232.1.9");
  assert.equal(sourceOf("2c0f:fe38:2400:1:aaaa:bbbb:cccc:dddd"), "2c0f:fe38:2400:1::/64");
  assert.equal(sourceOf("2C0F:FE38:2400:0001::5"), "2c0f:fe38:2400:1::/64");
  assert.equal(sourceOf("2c0f:fe38::7"), "2c0f:fe38:0:0::/64");
  assert.equal(sourceOf(""), "");
});

describe("sign-in limits in PostgreSQL", { skip: DB ? false : "set PGTEST_DB to a disposable local database" }, () => {
  before(() => {
    psql("drop schema if exists login_it cascade; create schema login_it");
    const schema = readFileSync(new URL("../db/schema.sql", import.meta.url), "utf8");
    for (const statement of split(schema).filter((s) => s.includes("login_attempts"))) psql(statement);
  });

  beforeEach(() => {
    psql("delete from login_attempts");
  });

  test("tries sent all at once are still stopped at five", async () => {
    const run = promisify(execFile);
    const sent = Array.from({ length: 40 }, () => run("psql", args(script("amina@kh.test", "203.0.113.5")), { env, encoding: "utf8" }));
    assert.equal((await Promise.all(sent)).filter((r) => r.stdout.trim() !== "").length, 5);
  });

  test("someone guessing from one place does not lock the person out elsewhere", () => {
    assert.equal(howMany(8, () => ["baraka@kh.test", "203.0.113.66"]), 5);
    assert.ok(letIn("baraka@kh.test", "198.51.100.10"));
  });

  test("one place trying many accounts is stopped at thirty", () => {
    assert.equal(howMany(35, (i) => [`person${i % 7}@kh.test`, "203.0.113.77"]), 30);
    assert.ok(letIn("person0@kh.test", "198.51.100.11"));
  });

  test("one account tried from many places is capped at fifty", () => {
    assert.equal(howMany(60, (i) => ["chidi@kh.test", `192.0.2.${i + 1}`]), 50);
  });

  test("a try marked right no longer counts", () => {
    for (let i = 0; i < 8; i++) {
      const id = psql(script("eve@kh.test", "198.51.100.12"));
      assert.match(id, /^\d+$/);
      psql(`update login_attempts set ok = true where id = ${id}`);
    }
  });
});
