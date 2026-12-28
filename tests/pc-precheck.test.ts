import assert from "node:assert/strict";
import { test } from "node:test";
import pg from "pg";
import { InstallError } from "../lib/pc/install";
import { pcPaths } from "../lib/pc/paths";
import { OFFLINE_MESSAGE, UNREADABLE_MESSAGE, precheck, readPcMode } from "../lib/pc/precheck";
import { SERVICE } from "../lib/pc/services";
import { runUninstall } from "../lib/pc/uninstall";
import { CLOUD, PC, holdDb } from "./helpers/offline-db";
import { FakeWindows, MemFs } from "./helpers/pc-fake";

const PROGRAM = "C:\\Program Files\\Kingdom Hospital";
const DATA = "C:\\ProgramData\\Kingdom Hospital";
const P = pcPaths(PROGRAM, DATA, "win32");
const SETTINGS = {
  [P.configFile]: "AUTH_SECRET=a\nDATABASE_URL=postgresql://kh_app:pw@127.0.0.1:54329/kingdom_hospital\n",
  [P.markerFile]: "done\n",
};

function pcWith(files: Record<string, string> = {}) {
  const fs = new MemFs(files);
  const win = new FakeWindows(fs, P.services);
  return { fs, win };
}
const expectModes = (mode: string | null) => async () => mode;

test("no settings file means a first install: allowed", async () => {
  const { fs, win } = pcWith();
  const r = await precheck({ paths: P, runner: win, flavor: "win32", fs, readMode: async () => assert.fail("nothing to read") });
  assert.equal(r.code, 0);
  assert.equal(win.calls.length, 0, "nothing was asked of Windows");
});

test("settings without a finished database (an install that stopped early) are allowed too, and nothing is asked of Windows", async () => {
  const { fs, win } = pcWith({ [P.configFile]: SETTINGS[P.configFile] });
  const r = await precheck({ paths: P, runner: win, flavor: "win32", fs, readMode: async () => assert.fail("no database to read") });
  assert.equal(r.code, 0);
  assert.equal(win.calls.length, 0);
});

test("following is allowed", async () => {
  const { fs, win } = pcWith(SETTINGS);
  win.services.set(SERVICE.db, "running");
  const r = await precheck({ paths: P, runner: win, flavor: "win32", fs, readMode: expectModes("following") });
  assert.equal(r.code, 0);
  assert.ok(!win.of("sc").some((c) => c.args[0] === "start"), "a running database service is left alone");
});

test("offline is refused with code 10 and the plain message", async () => {
  const { fs, win } = pcWith(SETTINGS);
  win.services.set(SERVICE.db, "running");
  const r = await precheck({ paths: P, runner: win, flavor: "win32", fs, readMode: expectModes("offline") });
  assert.deepEqual(r, { code: 10, message: "The PC is working offline or sending offline work. Wait until the banner says it has gone back, then run the installer again." });
  assert.equal(OFFLINE_MESSAGE, r.message);
});

test("returning is refused with code 10", async () => {
  const { fs, win } = pcWith(SETTINGS);
  win.services.set(SERVICE.db, "running");
  assert.deepEqual(await precheck({ paths: P, runner: win, flavor: "win32", fs, readMode: expectModes("returning") }), { code: 10, message: OFFLINE_MESSAGE });
});

test("a mode it does not know is refused too: it cannot be told that nothing is at stake", async () => {
  const { fs, win } = pcWith(SETTINGS);
  win.services.set(SERVICE.db, "running");
  assert.equal((await precheck({ paths: P, runner: win, flavor: "win32", fs, readMode: expectModes("banana") })).code, 10);
});

test("a database that cannot be read is code 11", async () => {
  const { fs, win } = pcWith(SETTINGS);
  win.services.set(SERVICE.db, "running");
  let slept = 0;
  const r = await precheck({ paths: P, runner: win, flavor: "win32", fs, readMode: expectModes(null), sleep: async () => void slept++ });
  assert.deepEqual(r, { code: 11, message: `The PC's state could not be read. Start the "KingdomHospitalDB" service and run the installer again.` });
  assert.equal(UNREADABLE_MESSAGE, r.message);
  assert.equal(slept, 0, "a running service is not waited for");

  const { fs: fs2, win: win2 } = pcWith(SETTINGS);
  const none = await precheck({ paths: P, runner: win2, flavor: "win32", fs: fs2, readMode: expectModes(null) });
  assert.equal(none.code, 11, "no database service at all");
  assert.ok(!win2.of("sc").some((c) => c.args[0] === "start"), "nothing to start");
});

