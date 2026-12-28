import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { buildChangeSet, type ChangeSet } from "../lib/offline/changes";
import { FILE_EVERY_MS, readChangeFile, writeChangeFile } from "../lib/offline/file";
import { takeOver } from "../lib/offline/switch";
import { pgConnect, type PgSql } from "../lib/server/db-pg";
import { CLOUD, holdDb, PC, reset } from "./helpers/offline-db";

const skip = !(CLOUD && PC);
let cloud: PgSql;
let pc: PgSql;
const releases: (() => Promise<void>)[] = [];
const dirs: string[] = [];
before(async () => {
  if (skip) return;
  releases.push(await holdDb(CLOUD!)); // CLOUD first, always
  releases.push(await holdDb(PC!));
  cloud = pgConnect(CLOUD!);
  pc = pgConnect(PC!);
});
after(async () => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
  if (skip) return;
  await cloud.end();
  await pc.end();
  for (const release of releases.reverse()) await release();
});

const folder = () => { const d = mkdtempSync(join(tmpdir(), "kh-offline-")); dirs.push(d); return d; };
const set = (n = 0): ChangeSet => ({
  format: "kh-offline-changes/1", pc: "test-pc", since: "2026-12-28T08:00:00.000Z", takeoverPos: 0, head: n, logHead: 0, at: "2026-12-28T11:05:00.000Z",
  records: [], skipped: [], trail: { log: [], changes: [] },
});
const at = (hhmm: string) => new Date(`2026-12-28T${hhmm}:00Z`);

test("the hourly file is every hour", () => {
  assert.equal(FILE_EVERY_MS, 3_600_000);
});

test("the file is saved in every folder, named by the Nairobi time, and is the same in each", async () => {
  const [a, b] = [folder(), join(folder(), "second", "deeper")]; // the second folder does not exist yet
  const done = await writeChangeFile(set(5), [a, b], at("11:05"));
  assert.deepEqual(done.ok, [a, b]);
  assert.deepEqual(done.failed, []);
  assert.deepEqual(readdirSync(a), ["offline-changes-20261228-1405.json"]);
  assert.equal(readFileSync(join(a, "offline-changes-20261228-1405.json"), "utf8"), readFileSync(join(b, "offline-changes-20261228-1405.json"), "utf8"));
  assert.deepEqual(await readChangeFile(join(a, "offline-changes-20261228-1405.json")), set(5));
});

test("only the newest three files stay, and nothing else in the folder is touched", async () => {
  const [a, b] = [folder(), folder()];
  writeFileSync(join(a, "notes.txt"), "keep me");
  for (const [i, t] of ["08:00", "09:00", "10:00", "11:00", "12:00"].entries()) await writeChangeFile(set(i), [a, b], at(t));
  for (const d of [a, b]) {
    const files = readdirSync(d).filter((f) => f.startsWith("offline-changes-"));
    assert.deepEqual(files, ["offline-changes-20261228-1300.json", "offline-changes-20261228-1400.json", "offline-changes-20261228-1500.json"]); // 10:00, 11:00 and 12:00 UTC
  }
  assert.equal(readFileSync(join(a, "notes.txt"), "utf8"), "keep me");
  assert.equal(readdirSync(a).some((f) => f.endsWith(".tmp")), false); // no half-written file is left behind
});

test("a folder that cannot be written is reported and the other one is still written", async () => {
  const good = folder();
  const blocker = join(folder(), "a-file");
  writeFileSync(blocker, "not a folder");
  const bad = join(blocker, "inside");
  const done = await writeChangeFile(set(), [bad, good], at("11:05"));
  assert.deepEqual(done.ok, [good]);
  assert.equal(done.failed.length, 1);
  assert.equal(done.failed[0].dir, bad);
  assert.ok(done.failed[0].message.length > 0);
  assert.equal(readdirSync(good).length, 1);
});

test("a file that is not an offline changes file is refused", async () => {
  const d = folder();
  writeFileSync(join(d, "other.json"), JSON.stringify({ ...set(), format: "something-else/9" }));
  await assert.rejects(readChangeFile(join(d, "other.json")), /not an offline changes file/i);
  writeFileSync(join(d, "broken.json"), "{ not json");
  await assert.rejects(readChangeFile(join(d, "broken.json")), /not an offline changes file/i);
  await assert.rejects(readChangeFile(join(d, "missing.json")));
});

test("push-file sends a file by hand, reads only the cloud's address and can be run twice", { skip }, async () => {
  await reset(cloud, ["db/schema.sql"]);
  await reset(pc, ["db/schema.sql", "db/offline.sql"]);
  await takeOver(pc, "auto");
  await pc.transaction([
    pc.query(`select set_config('app.actor', 'ann@x.c', true)`),
    pc.query(`insert into patients (data) values ('{"name":"Amina"}'::jsonb)`),
  ]);
  const d = folder();
  const done = await writeChangeFile(await buildChangeSet(pc), [d], at("11:05"));
  assert.deepEqual(done.failed, []);
  const file = join(d, "offline-changes-20261228-1405.json");
  const run = () => spawnSync("npx", ["tsx", "scripts/offline.ts", "push-file", file], {
    encoding: "utf8", env: { ...process.env, CLOUD_DATABASE_URL: CLOUD!, LOCAL_DATABASE_URL: "" },
  });
  const first = run();
  assert.equal(first.status, 0, first.stderr);
  assert.match(first.stdout, /applied 1, already there 0, to check 0/);
  assert.equal((await cloud.query(`select count(*)::int as n from patients`))[0].n, 1);
  const second = run();
  assert.equal(second.status, 0, second.stderr);
  assert.match(second.stdout, /applied 0, already there 1, to check 0/);
  assert.equal((await cloud.query(`select count(*)::int as n from patients`))[0].n, 1);
  assert.doesNotMatch(first.stdout + first.stderr, /postgresql:\/\//); // the address is never printed
});

test("push-file refuses a file that is not an offline changes file, and a missing address", () => {
  const d = folder();
  writeFileSync(join(d, "x.json"), JSON.stringify({ hello: 1 }));
  const bad = spawnSync("npx", ["tsx", "scripts/offline.ts", "push-file", join(d, "x.json")], { encoding: "utf8", env: { ...process.env, CLOUD_DATABASE_URL: "postgresql://nobody@localhost:1/none" } });
  assert.notEqual(bad.status, 0);
  assert.match(bad.stderr, /not an offline changes file/i);
  const none = spawnSync("npx", ["tsx", "scripts/offline.ts", "push-file", join(d, "x.json")], { encoding: "utf8", env: { ...process.env, CLOUD_DATABASE_URL: "" } });
  assert.notEqual(none.status, 0);
  assert.match(none.stderr, /CLOUD_DATABASE_URL/);
});
