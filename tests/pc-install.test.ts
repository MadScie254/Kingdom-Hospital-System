import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import net from "node:net";
import { test } from "node:test";
import { parseEnv } from "../lib/pc/config";
import { InstallError, type InstallOptions, runInstall } from "../lib/pc/install";
import { portFree } from "../lib/pc/net";
import { pcPaths } from "../lib/pc/paths";
import type { ProvisionOptions } from "../lib/pc/provision";
import { ACCOUNT, FIREWALL_RULE, SERVICE, SID } from "../lib/pc/services";
import { FakeWindows, MemFs } from "./helpers/pc-fake";

const PROGRAM = "C:\\Program Files\\Kingdom Hospital";
const DATA = "C:\\ProgramData\\Kingdom Hospital";
const TMP = "C:\\Users\\Admin\\AppData\\Local\\Temp";
const P = pcPaths(PROGRAM, DATA, "win32");
const LOG = `${DATA}\\logs\\install.log`;
const STEPS = ["folders", "permissions", "ports", "settings", "database files", "database service", "database", "app services", "firewall", "check"];
const CLOUD_LOGIN = "postgresql://cloud_user:Cl0ud-Secret-123@ep-x.neon.tech/hospital";

/** A PC with nothing installed, a recording Windows, and fakes for the things that need a real database or a real web server. */
function world(seed: Record<string, string> = {}) {
  const fs = new MemFs({
    [`${P.services}\\winsw.exe`]: "WINSW-BINARY",
    [`${P.services}\\winsw.exe.config`]: "<configuration/>",
    ...seed,
  });
  const win = new FakeWindows(fs, P.services);
  const lines: string[] = [];
  const provisioned: ProvisionOptions[] = [];
  const dbWaits: { url: string; ms: number }[] = [];
  const gets: string[] = [];
  let status: (url: string) => number = () => 200;
  const base: InstallOptions = {
    programDir: PROGRAM,
    dataDir: DATA,
    version: "0.1.0",
    flavor: "win32",
    runner: win,
    fs,
    log: (line) => {
      lines.push(line);
      const step = /^step: (.*)$/.exec(line)?.[1];
      if (step) win.step = step;
    },
    portFree: async () => true,
    tmpDir: TMP,
    now: () => new Date("2026-12-28T10:11:12Z"),
    sleep: async () => {},
    provision: async (o) => void provisioned.push(o),
    waitForDatabase: async (url, ms) => void dbWaits.push({ url, ms }),
    httpStatus: async (url) => (gets.push(url), status(url)),
    machine: () => ({ computerName: "KH-PC", ipv4: ["192.168.1.10"] }),
    timing: { databaseMs: 60_000, checkMs: 90_000, pollMs: 1000 },
  };
  return {
    fs,
    win,
    lines,
    provisioned,
    dbWaits,
    gets,
    setStatus: (f: (url: string) => number) => void (status = f),
    run: (o: Partial<InstallOptions> = {}) => runInstall({ ...base, ...o }),
  };
}
type World = ReturnType<typeof world>;

const settings = async (w: World) => parseEnv((await w.fs.readText(P.configFile)) ?? "");
const admin = async (w: World) => parseEnv((await w.fs.readText(P.adminFile)) ?? "");
const stepNames = (w: World) => w.lines.filter((l) => l.startsWith("step: ")).map((l) => l.slice(6));
const decode = (s: string) => s.replace(/&quot;/g, '"').replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");
const tag = (xml: string, name: string) => [...xml.matchAll(new RegExp(`<${name}(?:\\s[^>]*)?(?:/>|>([^<]*)</${name}>)`, "g"))].map((m) => decode(m[1] ?? ""));
const hasArg = (call: { args: string[] }, ...words: string[]) => words.every((w) => call.args.includes(w));

