import assert from "node:assert/strict";
import { PassThrough } from "node:stream";
import { test } from "node:test";
import { serializeEnv } from "../lib/pc/config";
import { type DiagnoseOptions, diagnose, pauseForEnter } from "../lib/pc/diagnose";
import { pcPaths } from "../lib/pc/paths";
import { SERVICE } from "../lib/pc/services";
import { FakeWindows, MemFs } from "./helpers/pc-fake";

const PROGRAM = "C:\\Program Files\\Kingdom Hospital";
const DATA = "C:\\ProgramData\\Kingdom Hospital";
const P = pcPaths(PROGRAM, DATA, "win32");
const DESKTOP = "C:\\Users\\Admin\\Desktop";
const CLOUD_LOGIN = "postgresql://cloud_user:Cl0ud-Secret-123@ep-x.neon.tech/hospital";
const APP_PW = "a".repeat(8) + "b3b3b3b3b3b3b3b3b3b3b3b3b3b3b3b3b3b3b3b3";
const ADMIN_PW = "c0ffee".repeat(8);
const AUTH = "5e55".repeat(24);
const LOCAL = `postgresql://kh_app:${APP_PW}@127.0.0.1:54329/kingdom_hospital`;
const lines = (n: number, what = "line") => Array.from({ length: n }, (_, i) => `${what} ${i + 1}`).join("\n") + "\n";

function pc(extra: Record<string, string> = {}) {
  const fs = new MemFs({
    [P.installFile]: JSON.stringify({ version: "0.1.0", port: 80, internalPort: 3811, pgPort: 54329 }),
    [P.configFile]: serializeEnv({ AUTH_SECRET: AUTH, DATABASE_URL: LOCAL, LOCAL_DATABASE_URL: LOCAL, CLOUD_DATABASE_URL: CLOUD_LOGIN, KH_ONLINE_URL: "https://web.example" }),
    [P.adminFile]: serializeEnv({ PG_ADMIN_USER: "kh_admin", PG_ADMIN_PASSWORD: ADMIN_PW }),
    [`${P.logs}\\install.log`]: lines(100, "install line"),
    [`${P.logs}\\KingdomHospitalApp.out.log`]: lines(5, "app out"),
    [`${P.logs}\\KingdomHospitalApp.err.log`]: "",
    [`${P.logs}\\postgres-Mon.log`]: lines(61, "postgres line"),
    [`${P.logs}\\notes.docx`]: "not a log",
    ...extra,
  });
  void fs.mkdirp(DESKTOP);
  const win = new FakeWindows(fs, P.services);
  for (const id of Object.values(SERVICE)) win.services.set(id, "running");
  const said: string[] = [];
  const opts: DiagnoseOptions = {
    paths: P,
    runner: win,
    flavor: "win32",
    now: new Date(2026, 11, 28, 10, 11, 12),
    fs,
    say: (l) => said.push(l),
    desktopDir: DESKTOP,
    system: () => ({ windows: "Windows 11 Pro 10.0.22631 x64", computerName: "KH-PC" }),
    machine: () => ({ computerName: "KH-PC", ipv4: ["192.168.1.10"] }),
    listening: async (port) => port !== 3811,
    readState: async () => ({ mode: "following", copiedAt: "2026-12-28T09:00:00.000Z", error: null }),
    freeBytes: async () => 120.5 * 2 ** 30,
  };
  return { fs, win, said, opts };
}

