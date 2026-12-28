import assert from "node:assert/strict";
import { mkdtempSync, rmSync, statSync } from "node:fs";
import http, { type IncomingHttpHeaders, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { readEnvFile, writeEnvFile } from "../lib/pc/config";
import { createFront } from "../lib/pc/front";
import { setupPageHtml, startingPageHtml } from "../lib/pc/pages";
import { pcPaths, type PcPaths } from "../lib/pc/paths";
import { checkCloud, saveSetup, setupApi, setupStatus } from "../lib/pc/setup-api";
import { pgConnect, type PgSql } from "../lib/server/db-pg";
import { CLOUD, holdDb, PC, reset } from "./helpers/offline-db";

const skip = !(CLOUD && PC);
const PW = "s3cret-Pa55";
const ROLES = { ok: "kh_it_setup_ok", none: "kh_it_setup_none", wrong: "kh_it_setup_wrong" };
const releases: (() => Promise<void>)[] = [];
const dirs: string[] = [];
let cloud: PgSql;
let pc: PgSql;
let port = 5432;

/** A login for the test "web app" database over TCP, where the server checks passwords. */
const url = (role: string, password = PW, db = "kh_cloud_it") => `postgresql://${role}:${password}@127.0.0.1:${port}/${db}`;

async function dropRole(name: string) {
  if ((await cloud.query("select 1 from pg_roles where rolname = $1", [name])).length) {
    await cloud.query(`drop owned by ${name}`);
    await cloud.query(`drop role ${name}`);
  }
}

before(async () => {
  if (skip) return;
  releases.push(await holdDb(CLOUD!)); // CLOUD first, always
  releases.push(await holdDb(PC!));
  cloud = pgConnect(CLOUD!);
  pc = pgConnect(PC!);
  await reset(cloud, ["db/schema.sql"]);
  await reset(pc, ["db/schema.sql", "db/offline.sql"]);
  port = Number((await cloud.query("show port"))[0].port);
  for (const r of Object.values(ROLES)) await dropRole(r);
  await cloud.query(`create role ${ROLES.ok} login password '${PW}'`);
  await cloud.query(`create role ${ROLES.none} login password '${PW}'`);
  await cloud.query(`create role ${ROLES.wrong} login password 'not-${PW}'`);
  for (const r of Object.values(ROLES)) await cloud.query(`grant usage on schema public to ${r}`);
  await cloud.query(`grant select on all tables in schema public to ${ROLES.ok}`);
  await cloud.query(`grant select on all tables in schema public to ${ROLES.wrong}`);
});

after(async () => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
  if (skip) return;
  for (const r of Object.values(ROLES)) await dropRole(r);
  await cloud.end();
  await pc.end();
  for (const release of releases.reverse()) await release();
});