test("the first install runs every step, in order, by name", async () => {
  const w = world();
  const result = await w.run();
  assert.deepEqual(stepNames(w), STEPS);
  const order = w.win.calls.map((c) => STEPS.indexOf(c.step));
  assert.ok(order.every((i) => i >= 0), "every command belongs to a named step");
  assert.deepEqual(order, [...order].sort((a, b) => a - b), "a step's commands are together, and the steps run in order");
  assert.deepEqual([...new Set(w.win.calls.map((c) => c.step))], ["permissions", "database files", "database service", "database", "app services", "firewall", "check"]);
  assert.deepEqual(result, { port: 80, internalPort: 3811, pgPort: 54329, computerName: "KH-PC", addresses: ["http://192.168.1.10", "http://KH-PC"] });
  const log = (await w.fs.readText(LOG)) ?? "";
  for (const s of STEPS) assert.ok(log.includes(`step: ${s}`), `the log file names ${s}`);
  for (const folder of [P.data, P.config, P.logs, P.offlineChanges, `${PROGRAM}\\app\\.next\\cache`]) assert.ok(await w.fs.exists(folder), `${folder} exists`);
  assert.equal(await w.fs.exists(`${P.data}\\data.unfinished-20261228-101112`), false, "nothing was set aside on a clean PC");
});

test("the settings file holds this PC's own secrets and the database address for the app's role", async () => {
  const w = world();
  await w.run();
  const s = await settings(w);
  assert.match(s.AUTH_SECRET!, /^[0-9a-f]{96}$/, "48 random bytes in hex");
  const url = new URL(s.DATABASE_URL!);
  assert.deepEqual([url.protocol, url.username, url.hostname, url.port, url.pathname], ["postgresql:", "kh_app", "127.0.0.1", "54329", "/kingdom_hospital"]);
  assert.match(url.password, /^[0-9a-f]{48}$/);
  assert.equal(s.LOCAL_DATABASE_URL, s.DATABASE_URL);
  assert.equal(s.KH_ONLINE_URL, "https://kingdom-hospital.dmwanjala254.workers.dev");
  assert.equal(s.KH_OFFLINE_DIR, P.offlineChanges);
  assert.equal(s.CLOUD_DATABASE_URL, undefined, "the cloud login comes from the setup page, not from the installer");
  assert.deepEqual(JSON.parse((await w.fs.readText(P.installFile))!), { version: "0.1.0", port: 80, internalPort: 3811, pgPort: 54329 });
  const a = await admin(w);
  assert.equal(a.PG_ADMIN_USER, "kh_admin");
  assert.match(a.PG_ADMIN_PASSWORD!, /^[0-9a-f]{48}$/);
  assert.notEqual(a.PG_ADMIN_PASSWORD, url.password, "the administrator and the app have different passwords");
  assert.deepEqual(w.provisioned, [{ adminUrl: `postgresql://kh_admin:${a.PG_ADMIN_PASSWORD}@127.0.0.1:54329/postgres`, appRole: "kh_app", appPassword: url.password, dbName: "kingdom_hospital" }]);
});

test("the data folder is for SYSTEM, Administrators and the network service only, and the program folder is left alone", async () => {
  const w = world();
  await w.run();
  const icacls = w.win.of("icacls");
  const on = (target: string) => icacls.filter((c) => c.args[0] === target);
  const data = on(P.data)[0]!;
  assert.deepEqual(data.args, [P.data, "/inheritance:r", "/grant:r", `${SID.system}:(OI)(CI)F`, `${SID.administrators}:(OI)(CI)F`, `${SID.networkService}:(OI)(CI)M`]);
  // The setup page saves the cloud login as the network service, so the settings folder stays writable for it; only the database administrator's file is closed.
  assert.equal(on(P.config).length, 0, "the settings folder inherits the data folder's rules");
  const cache = on(`${PROGRAM}\\app\\.next\\cache`)[0]!;
  assert.deepEqual(cache.args, [`${PROGRAM}\\app\\.next\\cache`, "/grant", `${SID.networkService}:(OI)(CI)M`]);
  const targets = new Set(icacls.map((c) => c.args[0]));
  assert.deepEqual([...targets].sort(), [P.data, `${PROGRAM}\\app\\.next\\cache`, P.pgData, P.adminFile].sort(), "no other folder's rules are touched");
  assert.ok(!icacls.some((c) => c.args.some((a) => a.includes(SID.users))), "ordinary users get nothing");
});

