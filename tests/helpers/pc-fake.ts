import type { Fs } from "../../lib/pc/fs";
import { RunError, type RunOptions, type RunResult, type Runner } from "../../lib/pc/runner";

/** An in-memory folder tree with Windows paths, so the install can run on Linux with `flavor: "win32"`. */
export class MemFs implements Fs {
  readonly files = new Map<string, string>();
  readonly dirs = new Set<string>();
  /** Every path `remove` was called with. */
  readonly removed: string[] = [];

  constructor(
    seed: Record<string, string> = {},
    private readonly sep = "\\",
  ) {
    for (const [path, text] of Object.entries(seed)) {
      this.files.set(path, text);
      this.addParents(path);
    }
  }

  private parent(path: string): string {
    const i = path.lastIndexOf(this.sep);
    return i > 0 ? path.slice(0, i) : "";
  }
  private addParents(path: string) {
    for (let d = this.parent(path); d; d = this.parent(d)) this.dirs.add(d);
  }
  private enoent(path: string): never {
    throw Object.assign(new Error(`ENOENT: no such file or directory, '${path}'`), { code: "ENOENT" });
  }
  /** Files at or under a path. */
  under(path: string): string[] {
    return [...this.files.keys()].filter((k) => k === path || k.startsWith(path + this.sep));
  }

  async exists(path: string) {
    return this.files.has(path) || this.dirs.has(path) || this.under(path).length > 0 || [...this.dirs].some((d) => d.startsWith(path + this.sep));
  }
  async readText(path: string) {
    return this.files.get(path) ?? null;
  }
  async writeText(path: string, text: string) {
    this.addParents(path);
    this.files.set(path, text);
  }
  async append(path: string, text: string) {
    this.addParents(path);
    this.files.set(path, (this.files.get(path) ?? "") + text);
  }
  async mkdirp(path: string) {
    this.dirs.add(path);
    this.addParents(path);
  }
  async list(path: string) {
    const names = new Set<string>();
    for (const k of [...this.files.keys(), ...this.dirs]) if (k.startsWith(path + this.sep)) names.add(k.slice(path.length + 1).split(this.sep)[0]!);
    return [...names];
  }
  async rename(from: string, to: string) {
    const moved = this.under(from);
    const movedDirs = [...this.dirs].filter((d) => d === from || d.startsWith(from + this.sep));
    if (!moved.length && !movedDirs.length) this.enoent(from);
    for (const k of moved) {
      this.files.set(to + k.slice(from.length), this.files.get(k)!);
      this.files.delete(k);
    }
    for (const d of movedDirs) {
      this.dirs.delete(d);
      this.dirs.add(to + d.slice(from.length));
    }
    this.addParents(to);
  }
  async copy(from: string, to: string) {
    const text = this.files.get(from);
    if (text === undefined) this.enoent(from);
    this.addParents(to);
    this.files.set(to, text);
  }
  async remove(path: string) {
    this.removed.push(path);
    this.files.delete(path);
  }
  async removeTree(path: string) {
    this.removed.push(path);
    for (const k of this.under(path)) this.files.delete(k);
    for (const d of [...this.dirs]) if (d === path || d.startsWith(path + this.sep)) this.dirs.delete(d);
  }
}

export type Call = {
  seq: number;
  /** The install step that was running (from its `step: <name>` log line). */
  step: string;
  cmd: string;
  args: string[];
  opts: RunOptions;
  /** What the fake saw in the folder at the moment of the call. */
  seen: Record<string, string | null>;
};

/**
 * Stands in for Windows: records every command, and keeps just enough state (services, firewall rules, a database folder)
 * for the install to run through. A command it does not know exits 0.
 */
export class FakeWindows implements Runner {
  readonly calls: Call[] = [];
  step = "";
  readonly services = new Map<string, "running" | "stopped">();
  readonly rules: string[][] = [];
  /** Return a message to make that command fail with code 1. */
  failOn: (c: Call) => string | null = () => null;
  /** Return a result to answer a command in a chosen way (checked after failOn, before the built-in answers). */
  respond: (c: Call) => RunResult | null = () => null;
  /** Return a reason to make that command impossible to start at all, which no `allowFail` covers. */
  cannotStart: (c: Call) => string | null = () => null;

  constructor(
    private readonly fs: MemFs,
    private readonly servicesDir: string,
  ) {}

  async run(cmd: string, args: string[], opts: RunOptions = {}): Promise<RunResult> {
    const call: Call = { seq: this.calls.length + 1, step: this.step, cmd, args: [...args], opts, seen: {} };
    this.calls.push(call);
    const unstartable = this.cannotStart(call);
    if (unstartable) throw new RunError(`${cmd} could not be started: ${unstartable}`, null, "", "");
    const injected = this.failOn(call);
    const result = injected ? { code: 1, stdout: "", stderr: injected } : (this.respond(call) ?? (await this.handle(call)));
    if (result.code !== 0 && !opts.allowFail) {
      const why = (result.stderr || result.stdout).trim().split("\n")[0] ?? "";
      throw new RunError(`${cmd} ${args[0] ?? ""} stopped with code ${result.code}: ${why}`.replace(/\s+/g, " "), result.code, result.stdout, result.stderr);
    }
    return result;
  }

