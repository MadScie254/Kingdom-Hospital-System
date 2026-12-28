import { randomBytes } from "node:crypto";
import http from "node:http";
import os from "node:os";
import { posix, win32 } from "node:path";
import { ONLINE_URL } from "../offline/mode";
import { parseEnv, parseInstallInfo, serializeEnv, serializeInstallInfo } from "./config";
import { type Fs, nodeFs } from "./fs";
import { type Machine, addresses, guideAddresses, portFree as realPortFree } from "./net";
import { type Flavor, pcPaths } from "./paths";
import { type ProvisionOptions, provisionDatabase, waitForDatabase } from "./provision";
import type { RunOptions, RunResult, Runner } from "./runner";
import { ACCOUNT, FIREWALL_RULE, SERVICE, SID, winswXml } from "./services";

export const STEP_NAMES = ["folders", "permissions", "ports", "settings", "database files", "database service", "database", "app services", "firewall", "check"] as const;
export type StepName = (typeof STEP_NAMES)[number];

export type InstallResult = { port: number; internalPort: number; pgPort: number; computerName: string; addresses: string[] };

/** A step failed. `message` is for the administrator: what went wrong, what to do, and where the log is. */
export class InstallError extends Error {
  constructor(
    readonly step: string,
    message: string,
  ) {
    super(message);
    this.name = "InstallError";
  }
}

export type InstallOptions = {
  programDir: string;
  dataDir: string;
  version: string;
  flavor: Flavor;
  runner: Runner;
  /** One line at a time for the person watching: `step: <name>` and a few plain notes. The log file gets more. */
  log: (line: string) => void;
  portFree?: (port: number) => Promise<boolean>;
  fs?: Fs;
  /** Where the superuser's password file lives for the seconds initdb needs it. Default: this user's temporary folder. */
  tmpDir?: string;
  now?: () => Date;
  sleep?: (ms: number) => Promise<void>;
  provision?: (o: ProvisionOptions) => Promise<void>;
  waitForDatabase?: (url: string, ms: number) => Promise<void>;
  /** The status code of a GET, or a rejection when nothing answers. */
  httpStatus?: (url: string) => Promise<number>;
  machine?: () => Machine;
  /** The folder the services find without being told (ProgramData\Kingdom Hospital). Default: from the environment. */
  defaultDataDir?: string;
  timing?: { databaseMs?: number; checkMs?: number; pollMs?: number };
};

const APP_ROLE = "kh_app";
const ADMIN_ROLE = "kh_admin";
const DB_NAME = "kingdom_hospital";
const FAILURE_ACTIONS = "restart/60000/restart/60000/restart/60000";
const OUTSIDE_PORTS = [80, 8080];
const INSIDE_PORT_FROM = 3811;
const PG_PORT_FROM = 54329;

/** What to tell the administrator to do, by step. Every one ends in the same way: run the installer again, which finishes the job. */
const HINT: Record<StepName, string> = {
  folders: "Check that this PC's disk has free space, then run the installer again as an administrator.",
  permissions: "Run the installer again as an administrator.",
  ports: "Close the program that uses the port, or restart this PC, then run the installer again as an administrator.",
  settings: "Check that this PC's disk has free space, then run the installer again as an administrator.",
  "database files": "Restart this PC, then run the installer again as an administrator. Nothing was deleted: the files of a failed attempt are kept next to the data folder.",
  "database service": "Restart this PC, then run the installer again as an administrator.",
  database: "Restart this PC, then run the installer again as an administrator.",
  "app services": "Restart this PC, then run the installer again as an administrator.",
  firewall: "Run the installer again as an administrator.",
  check: "Restart this PC and wait two minutes. If the setup page does not open then, send the files in the logs folder to your support contact.",
};

const stamp = (d: Date) => d.toISOString().replace(/[-:]/g, "").replace("T", "-").slice(0, 15);
const sentence = (text: string) => text.replace(/\s+/g, " ").trim().replace(/[.\s]+$/, "") + ".";
const defaultSleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

