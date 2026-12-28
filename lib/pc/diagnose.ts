import { statfs } from "node:fs/promises";
import os from "node:os";
import { posix, win32 } from "node:path";
import { redact } from "../offline/redact";
import { type InstallInfo, parseEnv, parseInstallInfo } from "./config";
import { type Fs, nodeFs } from "./fs";
import { type Machine, addresses, guideAddresses, portFree } from "./net";
import type { Flavor, PcPaths } from "./paths";
import { type PcState, readPcState } from "./precheck";
import type { Runner } from "./runner";
import { SERVICE } from "./services";

export type DiagnoseOptions = {
  paths: PcPaths;
  runner: Runner;
  flavor: Flavor;
  /** The time shown in the file and used in its name (local time). */
  now: Date;
  /** Where progress goes (the path of the file, at the end). Default: nowhere. */
  say?: (line: string) => void;
  fs?: Fs;
  /** The running user's Desktop. Default: OneDrive's Desktop when there is one, else `%USERPROFILE%\Desktop`. The file goes to the logs folder when there is none. */
  desktopDir?: string;
  /** The environment variables to find the Desktop with. Default: this process's. */
  env?: Record<string, string | undefined>;
  system?: () => { windows: string; computerName: string };
  machine?: () => Machine;
  /** Is something listening on this port on this PC? Default: it cannot be bound, so something holds it. */
  listening?: (port: number) => Promise<boolean>;
  readState?: (databaseUrl: string) => Promise<PcState>;
  /** Free bytes on the drive that holds a folder. */
  freeBytes?: (dir: string) => Promise<number>;
};

const LOG_LINES = 60;
const LOCAL_HOSTS = new Set(["127.0.0.1", "localhost", "::1", "[::1]"]);

const pad = (n: number) => String(n).padStart(2, "0");
const stamp = (d: Date) => `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}`;
const why = (e: unknown) => (e instanceof Error ? e.message : String(e)).split("\n")[0]!.trim();

/**
 * Every value in the settings that must never reach a screenshot or an e-mail: the session secret, every password, the cloud login as a whole.
 * A login on this PC (127.0.0.1) gives only its password, so the local address stays readable in the file.
 */
function secretsOf(...envs: Record<string, string>[]): string[] {
  const out = new Set<string>();
  for (const env of envs) {
    for (const [name, value] of Object.entries(env)) {
      if (!value) continue;
      if (/^postgres(?:ql)?:\/\//i.test(value)) {
        try {
          const u = new URL(value);
          if (LOCAL_HOSTS.has(u.hostname)) {
            if (u.password) out.add(decodeURIComponent(u.password));
          } else {
            out.add(value);
          }
        } catch {
          out.add(value);
        }
      } else if (/PASSWORD|SECRET|TOKEN|KEY/i.test(name)) {
        out.add(value);
      }
    }
  }
  return [...out];
}

/** What `icacls` printed, as `principal:rights` lines: the path is taken out, and so are the blank lines and the summary. */
function aclLines(stdout: string, target: string): string[] {
  const lines = stdout.split(/\r?\n/).map((l) => l.trim());
  if (lines[0]?.toLowerCase().startsWith(target.toLowerCase())) lines[0] = lines[0].slice(target.length).trim();
  return lines.filter((l) => l && !/^(successfully processed|failed processing)/i.test(l));
}

/**
 * Writes the file an administrator sends when the PC does not work: versions, ports, services, which settings exist (names only), whether the
 * PC's database answers, free disk space, who may open the data folder, and the end of every log. Nothing in it can open the PC: every line goes
 * through `redact` with the cloud login, the database passwords and the session secret. It reports what it cannot read and never stops for it.
 */