test("the diagnostics file has the sections the administrator will be asked for", async () => {
  const w = pc();
  w.win.respond = (c) => (c.cmd.endsWith("icacls.exe") ? { code: 0, stdout: `${c.args[0]} NT AUTHORITY\\SYSTEM:(OI)(CI)(F)\n  BUILTIN\\Administrators:(OI)(CI)(F)\n  NT AUTHORITY\\NETWORK SERVICE:(OI)(CI)(M)\n\nSuccessfully processed 1 files; Failed processing 0 files\n`, stderr: "" } : null);
  const { file, text } = await diagnose(w.opts);
  const t = text.replace(/\r/g, "");
  for (const heading of ["Kingdom Hospital PC diagnostics", "Ports", "Services", "Settings file (names only)", "PC database", "Disk space", "Access lists (who may open what)", "Logs (last 60 lines of each)"]) {
    assert.match(t, new RegExp(`^${heading.replace(/[()]/g, "\\$&")}$`, "m"), `a section called ${heading}`);
  }
  assert.match(t, /^Made: 2026-12-28 10:11$/m);
  assert.match(t, /^Installer version: 0\.1\.0$/m);
  assert.match(t, /^Windows: Windows 11 Pro 10\.0\.22631 x64$/m);
  assert.match(t, /^Computer: KH-PC$/m);
  assert.match(t, /^Addresses: http:\/\/192\.168\.1\.10, http:\/\/KH-PC$/m);
  assert.match(t, /^ {2}80 \(the address staff open\): listening$/m);
  assert.match(t, /^ {2}3811 \(the app, on this PC only\): not listening$/m);
  assert.match(t, /^ {2}54329 \(the database, on this PC only\): listening$/m);
  for (const id of Object.values(SERVICE)) assert.match(t, new RegExp(`^ {2}${id}\\r?\\n(?: {4}.*\\r?\\n)* {4}STATE +: 4 +RUNNING$`, "m"), `${id}'s state`);
  assert.match(t, /^ {2}AUTH_SECRET, CLOUD_DATABASE_URL, DATABASE_URL, KH_ONLINE_URL, LOCAL_DATABASE_URL$/m, "names only, sorted");
  assert.match(t, /^ {2}answers: yes$/m);
  assert.match(t, /^ {2}mode: following$/m);
  assert.match(t, /^ {2}last copy: 2026-12-28T09:00:00\.000Z$/m);
  assert.match(t, /^ {2}engine error: none$/m);
  assert.match(t, /^ {2}data folder's drive: 120\.5 GB free$/m);
  assert.match(t, /^ {2}Data folder:\n {4}NT AUTHORITY\\SYSTEM:\(OI\)\(CI\)\(F\)\n {4}BUILTIN\\Administrators:\(OI\)\(CI\)\(F\)\n {4}NT AUTHORITY\\NETWORK SERVICE:\(OI\)\(CI\)\(M\)$/m, "principals and rights, no path");
  assert.doesNotMatch(t, /Successfully processed/);
  assert.match(t, /^ {2}Settings file:$/m);
  assert.match(t, /^ {2}Administrator file:$/m);
  // The last 60 lines of each log: line 100 and line 41, not line 40.
  assert.match(t, /^ {2}--- install\.log ---$/m);
  assert.ok(t.includes("install line 100") && t.includes("install line 41") && !t.includes("install line 40\n"), "the last 60 lines of 100");
  assert.ok(t.includes("postgres line 61") && t.includes("postgres line 2\n") && !t.includes("postgres line 1\n"), "the last 60 of 61");
  assert.ok(t.includes("app out 1\n") && t.includes("app out 5"), "a short log in full");
  assert.match(t, /--- KingdomHospitalApp\.err\.log ---\n {4}\(empty\)/, "an empty log says so");
  assert.ok(!t.includes("not a log"), "only log files");
  assert.equal(file, `${DESKTOP}\\kingdom-hospital-diagnostics-20261228-1011.txt`);
  assert.equal(w.fs.files.get(file), text, "what is returned is what was written");
  assert.ok(w.said.some((l) => l.includes(file)), "the full path is printed");
});

test("it holds no secret", async () => {
  const w = pc({
    [`${P.logs}\\KingdomHospitalEngine.err.log`]: `starting\nconnecting to ${CLOUD_LOGIN}\npassword ${APP_PW} session ${AUTH} admin ${ADMIN_PW}\nplain line\n`,
  });
  w.win.respond = (c) =>
    c.cmd.endsWith("sc.exe") && c.args[1] === SERVICE.engine
      ? { code: 0, stdout: `SERVICE_NAME: ${SERVICE.engine}\n        STATE              : 4  RUNNING\n        NOTE: ${CLOUD_LOGIN} ${AUTH}\n`, stderr: "" }
      : c.cmd.endsWith("icacls.exe")
        ? { code: 0, stdout: `${c.args[0]} NT AUTHORITY\\SYSTEM:(F) ${ADMIN_PW}\n`, stderr: "" }
        : null;
  w.opts.readState = async () => ({ mode: "following", copiedAt: null, error: `could not reach ${CLOUD_LOGIN}: password ${APP_PW}` });
  const { text } = await diagnose(w.opts);
  for (const secret of [CLOUD_LOGIN, "Cl0ud-Secret-123", "ep-x.neon.tech", "cloud_user", APP_PW, ADMIN_PW, AUTH]) assert.ok(!text.includes(secret), `the file holds ${secret.slice(0, 10)}…`);
  assert.ok(!w.fs.files.get(`${DESKTOP}\\kingdom-hospital-diagnostics-20261228-1011.txt`)!.includes("Cl0ud-Secret-123"));
  assert.ok(text.includes("plain line") && text.includes("starting"), "the rest of the log stays");
  assert.match(text, /54329 \(the database, on this PC only\): listening/, "and the local address is not blacked out");
  assert.match(text, /CLOUD_DATABASE_URL/, "the name of a setting is shown, its value never");
});

test("a stopped database, a missing service and a folder it may not open are reported, not thrown", async () => {
  const w = pc();
  w.win.services.delete(SERVICE.db);
  w.win.failOn = (c) => (c.cmd.endsWith("icacls.exe") ? "Access is denied." : null);
  w.opts.readState = async () => {
    throw new Error("connect ECONNREFUSED 127.0.0.1:54329");
  };
  w.opts.listening = async () => false;
  w.opts.freeBytes = async () => {
    throw new Error("statfs failed");
  };
  const { text } = await diagnose(w.opts);
  const t = text.replace(/\r/g, "");
  assert.match(t, /^ {2}answers: no \(connect ECONNREFUSED 127\.0\.0\.1:54329\)$/m);
  assert.match(t, new RegExp(`^ {2}${SERVICE.db}\\n {4}\\(not installed\\)$`, "m"));
  assert.match(t, /^ {2}54329 \(the database, on this PC only\): not listening$/m);
  assert.match(t, /Data folder:\n {4}\(could not read: .*Access is denied/);
  assert.match(t, /^ {2}data folder's drive: \(could not read: statfs failed\)$/m);

  // Nothing to read at all: a PC where the installer never ran, or a user who may not open the data folder.
  const bare = pc();
  for (const k of [...bare.fs.files.keys()]) bare.fs.files.delete(k);
  const r = await diagnose(bare.opts);
  assert.match(r.text, /Installer version: unknown/);
  assert.match(r.text, /Settings file \(names only\)\r?\n {2}\(no settings file found; run this as an administrator\)/);
  assert.match(r.text, /Logs \(last 60 lines of each\)\r?\n {2}\(no log files found\)/);
});

test("the file name uses the time given, and goes to the logs folder when there is no desktop", async () => {
  const w = pc();
  const a = await diagnose({ ...w.opts, now: new Date(2027, 0, 5, 3, 7, 59) });
  assert.equal(a.file, `${DESKTOP}\\kingdom-hospital-diagnostics-20270105-0307.txt`);
  const noDesktop = await diagnose({ ...w.opts, desktopDir: "C:\\Users\\Nobody\\Desktop" });
  assert.equal(noDesktop.file, `${P.logs}\\kingdom-hospital-diagnostics-20261228-1011.txt`);
  const unset = await diagnose({ ...w.opts, desktopDir: undefined });
  assert.equal(unset.file, `${P.logs}\\kingdom-hospital-diagnostics-20261228-1011.txt`);
});

test("the Desktop is found where Windows keeps it: OneDrive's Desktop first, then the plain one, then the logs folder", async () => {
  const env = { USERPROFILE: "C:\\Users\\Admin", OneDrive: "C:\\Users\\Admin\\OneDrive" };
  const both = pc();
  await both.fs.mkdirp("C:\\Users\\Admin\\OneDrive\\Desktop");
  const a = await diagnose({ ...both.opts, desktopDir: undefined, env });
  assert.equal(a.file, "C:\\Users\\Admin\\OneDrive\\Desktop\\kingdom-hospital-diagnostics-20261228-1011.txt");

  const plain = pc();
  const b = await diagnose({ ...plain.opts, desktopDir: undefined, env });
  assert.equal(b.file, `${DESKTOP}\\kingdom-hospital-diagnostics-20261228-1011.txt`);

  const neither = pc();
  neither.fs.dirs.delete(DESKTOP);
  const c = await diagnose({ ...neither.opts, desktopDir: undefined, env });
  assert.equal(c.file, `${P.logs}\\kingdom-hospital-diagnostics-20261228-1011.txt`);
});

test("the file is for Windows' Notepad: lines end with CRLF there, with LF elsewhere", async () => {
  const w = pc();
  const win = await diagnose(w.opts);
  assert.ok(win.text.includes("\r\n") && !/[^\r]\n/.test(win.text));
  const posix = await diagnose({ ...w.opts, flavor: "posix", paths: pcPaths("/opt/kh", "/var/kh", "posix"), desktopDir: undefined, fs: new MemFs({}, "/") });
  assert.ok(!posix.text.includes("\r"));
});

test("the window waits for Enter, and says so", async () => {
  const stdin = new PassThrough();
  const out: string[] = [];
  let done = false;
  const waiting = pauseForEnter({ stdin, write: (s) => void out.push(s) }).then(() => void (done = true));
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(done, false, "still waiting");
  assert.match(out.join(""), /Press Enter to close this window\./);
  stdin.write("\n");
  await waiting;
  assert.equal(done, true);
});
