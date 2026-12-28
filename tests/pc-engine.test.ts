import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import pg from "pg";
import { acquireEngineLock, ENGINE_LOCK_KEY } from "../lib/pc/lock";
import { CLOUD, holdDb, PC } from "./helpers/offline-db";

const skip = !PC;
const OTHER = CLOUD ?? "postgresql://root@localhost/none?host=/var/run/postgresql";
let release: () => Promise<void> = async () => {};
// The engine saves an hourly file of offline work; these runs must not leave one in the repository.
const filesDir = mkdtempSync(join(tmpdir(), "kh-engine-files-"));

// Other test files run side by side, and some of them start the engine: this file holds the PC database for its whole run.
before(async () => {
  if (!skip) release = await holdDb(PC!);
});
after(async () => {
  rmSync(filesDir, { recursive: true, force: true });
  await release();
});

const never = () => {};

test("a second engine on the same database is refused and the first keeps the lock", { skip }, async () => {
  const first = await acquireEngineLock(PC!, never);
  assert.ok(first, "the first engine gets the lock");
  try {
    assert.equal(await acquireEngineLock(PC!, never), null);
    assert.equal(await acquireEngineLock(PC!, never), null, "still held after a refused try");
  } finally {
    await first!.release();
  }
});

test("the lock passes on when the first is released", { skip }, async () => {
  const first = await acquireEngineLock(PC!, never);
  assert.ok(first);
  await first!.release();
  await first!.release(); // twice is fine
  const second = await acquireEngineLock(PC!, never);
  assert.ok(second, "the lock is free again");
  await second!.release();
});

test("the engine hears when its database connection is lost, and a normal release is not a loss", { skip }, async () => {
  let lost = 0;
  const lock = await acquireEngineLock(PC!, () => { lost++; });
  assert.ok(lock);
  const other = new pg.Client({ connectionString: PC });
  await other.connect();
  try {
    const killed = await other.query(
      "select pg_terminate_backend(pid) as ok from pg_locks where locktype = 'advisory' and objid = $1 and objsubid = 1 and granted",
      [ENGINE_LOCK_KEY],
    );
    assert.equal(killed.rowCount, 1, "exactly one session holds the engine lock");
    for (let i = 0; i < 30 && lost === 0; i++) await new Promise((r) => setTimeout(r, 100));
    assert.equal(lost, 1, "onLost ran once, within 3 seconds");
    await lock!.release(); // after a loss, release must not throw
    assert.equal(lost, 1);
  } finally {
    await other.end();
  }
  const again = await acquireEngineLock(PC!, () => { lost += 10; });
  assert.ok(again, "the lock is free after the holder died");
  await again!.release();
  await new Promise((r) => setTimeout(r, 300));
  assert.equal(lost, 1, "releasing on purpose never calls onLost");
});

const runCli = (args: string[], env: Record<string, string>) =>
  spawnSync("npx", ["tsx", "scripts/offline.ts", ...args], { encoding: "utf8", timeout: 90_000, env: { ...process.env, KH_OFFLINE_DIR: filesDir, ...env } });

test("run stops at once, with code 4, when another engine holds the lock", { skip }, async () => {
  const lock = await acquireEngineLock(PC!, never);
  assert.ok(lock);
  try {
    const r = runCli(["run", "--once"], { LOCAL_DATABASE_URL: PC!, CLOUD_DATABASE_URL: OTHER, KH_ONLINE_URL: "http://127.0.0.1:1" });
    assert.equal(r.status, 4, `${r.stdout}\n${r.stderr}`);
    assert.match(r.stderr, /another engine/);
  } finally {
    await lock!.release();
  }
});

test("a run that finishes frees the lock", { skip }, async () => {
  const r = runCli(["run", "--once"], { LOCAL_DATABASE_URL: PC!, CLOUD_DATABASE_URL: OTHER, KH_ONLINE_URL: "http://127.0.0.1:1" });
  assert.equal(r.status, 0, `${r.stdout}\n${r.stderr}`);
  const lock = await acquireEngineLock(PC!, never);
  assert.ok(lock, "the engine let go of the lock when it stopped");
  await lock!.release();
});

test("setup says which folder it looked in when the SQL files are missing", () => {
  const empty = mkdtempSync(join(tmpdir(), "kh-no-sql-"));
  try {
    const r = runCli(["setup"], { LOCAL_DATABASE_URL: "postgresql://root@localhost/none?host=/var/run/postgresql", KH_SQL_DIR: empty });
    assert.equal(r.status, 1, `${r.stdout}\n${r.stderr}`);
    assert.ok(r.stderr.includes(empty), r.stderr);
    assert.match(r.stderr, /schema\.sql/);
  } finally {
    rmSync(empty, { recursive: true, force: true });
  }
});