test("it starts a stopped database service before it looks, and waits for it", async () => {
  const { fs, win } = pcWith(SETTINGS);
  win.services.set(SERVICE.db, "stopped");
  let reads = 0;
  let slept = 0;
  const r = await precheck({
    paths: P,
    runner: win,
    flavor: "win32",
    fs,
    sleep: async () => void slept++,
    readMode: async () => {
      assert.ok(win.of("sc").some((c) => c.args[0] === "start" && c.args[1] === SERVICE.db), "started before the first look");
      return ++reads < 3 ? null : "following";
    },
  });
  assert.equal(r.code, 0);
  assert.equal(reads, 3);
  assert.equal(slept, 2);

  const dead = pcWith(SETTINGS);
  dead.win.services.set(SERVICE.db, "stopped");
  slept = 0;
  const gone = await precheck({ paths: P, runner: dead.win, flavor: "win32", fs: dead.fs, sleep: async () => void slept++, readMode: expectModes(null) });
  assert.equal(gone.code, 11);
  assert.ok(slept >= 29 && slept <= 30, `it waited about 30 seconds (${slept} waits of one second)`);
});

const installed = () => {
  const files: Record<string, string> = {
    ...SETTINGS,
    [`${P.pgData}\\PG_VERSION`]: "18\n",
    [`${P.offlineChanges}\\offline-changes-1.json`]: "{}",
    [`${P.logs}\\install.log`]: "log",
    [`${PROGRAM}\\node\\node.exe`]: "node",
    "C:\\ProgramData\\Other\\keep.txt": "not ours",
  };
  for (const id of [SERVICE.app, SERVICE.engine]) {
    files[`${P.services}\\${id}.exe`] = "wrapper";
    files[`${P.services}\\${id}.xml`] = "<service/>";
  }
  const w = pcWith(files);
  for (const id of Object.values(SERVICE)) w.win.services.set(id, "running");
  w.win.rules.push(["advfirewall", "firewall", "add", "rule", "name=KingdomHospitalPC"]);
  return w;
};
const uninstall = (w: ReturnType<typeof installed>, deleteData: boolean, paths = P) => {
  const lines: string[] = [];
  return runUninstall({ paths, runner: w.win, flavor: "win32", deleteData, log: (l) => lines.push(l), fs: w.fs, sleep: async () => {} }).then(() => lines);
};

test("uninstall keeps the data folder by default", async () => {
  const w = installed();
  await uninstall(w, false);
  assert.deepEqual(w.fs.removed.filter((p) => p.startsWith(DATA)), [], "no delete call for the data folder");
  for (const kept of [`${P.pgData}\\PG_VERSION`, `${P.offlineChanges}\\offline-changes-1.json`, P.configFile, `${P.logs}\\install.log`]) assert.ok(w.fs.files.has(kept), `${kept} is still there`);
});

test("uninstall removes the services, the database service and the firewall rule", async () => {
  const w = installed();
  await uninstall(w, false);
  assert.equal(w.win.services.size, 0, "no service of ours is left");
  assert.deepEqual(w.win.rules, [], "no firewall rule is left");
  const sc = (verb: string, id: string) => w.win.of("sc").some((c) => c.args[0] === verb && c.args[1] === id);
  for (const id of Object.values(SERVICE)) assert.ok(sc("stop", id), `${id} is stopped first`);
  for (const id of [SERVICE.app, SERVICE.engine]) assert.ok(w.win.of(id).some((c) => c.args[0] === "uninstall" && c.cmd === `${P.services}\\${id}.exe`), `${id} is removed through its wrapper`);
  const unregister = w.win.of("pg_ctl")[0]!;
  assert.deepEqual(unregister.args, ["unregister", "-N", "KingdomHospitalDB"]);
  assert.ok(unregister.cmd.endsWith("postgres\\bin\\pg_ctl.exe"));
  assert.deepEqual(w.win.of("netsh")[0]!.args, ["advfirewall", "firewall", "delete", "rule", "name=KingdomHospitalPC"]);
  const order = w.win.calls.map((c) => `${c.cmd.split("\\").pop()} ${c.args[0]} ${c.args[1] ?? ""}`.trim());
  assert.ok(order.indexOf("pg_ctl.exe unregister -N") > order.indexOf(`${SERVICE.engine}.exe uninstall`), "the database goes last, after the services that use it");
});