test("the database listens on this PC only", async () => {
  const w = world();
  await w.run();
  const conf = (await w.fs.readText(`${P.pgData}\\postgresql.conf`))!;
  const last = (key: string) => [...conf.matchAll(new RegExp(`^${key}\\s*=\\s*(.*)$`, "gm"))].map((m) => m[1]).at(-1);
  assert.equal(last("listen_addresses"), "'127.0.0.1'");
  assert.equal(last("port"), "54329");
  assert.equal(last("max_connections"), "50");
  assert.equal(last("shared_buffers"), "128MB");
  assert.equal(last("timezone"), "'UTC'");
  assert.equal(last("log_timezone"), "'UTC'");
  assert.equal(last("logging_collector"), "on");
  assert.equal(last("log_directory"), "'C:/ProgramData/Kingdom Hospital/logs'");
  const hba = ((await w.fs.readText(`${P.pgData}\\pg_hba.conf`))!).split("\n").filter((l) => l.trim() && !l.trim().startsWith("#"));
  assert.deepEqual(hba, ["host all all 127.0.0.1/32 scram-sha-256", "host all all ::1/128 scram-sha-256"]);
  assert.ok(!/0\.0\.0\.0|trust|local /.test(hba.join("\n")));
});

test("initdb gets only flags this PostgreSQL knows", { skip: !existsSync("/usr/lib/postgresql/16/bin/initdb") }, async () => {
  const help = spawnSync("/usr/lib/postgresql/16/bin/initdb", ["--help"], { encoding: "utf8" }).stdout;
  const w = world();
  await w.run();
  const call = w.win.of("initdb")[0]!;
  const flags = call.args.filter((a) => a.startsWith("-")).map((a) => a.split("=")[0]!);
  assert.deepEqual([...flags].sort(), ["--auth-host", "--auth-local", "--locale", "--no-instructions", "--pwfile", "-D", "-E", "-U"]);
  for (const f of flags) assert.match(help, new RegExp(`(^|[\\s,\\[])${f}(?=[=,\\s\\]]|$)`, "m"), `${f} is in initdb --help`);
  assert.deepEqual(
    call.args.filter((a) => !a.startsWith("--pwfile=")),
    ["-D", P.pgData, "-U", "kh_admin", "--auth-host=scram-sha-256", "--auth-local=scram-sha-256", "-E", "UTF8", "--locale=C", "--no-instructions"],
  );
  assert.ok(call.cmd.endsWith("postgres\\bin\\initdb.exe"));
});

test("the superuser password file is deleted after initdb and the password is on no command line", async () => {
  const w = world();
  await w.run();
  const initdb = w.win.of("initdb")[0]!;
  const pw = (await admin(w)).PG_ADMIN_PASSWORD!;
  assert.equal(initdb.seen.pwfile?.trim(), pw, "initdb read the password from the file");
  const pwfile = initdb.args.find((a) => a.startsWith("--pwfile="))!.slice(9);
  assert.ok(pwfile.startsWith(`${TMP}\\`), "in the user's temporary folder");
  assert.equal(await w.fs.exists(pwfile), false, "gone after the install");
  assert.ok(w.fs.removed.includes(pwfile));
  assert.deepEqual([...w.fs.files.keys()].filter((k) => k.startsWith(TMP)), []);
  assert.ok(!JSON.stringify(w.win.calls.map((c) => [c.cmd, ...c.args])).includes(pw), "on no command line");

  // initdb fails: the file still goes, and the temporary grant is still taken back.
  const failed = world();
  failed.win.failOn = (c) => (c.cmd.endsWith("initdb.exe") ? "initdb: error: could not create directory" : null);
  await assert.rejects(failed.run(), (e: unknown) => e instanceof InstallError && e.step === "database files");
  assert.deepEqual([...failed.fs.files.keys()].filter((k) => k.startsWith(TMP)), []);
  const grant = failed.win.of("icacls").findIndex((c) => c.args.includes(`${SID.authenticatedUsers}:(OI)(CI)M`));
  const reset = failed.win.of("icacls").findIndex((c) => hasArg(c, "/reset", "/T", "/C", "/Q"));
  assert.ok(grant >= 0 && reset > grant, "the broad grant is reset even when initdb fails");
});

test("the temporary grant for Authenticated Users comes before initdb and is reset straight after it", async () => {
  const w = world();
  await w.run();
  const calls = w.win.calls;
  const grant = calls.findIndex((c) => c.args.some((a) => a.startsWith(SID.authenticatedUsers)));
  const initdb = calls.findIndex((c) => c.cmd.endsWith("initdb.exe"));
  assert.ok(grant >= 0 && grant < initdb);
  assert.deepEqual(calls[grant]!.args, [P.pgData, "/grant", `${SID.authenticatedUsers}:(OI)(CI)M`]);
  assert.deepEqual(calls[initdb + 1]!.args, [P.pgData, "/reset", "/T", "/C", "/Q"], "the very next command puts the rules back");
  assert.equal(calls[initdb + 1]!.cmd.toLowerCase().endsWith("icacls.exe"), true);
  const later = calls.slice(initdb + 1).filter((c) => [c.cmd, ...c.args].some((a) => a.includes(SID.authenticatedUsers)));
  assert.deepEqual(later, [], "no later command mentions Authenticated Users");
});

