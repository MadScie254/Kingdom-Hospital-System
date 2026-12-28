import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { after, before, test } from "node:test";
import { getState, setState } from "../lib/offline/state";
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