test("uninstall still finishes when a wrapper is missing or cannot be started: sc delete takes the service off", async () => {
  const missing = installed();
  for (const id of [SERVICE.app, SERVICE.engine]) missing.fs.files.delete(`${P.services}\\${id}.exe`);
  await uninstall(missing, false);
  assert.equal(missing.win.services.size, 0, "wrapper files gone");

  const broken = installed();
  broken.win.cannotStart = (c) => (/KingdomHospital(App|Engine)\.exe$|pg_ctl\.exe$/.test(c.cmd) ? "Access is denied." : null);
  await uninstall(broken, false);
  assert.equal(broken.win.services.size, 0, "wrappers and pg_ctl that will not start");
  assert.deepEqual(broken.win.rules, [], "and the firewall rule is still removed");
});

test("uninstall can be run again on a PC that is already clean", async () => {
  const w = installed();
  await uninstall(w, false);
  await uninstall(w, false);
  assert.equal(w.win.services.size, 0);
});

test("deleteData removes only the data folder", async () => {
  const w = installed();
  await uninstall(w, true);
  assert.deepEqual(w.fs.under(DATA), [], "nothing is left of the data folder");
  assert.deepEqual(w.fs.removed, [DATA], "one delete, of that folder");
  assert.ok(w.fs.files.has("C:\\ProgramData\\Other\\keep.txt"), "a neighbour is untouched");
  assert.ok(w.fs.files.has(`${PROGRAM}\\node\\node.exe`), "the program folder is the uninstaller's to remove, not this command's");
});

test("deleteData refuses a folder that is not named Kingdom Hospital, before anything is stopped", async () => {
  for (const odd of ["C:\\", "C:\\ProgramData", "C:\\ProgramData\\Other", "C:\\ProgramData\\Kingdom Hospital Backup", "C:\\Users\\Admin\\Documents"]) {
    const w = installed();
    const paths = pcPaths(PROGRAM, odd, "win32");
    await assert.rejects(uninstall(w, true, paths), (e: unknown) => {
      assert.ok(e instanceof InstallError, odd);
      assert.match(e.message, /Kingdom Hospital/);
      return true;
    });
    assert.equal(w.win.calls.length, 0, `${odd}: nothing was stopped or removed`);
    assert.deepEqual(w.fs.removed, []);
  }
  // Without the delete box ticked, the folder's name does not matter: nothing is deleted.
  const w = installed();
  await uninstall(w, false, pcPaths(PROGRAM, "C:\\ProgramData\\Other", "win32"));
  assert.deepEqual(w.fs.removed, []);
  // A trailing separator is still the same folder.
  const w2 = installed();
  await uninstall(w2, true, pcPaths(PROGRAM, `${DATA}\\`, "win32"));
  assert.deepEqual(w2.fs.under(DATA), []);
});

const skip = !(CLOUD && PC);
test("the real reader says following before the PC's tables exist, then what the PC says, and null when nothing answers", { skip }, async () => {
  const release = await holdDb(PC!);
  const db = new pg.Client({ connectionString: PC });
  await db.connect();
  try {
    await db.query("drop schema public cascade");
    await db.query("create schema public");
    assert.equal(await readPcMode(PC!), "following", "no tables yet: nothing can be offline");
    await db.query("create table offline_state (key text primary key, value text not null, updated_at timestamptz not null default now())");
    assert.equal(await readPcMode(PC!), "following", "no mode row yet");
    await db.query("insert into offline_state (key, value) values ('mode', 'offline')");
    assert.equal(await readPcMode(PC!), "offline");
    await db.query("update offline_state set value = 'returning' where key = 'mode'");
    assert.equal(await readPcMode(PC!), "returning");
    assert.equal(await readPcMode("postgresql://nobody:nothing@127.0.0.1:1/none"), null, "no database at that address");
  } finally {
    await db.end();
    await release();
  }
});