test("the administrator password file is for SYSTEM and Administrators only", async () => {
  const w = world();
  await w.run();
  const calls = w.win.of("icacls").filter((c) => c.args[0] === P.adminFile);
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0]!.args, [P.adminFile, "/inheritance:r", "/grant:r", `${SID.system}:F`, `${SID.administrators}:F`]);
  assert.equal(calls[0]!.seen.target, "", "the file exists and is still empty when its rules are set: closed before the password goes in");
  assert.match((await w.fs.readText(P.adminFile))!, /PG_ADMIN_PASSWORD=[0-9a-f]{48}/);
});

test("the services depend on the database, restart on failure and run as the network service", async () => {
  const w = world();
  await w.run();
  for (const [id, command] of [[SERVICE.app, "app"], [SERVICE.engine, "engine"]] as const) {
    const xml = (await w.fs.readText(`${P.services}\\${id}.xml`))!;
    assert.deepEqual(tag(xml, "id"), [id]);
    assert.deepEqual(tag(xml, "depend"), [SERVICE.db]);
    assert.equal(tag(xml, "onfailure").length, 3);
    assert.deepEqual([...xml.matchAll(/<onfailure action="restart" delay="(\d+) sec"\/>/g)].map((m) => m[1]), ["10", "30", "60"]);
    assert.deepEqual(tag(xml, "executable"), [`${PROGRAM}\\node\\node.exe`]);
    assert.deepEqual(tag(xml, "argument"), ["pc\\pc.cjs", command]);
    assert.deepEqual(tag(xml, "workingdirectory"), [PROGRAM]);
    assert.deepEqual(tag(xml, "logpath"), [P.logs]);
    assert.deepEqual(tag(xml, "startmode"), ["Automatic"]);
    assert.equal(tag(xml, "serviceaccount").length + tag(xml, "env").length + tag(xml, "password").length, 0, "no account and no environment in the file");
    assert.equal(await w.fs.readText(`${P.services}\\${id}.exe`), "WINSW-BINARY");
    assert.equal(await w.fs.readText(`${P.services}\\${id}.exe.config`), "<configuration/>");
    const sc = w.win.of("sc");
    assert.ok(sc.some((c) => JSON.stringify(c.args) === JSON.stringify(["config", id, "obj=", ACCOUNT])), `${id} runs as ${ACCOUNT}`);
    assert.ok(w.win.of(id).some((c) => c.args[0] === "install" && c.cmd === `${P.services}\\${id}.exe`), `${id} is installed through its own copy of the wrapper`);
  }
  const failure = ["reset=", "86400", "actions=", "restart/60000/restart/60000/restart/60000"];
  for (const id of [SERVICE.db, SERVICE.app, SERVICE.engine]) assert.ok(w.win.of("sc").some((c) => JSON.stringify(c.args) === JSON.stringify(["failure", id, ...failure])), `${id} restarts on failure`);
  const register = w.win.of("pg_ctl")[0]!;
  assert.deepEqual(register.args, ["register", "-N", SERVICE.db, "-D", P.pgData, "-S", "auto", "-U", ACCOUNT]);
  assert.ok(register.cmd.endsWith("postgres\\bin\\pg_ctl.exe"));
  assert.deepEqual([...w.win.services.entries()].sort(), [[SERVICE.app, "running"], [SERVICE.db, "running"], [SERVICE.engine, "running"]].sort());
});

test("a data folder that is not the usual one is named on the service's command line, in one word", async () => {
  const odd = "D:\\Hospital Data";
  const w = world();
  await w.run({ dataDir: odd });
  const xml = (await w.fs.readText(`${P.services}\\${SERVICE.app}.xml`))!;
  assert.deepEqual(tag(xml, "argument"), ["pc\\pc.cjs", "app", "--data", `"${odd}"`]);
});