function httpStatus(url: string): Promise<number> {
  return new Promise((resolve, reject) => {
    const req = http.get(url, { timeout: 5000, agent: false }, (res) => {
      res.resume();
      resolve(res.statusCode ?? 0);
    });
    req.on("timeout", () => req.destroy(new Error("timed out")));
    req.on("error", reject);
  });
}

/**
 * Sets up the hospital PC: folders, rules, ports, settings, the database, the three services and the firewall rule. Every step is safe to run
 * again, and a step that fails stops the install with an InstallError that says what to do. Nothing is ever deleted from the data folder: files
 * of a failed attempt are moved aside.
 */
export async function runInstall(o: InstallOptions): Promise<InstallResult> {
  const fs = o.fs ?? nodeFs();
  const path = o.flavor === "win32" ? win32 : posix;
  const paths = pcPaths(o.programDir, o.dataDir, o.flavor);
  const logFile = path.join(paths.logs, "install.log");
  const now = o.now ?? (() => new Date());
  const sleep = o.sleep ?? defaultSleep;
  const isFree = o.portFree ?? realPortFree;
  const provision = o.provision ?? provisionDatabase;
  const waitDb = o.waitForDatabase ?? ((url: string, ms: number) => waitForDatabase(url, ms));
  const getStatus = o.httpStatus ?? httpStatus;
  const timing = { databaseMs: 60_000, checkMs: 90_000, pollMs: 1000, ...o.timing };

  const bin = (...parts: string[]) => path.join(paths.program, ...parts);
  const node = bin("node", "node.exe");
  const cacheDir = bin("app", ".next", "cache");
  const stamped = (line: string) => `${now().toISOString().slice(0, 19)}Z ${line}\n`;
  /** The log file is a help, not a requirement: a line that cannot be written is dropped. */
  const note = async (line: string) => void (await fs.append(logFile, stamped(line)).catch(() => {}));
  const say = async (line: string) => {
    o.log(line);
    await note(line);
  };
  const run = async (cmd: string, args: string[], opts?: RunOptions): Promise<RunResult> => {
    await note(`run: ${[cmd, ...args].join(" ")}`);
    return o.runner.run(cmd, args, opts);
  };
  const gist = (r: RunResult) => ((r.stderr || r.stdout).split(/\r?\n/).find((l) => l.trim()) ?? "").trim();

  const detail = (e: unknown) => (e instanceof Error ? e.message : String(e)).slice(0, 400);
  const step = async <T>(name: StepName, fn: () => Promise<T>): Promise<T> => {
    await say(`step: ${name}`);
    try {
      return await fn();
    } catch (e) {
      await note(`failed at "${name}": ${detail(e)}`);
      if (e instanceof InstallError) throw e;
      throw new InstallError(name, `${sentence(detail(e))} ${HINT[name]} The details are in ${logFile}.`);
    }
  };
  /** Something this PC has that blocks the install (not a command that failed). */
  const blocked = (name: StepName, what: string) => new InstallError(name, `${sentence(what)} ${HINT[name]} The details are in ${logFile}.`);

  const startOk = async (id: string) => {
    const r = await run("sc.exe", ["start", id], { allowFail: true });
    if (r.code !== 0 && r.code !== 1056) throw new Error(`sc.exe start ${id} stopped with code ${r.code}: ${gist(r)}`);
  };
  const setFailureActions = (id: string) => run("sc.exe", ["failure", id, "reset=", "86400", "actions=", FAILURE_ACTIONS]);
  const adminUrl = async (pgPort: number) => {
    const admin = parseEnv((await fs.readText(paths.adminFile)) ?? "");
    if (!admin.PG_ADMIN_USER || !admin.PG_ADMIN_PASSWORD) {
      throw new Error(`The database administrator's password file ${paths.adminFile} is missing or empty, so this PC's database cannot be reached. Ask for help with the diagnostics file; do not delete the data folder`);
    }
    return `postgresql://${encodeURIComponent(admin.PG_ADMIN_USER)}:${encodeURIComponent(admin.PG_ADMIN_PASSWORD)}@127.0.0.1:${pgPort}/postgres`;
  };

  await note(`install ${o.version} started, program ${paths.program}, data ${paths.data}`);

  await step("folders", async () => {
    for (const dir of [paths.data, paths.config, paths.logs, paths.offlineChanges, cacheDir]) await fs.mkdirp(dir);
  });

  await step("permissions", async () => {
    // The data folder is for SYSTEM, Administrators and the services; everything made below it inherits that. The program folder keeps the rules
    // it came with, except the app's cache folder, which the app writes to.
    await run("icacls.exe", [paths.data, "/inheritance:r", "/grant:r", `${SID.system}:(OI)(CI)F`, `${SID.administrators}:(OI)(CI)F`, `${SID.networkService}:(OI)(CI)M`]);
    await run("icacls.exe", [cacheDir, "/grant", `${SID.networkService}:(OI)(CI)M`]);
  });

  const ports = await step("ports", async () => {
    const existing = await fs.readText(paths.installFile);
    if (existing !== null) {
      const info = parseInstallInfo(existing, paths.installFile);
      return { port: info.port, internalPort: info.internalPort, pgPort: info.pgPort };
    }
    let port: number | undefined;
    for (const candidate of OUTSIDE_PORTS) {
      if (await isFree(candidate)) {
        port = candidate;
        break;
      }
    }
    if (port === undefined) throw blocked("ports", `Port ${OUTSIDE_PORTS[0]} and port ${OUTSIDE_PORTS[1]} are both used by another program on this PC, so the hospital system has no port to answer on`);
    const firstFree = async (from: number, what: string) => {
      for (let p = from; p < from + 50; p++) if (p !== port && (await isFree(p))) return p;
      throw blocked("ports", `No free port was found from ${from} to ${from + 49} for ${what}`);
    };
    const internalPort = await firstFree(INSIDE_PORT_FROM, "the app");
    const pgPort = await firstFree(PG_PORT_FROM, "the database");
    return { port, internalPort, pgPort };
  });

  const appPassword = await step("settings", async () => {
    const existing = parseEnv((await fs.readText(paths.configFile)) ?? "");
    let password = "";
    try {
      const u = new URL(existing.DATABASE_URL ?? "");
      if (decodeURIComponent(u.username) === APP_ROLE) password = decodeURIComponent(u.password);
    } catch {
      /* no usable address yet */
    }
    if (!password) password = randomBytes(24).toString("hex");
    const url = `postgresql://${APP_ROLE}:${encodeURIComponent(password)}@127.0.0.1:${ports.pgPort}/${DB_NAME}`;
    const { AUTH_SECRET: _a, DATABASE_URL: _d, LOCAL_DATABASE_URL: _l, KH_ONLINE_URL: _w, KH_OFFLINE_DIR: _f, ...rest } = existing;
    await fs.writeText(
      paths.configFile,
      serializeEnv({
        AUTH_SECRET: existing.AUTH_SECRET || randomBytes(48).toString("hex"),
        DATABASE_URL: url,
        LOCAL_DATABASE_URL: url,
        KH_ONLINE_URL: existing.KH_ONLINE_URL || ONLINE_URL,
        KH_OFFLINE_DIR: existing.KH_OFFLINE_DIR || paths.offlineChanges,
        ...rest,
      }),
    );
    await fs.writeText(paths.installFile, serializeInstallInfo({ version: o.version, ...ports }));
    return password;
  });

  await step("database files", async () => {
    if (await fs.exists(paths.markerFile)) {
      await note("the database files were made by an earlier install; leaving them as they are");
      return;
    }
    if ((await fs.exists(paths.pgData)) && (await fs.list(paths.pgData)).length > 0) {
      const aside = path.join(paths.data, `data.unfinished-${stamp(now())}`);
      await fs.rename(paths.pgData, aside);
      await say(`A database folder left by an earlier attempt was moved to ${aside}. It is kept; nothing was deleted.`);
    }
    await fs.mkdirp(paths.pgData);

    // The administrator's password: made now, written to a file only SYSTEM and Administrators may open, and given to initdb in a second file
    // that is deleted straight after. It is on no command line.
    const adminPassword = randomBytes(24).toString("hex");
    await fs.writeText(paths.adminFile, "", { atomic: false });
    await run("icacls.exe", [paths.adminFile, "/inheritance:r", "/grant:r", `${SID.system}:F`, `${SID.administrators}:F`]);
    await fs.writeText(paths.adminFile, serializeEnv({ PG_ADMIN_USER: ADMIN_ROLE, PG_ADMIN_PASSWORD: adminPassword }), { atomic: false });

    // initdb drops the Administrators rights from its own token, so it cannot write into a folder only Administrators may use. The empty
    // database folder is open to Authenticated Users for as long as initdb runs, and the rules are reset the moment it stops, whatever happens.
    const pwfile = path.join(o.tmpDir ?? os.tmpdir(), `kh-pg-${randomBytes(6).toString("hex")}.pw`);
    await run("icacls.exe", [paths.pgData, "/grant", `${SID.authenticatedUsers}:(OI)(CI)M`]);
    let made = false;
    try {
      await fs.writeText(pwfile, `${adminPassword}\n`, { atomic: false });
      await run(bin("postgres", "bin", "initdb.exe"), ["-D", paths.pgData, "-U", ADMIN_ROLE, "--auth-host=scram-sha-256", "--auth-local=scram-sha-256", "-E", "UTF8", "--locale=C", `--pwfile=${pwfile}`, "--no-instructions"]);
      made = true;
    } finally {
      await fs.remove(pwfile).catch(() => {});
      await run("icacls.exe", [paths.pgData, "/reset", "/T", "/C", "/Q"], { allowFail: !made });
    }

    const confFile = path.join(paths.pgData, "postgresql.conf");
    const conf = ((await fs.readText(confFile)) ?? "").replace(/\s*$/, "\n");
    const logDir = paths.logs.replace(/\\/g, "/").replace(/'/g, "''");
    const settings = [
      "listen_addresses = '127.0.0.1'",
      `port = ${ports.pgPort}`,
      "max_connections = 50",
      "shared_buffers = 128MB",
      "timezone = 'UTC'",
      "log_timezone = 'UTC'",
      "logging_collector = on",
      `log_directory = '${logDir}'`,
      "log_filename = 'postgres-%a.log'",
      "log_truncate_on_rotation = on",
    ];
    await fs.writeText(confFile, `${conf}${settings.join("\n")}\n`);
    await fs.writeText(path.join(paths.pgData, "pg_hba.conf"), "host all all 127.0.0.1/32 scram-sha-256\nhost all all ::1/128 scram-sha-256\n");
    await fs.writeText(paths.markerFile, `${now().toISOString()} ${o.version}\n`);
  });

  await step("database service", async () => {
    const exists = (await run("sc.exe", ["query", SERVICE.db], { allowFail: true })).code === 0;
    if (!exists) await run(bin("postgres", "bin", "pg_ctl.exe"), ["register", "-N", SERVICE.db, "-D", paths.pgData, "-S", "auto", "-U", ACCOUNT]);
    await setFailureActions(SERVICE.db);
    await startOk(SERVICE.db);
    await waitDb(await adminUrl(ports.pgPort), timing.databaseMs);
  });

  await step("database", async () => {
    await provision({ adminUrl: await adminUrl(ports.pgPort), appRole: APP_ROLE, appPassword, dbName: DB_NAME });
    const local = parseEnv((await fs.readText(paths.configFile)) ?? "").LOCAL_DATABASE_URL;
    await run(node, [path.join("pc", "engine.cjs"), "setup"], { cwd: paths.program, env: { LOCAL_DATABASE_URL: local ?? "", KH_SQL_DIR: bin("sql") } });
  });

  await step("app services", async () => {
    const usual = o.defaultDataDir ?? win32.join(process.env.ProgramData || "C:\\ProgramData", "Kingdom Hospital");
    const trim = (p: string) => p.replace(/[\\/]+$/, "").toLowerCase();
    // The services find the usual data folder by themselves. Any other is named on their command line.
    const dataArgs = o.flavor === "win32" && trim(o.dataDir) === trim(usual) ? [] : ["--data", o.dataDir];
    const services = [
      { id: SERVICE.app, command: "app", name: "Kingdom Hospital app", description: "Runs the Kingdom Hospital system on this PC and serves it to the hospital's computers." },
      { id: SERVICE.engine, command: "engine", name: "Kingdom Hospital engine", description: "Keeps this PC's copy of the Kingdom Hospital data in step with the web app, and takes over when the internet is down." },
    ];
    for (const s of services) {
      const wrapper = path.join(paths.services, `${s.id}.exe`);
      if ((await run("sc.exe", ["query", s.id], { allowFail: true })).code === 0) {
        await run("sc.exe", ["stop", s.id], { allowFail: true });
        for (let i = 0; i < 30; i++) {
          const q = await run("sc.exe", ["query", s.id], { allowFail: true });
          if (q.code !== 0 || /STOPPED/.test(q.stdout)) break;
          await sleep(1000);
        }
        if (await fs.exists(wrapper)) await run(wrapper, ["uninstall"], { allowFail: true });
        if ((await run("sc.exe", ["query", s.id], { allowFail: true })).code === 0) await run("sc.exe", ["delete", s.id], { allowFail: true });
      }
      await fs.copy(path.join(paths.services, "winsw.exe"), wrapper);
      await fs.copy(path.join(paths.services, "winsw.exe.config"), `${wrapper}.config`);
      await fs.writeText(
        path.join(paths.services, `${s.id}.xml`),
        winswXml({ id: s.id, name: s.name, description: s.description, node, script: path.join("pc", "pc.cjs"), args: [s.command, ...dataArgs], workdir: paths.program, logs: paths.logs, depend: [SERVICE.db] }),
      );
      await run(wrapper, ["install"]);
      await run("sc.exe", ["config", s.id, "obj=", ACCOUNT]);
      await setFailureActions(s.id);
      await startOk(s.id);
    }
  });

  await step("firewall", async () => {
    await run("netsh.exe", ["advfirewall", "firewall", "delete", "rule", `name=${FIREWALL_RULE}`], { allowFail: true });
    await run("netsh.exe", ["advfirewall", "firewall", "add", "rule", `name=${FIREWALL_RULE}`, "dir=in", "action=allow", "protocol=TCP", `localport=${ports.port}`, "profile=any", "remoteip=LocalSubnet"]);
  });

  await step("check", async () => {
    const base = `http://127.0.0.1:${ports.port}`;
    const polls = Math.max(1, Math.ceil(timing.checkMs / timing.pollMs));
    const seconds = Math.round(timing.checkMs / 1000);
    let problem = "";
    for (let i = 0; i < polls; i++) {
      problem = "";
      for (const page of ["/login", "/setup"]) {
        const status = await getStatus(`${base}${page}`).catch((e: Error) => e.message);
        if (status !== 200) {
          problem = `The app did not answer on port ${ports.port} within ${seconds} seconds (${base}${page} gave ${status})`;
          break;
        }
      }
      if (!problem) {
        const q = await run("sc.exe", ["query", SERVICE.engine], { allowFail: true });
        if (!/RUNNING/.test(q.stdout)) problem = `The engine service ${SERVICE.engine} is not running (${/STATE\s*:\s*\d+\s+(\w+)/.exec(q.stdout)?.[1] ?? "not found"})`;
      }
      if (!problem) return;
      if (i < polls - 1) await sleep(timing.pollMs);
    }
    throw new Error(problem);
  });

  const machine = (o.machine ?? addresses)();
  const shown = guideAddresses(machine, ports.port);
  const result: InstallResult = { ...ports, computerName: machine.computerName, addresses: shown };
  const first = shown[0] ?? `http://localhost${ports.port === 80 ? "" : `:${ports.port}`}`;
  await fs.writeText(
    paths.resultFile,
    ["[result]", `port=${ports.port}`, `internalPort=${ports.internalPort}`, `pgPort=${ports.pgPort}`, `computerName=${machine.computerName}`, `address=${first}`, `addresses=${shown.join(" or ") || first}`, ""].join("\r\n"),
  );
  await say(`Setup finished. Open ${first} on a computer or phone on the hospital's network.`);
  return result;
}