  /** Calls whose program is this one (by file name, any case, with or without .exe). */
  of(name: string): Call[] {
    return this.calls.filter((c) => c.cmd.split(/[\\/]/).pop()!.toLowerCase().replace(/\.exe$/, "") === name.toLowerCase());
  }

  private async handle(c: Call): Promise<RunResult> {
    const file = c.cmd.split(/[\\/]/).pop()!;
    const base = file.toLowerCase();
    const ok = (stdout = ""): RunResult => ({ code: 0, stdout, stderr: "" });
    const fail = (code: number, stderr: string): RunResult => ({ code, stdout: "", stderr });
    const [a0, a1] = c.args;
    const missing = fail(1060, "[SC] OpenService FAILED 1060: The specified service does not exist as an installed service.");

    if (base === "icacls.exe") {
      c.seen.target = await this.fs.readText(c.args[0]!);
      return ok();
    }
    if (base === "sc.exe") {
      const state = this.services.get(a1 ?? "");
      if (!state) return missing;
      if (a0 === "query") return ok(`SERVICE_NAME: ${a1}\n        STATE              : ${state === "running" ? "4  RUNNING" : "1  STOPPED"}\n`);
      if (a0 === "start") {
        if (state === "running") return fail(1056, "[SC] StartService FAILED 1056: An instance of the service is already running.");
        this.services.set(a1!, "running");
        return ok();
      }
      if (a0 === "stop") {
        if (state === "stopped") return fail(1062, "[SC] ControlService FAILED 1062: The service has not been started.");
        this.services.set(a1!, "stopped");
        return ok();
      }
      if (a0 === "delete") {
        this.services.delete(a1!);
        return ok();
      }
      return ok(); // config, failure
    }
    if (base === "pg_ctl.exe") {
      const name = c.args[c.args.indexOf("-N") + 1]!;
      if (a0 === "register") {
        if (this.services.has(name)) return fail(1, "pg_ctl: could not register service: Windows error 1073: The specified service already exists.");
        this.services.set(name, "stopped");
        return ok();
      }
      if (a0 === "unregister") {
        this.services.delete(name);
        return ok();
      }
      return ok();
    }
    if (base === "netsh.exe") {
      const name = c.args.find((a) => a.startsWith("name="));
      if (c.args[2] === "delete") {
        const i = this.rules.findIndex((r) => r.includes(name!));
        if (i < 0) return fail(1, "No rules match the specified criteria.");
        this.rules.splice(i, 1);
        return ok();
      }
      if (c.args[2] === "add") this.rules.push(c.args);
      return ok();
    }
    if (base === "initdb.exe") return this.initdb(c);
    if (c.cmd.startsWith(this.servicesDir) && base.endsWith(".exe")) {
      // A copy of the service wrapper: <program>\services\<id>.exe install | uninstall
      const id = file.replace(/\.exe$/i, "");
      if (a0 === "install") {
        if (!this.fs.files.has(c.cmd)) return fail(1, `${c.cmd} is missing`);
        if (!this.fs.files.has(`${this.servicesDir}\\${id}.xml`)) return fail(1, `${id}.xml is missing`);
        if (this.services.has(id)) return fail(1, "The specified service already exists.");
        this.services.set(id, "stopped");
        return ok();
      }
      if (a0 === "uninstall") {
        if (!this.services.has(id)) return fail(1, "The service is not installed.");
        if (this.services.get(id) === "running") return fail(1, "The service is running; stop it first.");
        this.services.delete(id);
        return ok();
      }
    }
    return ok();
  }

  /** Like the real one: refuses a folder that is not empty and a missing password file; makes the files the install then edits. */
  private async initdb(c: Call): Promise<RunResult> {
    const dir = c.args[c.args.indexOf("-D") + 1]!;
    const pwfile = c.args.find((a) => a.startsWith("--pwfile="))?.slice("--pwfile=".length);
    c.seen.pwfile = pwfile ? await this.fs.readText(pwfile) : null;
    if (!c.seen.pwfile) return { code: 1, stdout: "", stderr: "initdb: error: must specify a password for the superuser to enable password authentication" };
    if ((await this.fs.list(dir)).length) return { code: 1, stdout: "", stderr: `initdb: error: directory "${dir}" exists but is not empty` };
    await this.fs.writeText(`${dir}\\PG_VERSION`, "18\n");
    await this.fs.writeText(`${dir}\\postgresql.conf`, "#listen_addresses = 'localhost'\nmax_connections = 100\n");
    await this.fs.writeText(`${dir}\\pg_hba.conf`, "local all all trust\nhost all all 0.0.0.0/0 trust\nhost all all 127.0.0.1/32 scram-sha-256\n");
    return { code: 0, stdout: "", stderr: "" };
  }
}