test("the engine's setup gets the SQL folder and the app role's address in its environment, never on its command line", async () => {
  const w = world();
  await w.run();
  const call = w.win.calls.find((c) => c.cmd.endsWith("node.exe"))!;
  assert.equal(call.step, "database");
  assert.deepEqual(call.args, ["pc\\engine.cjs", "setup"]);
  assert.equal(call.cmd, `${PROGRAM}\\node\\node.exe`);
  assert.equal(call.opts.cwd, PROGRAM);
  const s = await settings(w);
  assert.equal(call.opts.env?.LOCAL_DATABASE_URL, s.DATABASE_URL);
  assert.equal(call.opts.env?.KH_SQL_DIR, `${PROGRAM}\\sql`);
  assert.deepEqual(w.dbWaits.map((d) => d.ms), [60_000], "the install waited for the database to answer");
  assert.match(w.dbWaits[0]!.url, /^postgresql:\/\/kh_admin:[0-9a-f]{48}@127\.0\.0\.1:54329\/postgres$/);
});

test("no secret is in a command line, a service file or the log", async () => {
  const w = world({ [P.configFile]: `CLOUD_DATABASE_URL=${CLOUD_LOGIN}\n` });
  await w.run();
  const s = await settings(w);
  const secrets = [s.AUTH_SECRET!, new URL(s.DATABASE_URL!).password, (await admin(w)).PG_ADMIN_PASSWORD!, CLOUD_LOGIN, "Cl0ud-Secret-123"];
  assert.equal(s.CLOUD_DATABASE_URL, CLOUD_LOGIN, "the login is there, in the settings file");
  const serviceFiles = [...w.fs.files.keys()].filter((k) => k.startsWith(P.services) && /\.(xml|config)$/.test(k));
  assert.ok(serviceFiles.length >= 4);
  const places: [string, string][] = [
    ["a command line", JSON.stringify(w.win.calls.map((c) => [c.cmd, ...c.args]))],
    ["the log", w.lines.join("\n")],
    ["the log file", (await w.fs.readText(LOG)) ?? ""],
    ["install.json", (await w.fs.readText(P.installFile)) ?? ""],
    ["the result file", (await w.fs.readText(P.resultFile)) ?? ""],
    ...(await Promise.all(serviceFiles.map(async (f): Promise<[string, string]> => [f, (await w.fs.readText(f)) ?? ""]))),
  ];
  for (const [where, text] of places) for (const secret of secrets) assert.ok(!text.includes(secret), `${where} holds a secret`);
});

test("the firewall rule is for the local subnet on every profile and is replaced, not doubled, on a second run", async () => {
  const w = world();
  await w.run();
  const expected = ["advfirewall", "firewall", "add", "rule", `name=${FIREWALL_RULE}`, "dir=in", "action=allow", "protocol=TCP", "localport=80", "profile=any", "remoteip=LocalSubnet"];
  assert.deepEqual(w.win.rules, [expected]);
  const del = w.win.of("netsh")[0]!;
  assert.deepEqual(del.args, ["advfirewall", "firewall", "delete", "rule", `name=${FIREWALL_RULE}`]);
  assert.equal(del.opts.allowFail, true, "a missing rule is not an error");
  await w.run();
  assert.deepEqual(w.win.rules, [expected], "one rule after two installs");
});