export async function diagnose(o: DiagnoseOptions): Promise<{ file: string; text: string }> {
  const fs = o.fs ?? nodeFs();
  const path = o.flavor === "win32" ? win32 : posix;
  const say = o.say ?? (() => {});
  const { paths, runner } = o;
  const out: string[] = [];
  const line = (s = "") => void out.push(s);
  const section = (title: string) => {
    line();
    line(title);
  };

  // What to hide comes first: the settings file and the administrator file are read only for their secrets and their key names.
  let settings: Record<string, string> | null = null;
  let settingsProblem = "no settings file found; run this as an administrator";
  try {
    const text = await fs.readText(paths.configFile);
    if (text !== null) settings = parseEnv(text);
  } catch (e) {
    settingsProblem = `could not read it: ${why(e)}; run this as an administrator`;
  }
  let admin: Record<string, string> = {};
  try {
    const text = await fs.readText(paths.adminFile);
    if (text !== null) admin = parseEnv(text);
  } catch {
    // Not an administrator: the file stays closed, and its password is not in anything this prints.
  }
  const secrets = secretsOf(settings ?? {}, admin);

  let info: InstallInfo | null = null;
  try {
    const text = await fs.readText(paths.installFile);
    if (text !== null) info = parseInstallInfo(text, paths.installFile);
  } catch {
    // Reported below as an unknown version and unknown ports.
  }
  const sys = (o.system ?? (() => ({ windows: `${os.version()} ${os.release()} ${os.arch()}`, computerName: os.hostname() })))();
  const machine = (o.machine ?? (() => addresses()))();

  line("Kingdom Hospital PC diagnostics");
  line(`Made: ${o.now.getFullYear()}-${pad(o.now.getMonth() + 1)}-${pad(o.now.getDate())} ${pad(o.now.getHours())}:${pad(o.now.getMinutes())}`);
  line(`Installer version: ${info?.version ?? "unknown"}`);
  line(`Windows: ${sys.windows}`);
  line(`Computer: ${sys.computerName}`);
  line(`Addresses: ${info ? guideAddresses(machine, info.port).join(", ") || "none found" : "unknown"}`);

  section("Ports");
  if (info) {
    const isListening = o.listening ?? (async (port: number) => !(await portFree(port)));
    for (const [port, what] of [
      [info.port, "the address staff open"],
      [info.internalPort, "the app, on this PC only"],
      [info.pgPort, "the database, on this PC only"],
    ] as const) {
      let state: string;
      try {
        state = (await isListening(port)) ? "listening" : "not listening";
      } catch (e) {
        state = `could not be checked (${why(e)})`;
      }
      line(`  ${port} (${what}): ${state}`);
    }
  } else {
    line("  (not known: no install information found)");
  }

  section("Services");
  for (const id of [SERVICE.db, SERVICE.app, SERVICE.engine]) {
    line(`  ${id}`);
    try {
      const q = await runner.run("sc.exe", ["query", id], { allowFail: true });
      if (q.code !== 0) line("    (not installed)");
      else for (const l of q.stdout.split(/\r?\n/).map((s) => s.trim()).filter(Boolean)) line(`    ${l}`);
    } catch (e) {
      line(`    (could not be asked: ${why(e)})`);
    }
  }

  section("Settings file (names only)");
  line(settings ? `  ${Object.keys(settings).sort().join(", ") || "(empty)"}` : `  (${settingsProblem})`);

  section("PC database");
  const url = settings?.DATABASE_URL ?? settings?.LOCAL_DATABASE_URL;
  if (!url) {
    line("  answers: no (the settings file has no database address)");
  } else {
    try {
      const state = await (o.readState ?? readPcState)(url);
      line("  answers: yes");
      line(`  mode: ${state.mode}`);
      line(`  last copy: ${state.copiedAt ?? "never"}`);
      line(`  engine error: ${state.error ?? "none"}`);
    } catch (e) {
      line(`  answers: no (${why(e)})`);
    }
  }

  section("Disk space");
  try {
    const free = await (o.freeBytes ?? (async (dir: string) => { const s = await statfs(dir); return Number(s.bavail) * Number(s.bsize); }))(paths.data);
    line(`  data folder's drive: ${(free / 2 ** 30).toFixed(1)} GB free`);
  } catch (e) {
    line(`  data folder's drive: (could not read: ${why(e)})`);
  }

  section("Access lists (who may open what)");
  for (const [label, target] of [
    ["Data folder", paths.data],
    ["Settings file", paths.configFile],
    ["Administrator file", paths.adminFile],
  ] as const) {
    line(`  ${label}:`);
    try {
      const r = await runner.run("icacls.exe", [target], { allowFail: true });
      if (r.code !== 0) line(`    (could not read: ${((r.stderr || r.stdout).split(/\r?\n/)[0] ?? "").trim() || `code ${r.code}`})`);
      else for (const l of aclLines(r.stdout, target)) line(`    ${l}`);
    } catch (e) {
      line(`    (could not read: ${why(e)})`);
    }
  }

  section(`Logs (last ${LOG_LINES} lines of each)`);
  let names: string[] = [];
  try {
    names = (await fs.list(paths.logs)).filter((n) => /\.log$/i.test(n)).sort();
  } catch {
    // No logs folder yet.
  }
  if (!names.length) line("  (no log files found)");
  for (const name of names) {
    line(`  --- ${name} ---`);
    try {
      const text = (await fs.readText(path.join(paths.logs, name))) ?? "";
      const tail = text.split(/\r?\n/).filter((l) => l.trim() !== "").slice(-LOG_LINES);
      if (!tail.length) line("    (empty)");
      for (const l of tail) line(`    ${l.trimEnd()}`);
    } catch (e) {
      line(`    (could not read: ${why(e)})`);
    }
  }

  // Everything above has been through no filter yet: this is the one that matters.
  const eol = o.flavor === "win32" ? "\r\n" : "\n";
  const text = out.map((l) => redact(l, secrets)).join(eol) + eol;

  const env = o.env ?? process.env;
  const candidates = o.desktopDir
    ? [o.desktopDir]
    : o.flavor === "win32"
      ? [env.OneDrive && win32.join(env.OneDrive, "Desktop"), env.USERPROFILE && win32.join(env.USERPROFILE, "Desktop")]
      : [];
  let dir = paths.logs;
  for (const candidate of candidates) {
    if (candidate && (await fs.exists(candidate))) {
      dir = candidate;
      break;
    }
  }
  const file = path.join(dir, `kingdom-hospital-diagnostics-${stamp(o.now)}.txt`);
  await fs.writeText(file, text);
  say(`The diagnostics file is ${file}`);
  return { file, text };
}

/** Keeps a window open until Enter is pressed (or the input ends), so an administrator who double-clicked the shortcut can read the path. */
export function pauseForEnter(o: { stdin: NodeJS.ReadableStream; write: (s: string) => void }): Promise<void> {
  o.write("\nPress Enter to close this window.\n");
  return new Promise((resolve) => {
    const done = () => {
      o.stdin.off("data", done);
      o.stdin.off("end", done);
      (o.stdin as { pause?: () => void }).pause?.();
      resolve();
    };
    o.stdin.once("data", done);
    o.stdin.once("end", done);
  });
}