/** A PC folder with a settings file, and the front with the real setup routes on it, answering as the PC itself. */
async function fixture(settings: Record<string, string> = {}) {
  const dir = mkdtempSync(join(tmpdir(), "kh-pc-setup-"));
  dirs.push(dir);
  const paths = pcPaths(join(dir, "program"), join(dir, "data"), "posix");
  await writeEnvFile(paths.configFile, { AUTH_SECRET: "a".repeat(32), DATABASE_URL: PC!, KH_OFFLINE_DIR: join(dir, "data", "offline-changes"), ...settings });
  const log: string[] = [];
  const server: Server = createFront({
    upstream: { host: "127.0.0.1", port: 1 },
    remoteOf: () => "127.0.0.1",
    pages: { setup: setupPageHtml, guide: async () => "guide", starting: startingPageHtml },
    api: setupApi(paths, (line) => log.push(line)),
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  const front = (server.address() as AddressInfo).port;
  return { dir, paths, log, port: front, close: () => new Promise<void>((resolve) => { server.closeAllConnections(); server.close(() => resolve()); }) };
}

type Reply = { status: number; headers: IncomingHttpHeaders; text: string; json: any };
function call(frontPort: number, method: string, path: string, body?: unknown, headers: Record<string, string> = {}): Promise<Reply> {
  return new Promise((resolve, reject) => {
    const data = body === undefined ? undefined : typeof body === "string" ? body : JSON.stringify(body);
    const h = data === undefined ? headers : { "content-type": "application/json", "content-length": String(Buffer.byteLength(data)), ...headers };
    const req = http.request({ host: "127.0.0.1", port: frontPort, path, method, headers: h, agent: false }, (res) => {
      const chunks: Buffer[] = [];
      res.on("data", (c: Buffer) => chunks.push(c));
      res.on("end", () => {
        const text = Buffer.concat(chunks).toString("utf8");
        let json: any = null;
        try {
          json = JSON.parse(text);
        } catch {
          // not JSON: the page itself
        }
        resolve({ status: res.statusCode ?? 0, headers: res.headers, text, json });
      });
    });
    req.on("error", reject);
    req.end(data);
  });
}
const KH = { "x-requested-with": "kh" };

const setMode = (mode: string) => pc.query("update offline_state set value = $1 where key = 'mode'", [mode]);
const savedLogin = async (paths: PcPaths) => (await readEnvFile(paths.configFile)).CLOUD_DATABASE_URL;

test("checkCloud accepts a working login and names the role", { skip }, async () => {
  const r = await checkCloud(url(ROLES.ok), PC!);
  assert.equal(r.ok, true);
  if (r.ok) {
    assert.equal(r.role, ROLES.ok);
    assert.match(r.server, /^\d+/);
  }
});

test("refuses an address that is not a database address, the PC's own database, and a wrong password, each in plain words", { skip }, async () => {
  const cases: [string, string, RegExp][] = [
    ["nothing at all", "", /paste the web app's database login/i],
    ["words", `hello ${PW}`, /not a database address/i],
    ["a web address", `https://u:${PW}@example.com/db`, /not a database address/i],
    ["no user or password", `postgresql://127.0.0.1:${port}/kh_cloud_it`, /user name and a password/i],
    ["the PC's own database", `postgresql://${ROLES.ok}:${PW}@localhost/kh_pc_it?host=/var/run/postgresql`, /own database/i],
    ["a wrong password", url(ROLES.wrong), /user name or password/i],
    ["a database that is not there", url(ROLES.ok, PW, "kh_no_such_db"), /no database with that name/i],
    ["nobody answering", `postgresql://u:${PW}@127.0.0.1:1/db`, /did not answer/i],
    ["a database that is not the hospital's", url(ROLES.ok, PW, "postgres"), /patients table/i],
  ];
  for (const [what, text, expected] of cases) {
    const r = await checkCloud(text, PC!);
    assert.equal(r.ok, false, what);
    if (!r.ok) {
      assert.match(r.message, expected, what);
      assert.ok(!r.message.includes(PW), `${what}: the password is not in the message`);
      assert.doesNotMatch(r.message, /postgres(?:ql)?:\/\/\S/i, `${what}: no address in the message`);
    }
  }
});

test("says plainly when the login cannot read the hospital's tables", { skip }, async () => {
  const r = await checkCloud(url(ROLES.none), PC!);
  assert.equal(r.ok, false);
  if (!r.ok) {
    assert.match(r.message, /cannot read the hospital's tables/i);
    assert.match(r.message, /pc-role\.sql/);
    assert.ok(!r.message.includes(PW));
  }
});

test("no answer, page, status or log line holds the password", { skip }, async () => {
  const f = await fixture();
  try {
    const seen: string[] = [];
    const note = (r: Reply) => seen.push(`${JSON.stringify(r.headers)}\n${r.text}`);
    const logins = [
      url(ROLES.ok),
      url(ROLES.none),
      url(ROLES.wrong),
      url(ROLES.ok, PW, "kh_no_such_db"),
      `https://u:${PW}@example.com/db`,
      `postgresql://u:${PW}@127.0.0.1:1/db`,
      `postgresql://${ROLES.ok}:${PW}@localhost/kh_pc_it?host=/var/run/postgresql`,
      `not an address ${PW}`,
    ];
    for (const cloudUrl of logins) {
      note(await call(f.port, "POST", "/setup/check", { cloudUrl }, KH));
      note(await call(f.port, "POST", "/setup/save", { cloudUrl, webUrl: "https://web.example" }, KH));
    }
    // A saved good login, then an engine error that quotes it: the status says neither.
    assert.equal((await call(f.port, "POST", "/setup/save", { cloudUrl: url(ROLES.ok) }, KH)).json.ok, true);
    await pc.query("insert into offline_state (key, value) values ('engine_error', $1) on conflict (key) do update set value = excluded.value", [`could not connect with ${url(ROLES.ok)}`]);
    try {
      const status = await call(f.port, "GET", "/setup/status");
      note(status);
      assert.equal(status.json.cloudHost, "127.0.0.1", "the host name is shown, nothing else of the address");
    } finally {
      await pc.query("delete from offline_state where key = 'engine_error'");
    }
    note(await call(f.port, "GET", "/setup"));
    for (const text of [...seen, ...f.log]) {
      assert.ok(!text.includes(PW), "the password appears in an answer or a log line");
    }
    for (const text of [...seen.slice(0, -1), ...f.log]) assert.doesNotMatch(text, /postgres(?:ql)?:\/\/\S/i, "no database address in an answer or a log line");
    assert.ok(f.log.length > 0, "the setup routes do leave a short log line");
  } finally {
    await f.close();
  }
});

test("saveSetup writes the two settings and keeps the others", { skip }, async () => {
  const f = await fixture({ KH_ONLINE_URL: "https://old.example" });
  try {
    const before = await readEnvFile(f.paths.configFile);
    const r = await saveSetup(f.paths, { cloudUrl: ` ${url(ROLES.ok)} `, webUrl: "https://web.example/" });
    assert.deepEqual(r, { ok: true });
    const after = await readEnvFile(f.paths.configFile);
    assert.deepEqual(after, { ...before, CLOUD_DATABASE_URL: url(ROLES.ok), KH_ONLINE_URL: "https://web.example" });
    if (process.platform !== "win32") assert.equal(statSync(f.paths.configFile).mode & 0o777, 0o600);
    // No new web address: the one in the file stays. A new login replaces the old one.
    assert.deepEqual(await saveSetup(f.paths, { cloudUrl: url(ROLES.ok, PW, "kh_cloud_it") }), { ok: true });
    assert.equal((await readEnvFile(f.paths.configFile)).KH_ONLINE_URL, "https://web.example");
    // A bad web address stops the save before anything is written.
    for (const webUrl of ["ftp://web.example", "javascript:alert(1)", "https://u:p@web.example", "not an address"]) {
      const bad = await saveSetup(f.paths, { cloudUrl: url(ROLES.none), webUrl });
      assert.equal(bad.ok, false, webUrl);
    }
    assert.deepEqual(await readEnvFile(f.paths.configFile), after);
    // A login that fails the check is not saved.
    const refused = await saveSetup(f.paths, { cloudUrl: url(ROLES.wrong) });
    assert.equal(refused.ok, false);
    assert.equal(await savedLogin(f.paths), url(ROLES.ok));
  } finally {
    await f.close();
  }
});

test("saveSetup says so when this PC has no settings of its own yet", { skip }, async () => {
  const f = await fixture();
  try {
    await writeEnvFile(f.paths.configFile, { AUTH_SECRET: "a".repeat(32) });
    const r = await saveSetup(f.paths, { cloudUrl: url(ROLES.ok) });
    assert.equal(r.ok, false);
    if (!r.ok) assert.match(r.message, /installer/i);
  } finally {
    await f.close();
  }
});

test("saveSetup refuses while the PC is working offline or sending", { skip }, async () => {
  const f = await fixture();
  try {
    for (const mode of ["offline", "returning"]) {
      await setMode(mode);
      try {
        const r = await saveSetup(f.paths, { cloudUrl: url(ROLES.ok) });
        assert.equal(r.ok, false, mode);
        if (!r.ok) assert.match(r.message, mode === "offline" ? /working offline/i : /sending/i);
        assert.equal((await readEnvFile(f.paths.configFile)).CLOUD_DATABASE_URL, undefined, `${mode}: nothing written`);
      } finally {
        await setMode("following");
      }
    }
    assert.deepEqual(await saveSetup(f.paths, { cloudUrl: url(ROLES.ok) }), { ok: true });
  } finally {
    await f.close();
  }
});

test("the status shows the host, the mode, the last copy and the engine's error, and survives a database that is down", { skip }, async () => {
  const f = await fixture();
  try {
    assert.deepEqual(await setupStatus(f.paths), { configured: false, cloudHost: null, mode: "following", copiedAt: null, error: null });
    await saveSetup(f.paths, { cloudUrl: url(ROLES.ok) });
    await pc.query("insert into offline_state (key, value) values ('copied_at', '2026-12-28T10:00:00.000Z'), ('engine_error', 'the web app is slow today') on conflict (key) do update set value = excluded.value");
    try {
      assert.deepEqual(await setupStatus(f.paths), { configured: true, cloudHost: "127.0.0.1", mode: "following", copiedAt: "2026-12-28T10:00:00.000Z", error: "the web app is slow today" });
    } finally {
      await pc.query("delete from offline_state where key in ('copied_at', 'engine_error')");
    }
    await writeEnvFile(f.paths.configFile, { ...(await readEnvFile(f.paths.configFile)), DATABASE_URL: `postgresql://x@127.0.0.1:1/none` });
    const down = await setupStatus(f.paths);
    assert.equal(down.configured, true);
    assert.equal(down.mode, null);
    assert.match(String(down.error), /not answering/i);
  } finally {
    await f.close();
  }
});

test("a POST needs x-requested-with: kh", { skip }, async () => {
  const f = await fixture();
  try {
    for (const path of ["/setup/check", "/setup/save"]) {
      const body = { cloudUrl: url(ROLES.ok) };
      assert.equal((await call(f.port, "POST", path, body)).status, 403, `${path} without the header`);
      assert.equal((await call(f.port, "POST", path, body, { "x-requested-with": "XMLHttpRequest" })).status, 403, `${path} with another value`);
      assert.equal((await call(f.port, "POST", path, body, KH)).status, 200, `${path} with the header`);
    }
    assert.equal((await readEnvFile(f.paths.configFile)).CLOUD_DATABASE_URL, url(ROLES.ok), "only the request with the header saved anything");
    const refused = await call(f.port, "POST", "/setup/save", { cloudUrl: url(ROLES.none) });
    assert.equal(refused.json.ok, false);
    assert.equal((await readEnvFile(f.paths.configFile)).CLOUD_DATABASE_URL, url(ROLES.ok));
    assert.equal((await call(f.port, "GET", "/setup/status")).status, 200, "reading the status needs no header");
    assert.equal((await call(f.port, "GET", "/setup/check")).status, 405, "check is a POST");
    assert.equal((await call(f.port, "POST", "/setup/status", {}, KH)).status, 405, "status is a GET");
  } finally {
    await f.close();
  }
});

test("a body over 10 KB is refused", { skip }, async () => {
  const f = await fixture();
  try {
    const big = `{"cloudUrl":"${"a".repeat(11_000)}"}`;
    for (const path of ["/setup/check", "/setup/save"]) {
      const r = await call(f.port, "POST", path, big, KH);
      assert.equal(r.status, 413, path);
      assert.equal(r.json.ok, false);
    }
    assert.equal((await readEnvFile(f.paths.configFile)).CLOUD_DATABASE_URL, undefined);
    const fits = await call(f.port, "POST", "/setup/check", `{"cloudUrl":"${"a".repeat(9_000)}"}`, KH);
    assert.equal(fits.status, 200, "a body under the limit is read");
    assert.equal(fits.json.ok, false);
    const broken = await call(f.port, "POST", "/setup/check", "{ not json", KH);
    assert.equal(broken.status, 400);
    const notObject = await call(f.port, "POST", "/setup/check", "[1,2]", KH);
    assert.equal(notObject.status, 400);
    const wrongType = await call(f.port, "POST", "/setup/check", { cloudUrl: 42 }, KH);
    assert.equal(wrongType.status, 400);
  } finally {
    await f.close();
  }
});