test("a second install keeps the passwords, the session secret and the cloud login, does not run initdb, and reinstalls the services", async () => {
  const w = world();
  await w.run();
  await w.fs.writeText(P.configFile, `${(await w.fs.readText(P.configFile))}CLOUD_DATABASE_URL=${CLOUD_LOGIN}\nKH_ONLINE_URL=https://web.example\n`);
  const before = { settings: await settings(w), admin: await w.fs.readText(P.adminFile) };
  const calls = w.win.calls.length;
  // The app of the first install holds port 80 now, so a fresh look would call it busy.
  const again = await w.run({ portFree: async (p) => p !== 80 && p !== 3811 && p !== 54329, version: "0.2.0" });
  const after = await settings(w);
  assert.equal(after.AUTH_SECRET, before.settings.AUTH_SECRET);
  assert.equal(after.DATABASE_URL, before.settings.DATABASE_URL);
  assert.equal(after.CLOUD_DATABASE_URL, CLOUD_LOGIN);
  assert.equal(after.KH_ONLINE_URL, "https://web.example");
  assert.equal(await w.fs.readText(P.adminFile), before.admin);
  assert.deepEqual(JSON.parse((await w.fs.readText(P.installFile))!), { version: "0.2.0", port: 80, internalPort: 3811, pgPort: 54329 }, "ports kept, version updated");
  assert.equal(again.port, 80);
  const second = w.win.calls.slice(calls);
  assert.equal(second.filter((c) => c.cmd.endsWith("initdb.exe")).length, 0, "no second database");
  assert.equal(second.filter((c) => c.cmd.endsWith("pg_ctl.exe")).length, 0, "the database service is left as it is");
  for (const id of [SERVICE.app, SERVICE.engine]) {
    const mine = second.filter((c) => c.cmd.endsWith(`${id}.exe`) || (c.cmd.endsWith("sc.exe") && c.args[1] === id));
    const verbs = mine.map((c) => c.args[0]!);
    assert.ok(verbs.indexOf("stop") < verbs.indexOf("uninstall") && verbs.indexOf("uninstall") < verbs.indexOf("install") && verbs.indexOf("install") < verbs.lastIndexOf("start"), `${id}: stop, uninstall, install, start`);
  }
  assert.equal(w.provisioned.length, 2, "the role's password is set again from the settings file");
  assert.equal(w.provisioned[1]!.appPassword, new URL(before.settings.DATABASE_URL!).password);
  assert.deepEqual([...w.win.services.values()], ["running", "running", "running"]);
});

test("a failing step stops the install, names itself, and nothing runs after it", async () => {
  const w = world();
  w.win.failOn = (c) => (c.cmd.endsWith("pg_ctl.exe") && c.args[0] === "register" ? "pg_ctl: could not register service: access denied" : null);
  await assert.rejects(w.run(), (e: unknown) => {
    assert.ok(e instanceof InstallError);
    assert.equal(e.step, "database service");
    assert.match(e.message, /could not register service: access denied/, "what failed");
    assert.match(e.message, /run the installer again as an administrator/i, "what to do");
    assert.ok(e.message.includes(LOG), "where the log is");
    assert.doesNotMatch(e.message, /\n\s+at /, "no stack trace");
    return true;
  });
  assert.equal(w.win.calls.at(-1)!.args[0], "register", "the failing command is the last one that ran");
  assert.deepEqual(stepNames(w), STEPS.slice(0, STEPS.indexOf("database service") + 1));
  assert.equal(w.provisioned.length, 0);
  assert.deepEqual(w.fs.removed.filter((p) => p.startsWith(DATA)), [], "nothing was deleted from the data folder");
  assert.ok(await w.fs.exists(P.markerFile), "the database files are done, so the next run does not make them again");
  assert.match((await w.fs.readText(LOG))!, /could not register service: access denied/, "the log holds the reason");

  w.win.failOn = () => null;
  w.lines.length = 0;
  await w.run();
  assert.deepEqual(stepNames(w), STEPS, "the second run finishes every step");
  assert.equal(w.win.of("initdb").length, 1, "and does not make the database again");
  assert.deepEqual([...w.win.services.values()], ["running", "running", "running"]);
});

test("a database that does not answer in time stops the install at the database service", async () => {
  const w = world();
  await assert.rejects(
    w.run({ waitForDatabase: async () => { throw new Error("The database did not answer within 60 seconds (connect ECONNREFUSED 127.0.0.1:54329)."); } }),
    (e: unknown) => e instanceof InstallError && e.step === "database service" && /did not answer within 60 seconds/.test(e.message) && e.message.includes(LOG),
  );
});

test("port 80 busy means 8080, both busy is a plain error", async () => {
  const w = world();
  const r = await w.run({ portFree: async (p) => p !== 80 });
  assert.equal(r.port, 8080);
  assert.equal(JSON.parse((await w.fs.readText(P.installFile))!).port, 8080);
  assert.ok(w.win.rules[0]!.includes("localport=8080"));
  assert.deepEqual(r.addresses, ["http://192.168.1.10:8080", "http://KH-PC:8080"]);

  const inner = world();
  const r2 = await inner.run({ portFree: async (p) => p !== 3811 });
  assert.equal(r2.internalPort, 3812, "the first free port from 3811");

  const both = world();
  await assert.rejects(both.run({ portFree: async (p) => p !== 80 && p !== 8080 }), (e: unknown) => {
    assert.ok(e instanceof InstallError);
    assert.equal(e.step, "ports");
    assert.match(e.message, /port 80/);
    assert.match(e.message, /8080/);
    assert.match(e.message, /another program/i);
    assert.ok(e.message.includes(LOG));
    return true;
  });
  assert.deepEqual(stepNames(both), ["folders", "permissions", "ports"]);
  assert.equal(both.win.calls.filter((c) => c.step !== "permissions").length, 0, "nothing else ran");
});

test("portFree sees a real listener", async () => {
  const server = net.createServer();
  await new Promise<void>((resolve) => server.listen(0, "0.0.0.0", () => resolve()));
  const { port } = server.address() as net.AddressInfo;
  try {
    assert.equal(await portFree(port), false, "busy while a program listens");
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
  assert.equal(await portFree(port), true, "free again once it has stopped");
});

test("a data folder left half-made is moved aside, never deleted, and the install goes on", async () => {
  const w = world({ [`${P.pgData}\\PG_VERSION`]: "18\n", [`${P.pgData}\\base\\1\\1259`]: "half a table", [`${P.pgData}\\postgresql.conf`]: "# from the power cut\n" });
  await w.run();
  const aside = `${P.data}\\data.unfinished-20261228-101112`;
  assert.equal(await w.fs.readText(`${aside}\\PG_VERSION`), "18\n");
  assert.equal(await w.fs.readText(`${aside}\\base\\1\\1259`), "half a table");
  assert.equal(await w.fs.readText(`${aside}\\postgresql.conf`), "# from the power cut\n");
  assert.deepEqual(w.fs.removed.filter((p) => p.startsWith(DATA)), [], "nothing was deleted");
  assert.equal(w.win.of("initdb").length, 1);
  assert.match((await w.fs.readText(`${P.pgData}\\postgresql.conf`))!, /listen_addresses = '127.0.0.1'/, "a new database stands where the old one was");
  assert.ok(await w.fs.exists(P.markerFile));
  assert.ok(w.lines.some((l) => l.includes(aside)), "the log says where the old files went");
});

test("the check waits for the pages and the engine, and says in plain words what never came", async () => {
  const w = world();
  let polls = 0;
  w.setStatus((url) => (url.endsWith("/login") && polls++ < 3 ? 503 : 200));
  await w.run();
  assert.deepEqual([...new Set(w.gets)], ["http://127.0.0.1:80/login", "http://127.0.0.1:80/setup"]);
  assert.equal(w.gets.filter((u) => u.endsWith("/login")).length, 4, "three refusals, then it answered");

  const never = world();
  never.setStatus(() => 503);
  await assert.rejects(never.run({ timing: { databaseMs: 1000, checkMs: 5000, pollMs: 1000 } }), (e: unknown) => {
    assert.ok(e instanceof InstallError);
    assert.equal(e.step, "check");
    assert.match(e.message, /did not answer/i);
    assert.match(e.message, /http:\/\/127\.0\.0\.1:80\/login/);
    assert.ok(e.message.includes(P.logs), "points at the service logs");
    return true;
  });
  assert.equal(never.gets.length, 5, "it looked once a second for five seconds");

  const noEngine = world();
  noEngine.setStatus(() => (noEngine.win.services.set(SERVICE.engine, "stopped"), 200));
  await assert.rejects(noEngine.run({ timing: { databaseMs: 1000, checkMs: 3000, pollMs: 1000 } }), (e: unknown) => e instanceof InstallError && e.step === "check" && /engine/i.test(e.message) && e.message.includes(SERVICE.engine));
});

test("the result file tells the installer's last page where to open the app", async () => {
  const w = world();
  await w.run();
  const ini = (await w.fs.readText(P.resultFile))!;
  assert.match(ini, /^\[result\]\r?\n/);
  const kv = Object.fromEntries(ini.split(/\r?\n/).filter((l) => l.includes("=")).map((l) => [l.slice(0, l.indexOf("=")), l.slice(l.indexOf("=") + 1)]));
  assert.deepEqual(kv, { port: "80", internalPort: "3811", pgPort: "54329", computerName: "KH-PC", address: "http://192.168.1.10", addresses: "http://192.168.1.10 or http://KH-PC" });
  const noNet = world();
  await noNet.run({ machine: () => ({ computerName: "KH-PC", ipv4: [] }) });
  assert.match((await noNet.fs.readText(P.resultFile))!, /^address=http:\/\/KH-PC$/m, "no network yet: the computer's name");
});
