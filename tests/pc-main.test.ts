import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, test } from "node:test";
import { type MainIO, main } from "../lib/pc/main";
import { FakeWindows, MemFs } from "./helpers/pc-fake";

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

/** Runs the command and returns what it printed and its exit code. */
async function cli(argv: string[], io: MainIO = {}) {
  const out: string[] = [];
  const err: string[] = [];
  const { log, error } = console;
  console.log = (...a: unknown[]) => void out.push(a.join(" "));
  console.error = (...a: unknown[]) => void err.push(a.join(" "));
  try {
    const code = await main(argv, io);
    return { code, out: out.join("\n"), err: err.join("\n") };
  } finally {
    console.log = log;
    console.error = error;
  }
}

test("the help text names every command", async () => {
  const r = await cli(["--help"]);
  assert.equal(r.code, 0);
  for (const word of ["install", "app", "engine", "precheck", "uninstall", "diagnose", "push-file", "--delete-data", "--pause", "--data", "--program", "--version"]) assert.ok(r.out.includes(word), `the help mentions ${word}`);
});

test("an unknown command is code 1 and the help text", async () => {
  const r = await cli(["frobnicate"]);
  assert.equal(r.code, 1);
  assert.match(r.err, /Unknown command "frobnicate"/);
});

test("install without a version is a plain message and code 2", async () => {
  const r = await cli(["install", "--data", join(tmpdir(), "kh-none"), "--program", join(tmpdir(), "kh-none-p")]);
  assert.equal(r.code, 2);
  assert.match(r.err, /--version/);
});

test("install stops with code 1, names the step and says where the log is, when a step fails", async () => {
  // This computer is not Windows, so the first command (icacls.exe) cannot start: the install stops at its second step.
  const dir = mkdtempSync(join(tmpdir(), "kh-pc-main-"));
  dirs.push(dir);
  const program = join(dir, "program");
  const data = join(dir, "data");
  const r = await cli(["install", "--program", program, "--data", data, "--version", "0.0.1"]);
  assert.equal(r.code, 1);
  assert.match(r.err, /^Setup stopped at "permissions": /);
  assert.ok(r.err.includes(join(data, "logs", "install.log")), "names the log file");
  assert.match(r.err, /run the installer again as an administrator/i);
  assert.ok(existsSync(join(data, "logs", "install.log")));
  const log = readFileSync(join(data, "logs", "install.log"), "utf8");
  assert.match(log, /step: folders/);
  assert.match(log, /step: permissions/);
  assert.doesNotMatch(r.out + log, /\bAUTH_SECRET\b/);
});

test("precheck on a PC that was never installed says so and allows the install (code 0)", async () => {
  const dir = mkdtempSync(join(tmpdir(), "kh-pc-main-"));
  dirs.push(dir);
  const r = await cli(["precheck", "--program", join(dir, "program"), "--data", join(dir, "data")]);
  assert.equal(r.code, 0);
  assert.match(r.out, /No earlier install/);
});

test("uninstall --delete-data refuses a data folder that is not named Kingdom Hospital: code 1, nothing run", async () => {
  const dir = mkdtempSync(join(tmpdir(), "kh-pc-main-"));
  dirs.push(dir);
  const data = join(dir, "data");
  mkdirSync(data);
  writeFileSync(join(data, "keep.txt"), "patients");
  const r = await cli(["uninstall", "--delete-data", "--program", join(dir, "program"), "--data", data]);
  assert.equal(r.code, 1);
  assert.match(r.err, /not named "Kingdom Hospital"/);
  assert.equal(readFileSync(join(data, "keep.txt"), "utf8"), "patients");
});

test("uninstall keeps the data folder unless --delete-data is given, and then deletes only the folder named Kingdom Hospital", async () => {
  const dir = mkdtempSync(join(tmpdir(), "kh-pc-main-"));
  dirs.push(dir);
  const data = join(dir, "Kingdom Hospital");
  mkdirSync(join(data, "data"), { recursive: true });
  writeFileSync(join(data, "data", "PG_VERSION"), "18");
  writeFileSync(join(dir, "neighbour.txt"), "not ours");
  const runner = new FakeWindows(new MemFs(), join(dir, "program", "services"));
  const kept = await cli(["uninstall", "--program", join(dir, "program"), "--data", data], { runner });
  assert.equal(kept.code, 0);
  assert.ok(existsSync(join(data, "data", "PG_VERSION")), "the patients' data is still there");
  assert.match(kept.out, /was kept/);
  const gone = await cli(["uninstall", "--delete-data", "--program", join(dir, "program"), "--data", data], { runner });
  assert.equal(gone.code, 0);
  assert.ok(!existsSync(data), "the data folder is gone");
  assert.ok(existsSync(join(dir, "neighbour.txt")), "its neighbour is not");
});

test("diagnose writes its file, prints where it is, and holds nothing from the settings file", async () => {
  const dir = mkdtempSync(join(tmpdir(), "kh-pc-main-"));
  dirs.push(dir);
  const data = join(dir, "data");
  mkdirSync(join(data, "config"), { recursive: true });
  writeFileSync(join(data, "config", "pc.env"), "AUTH_SECRET=very-secret-session-value-123\n");
  const r = await cli(["diagnose", "--program", join(dir, "program"), "--data", data]);
  assert.equal(r.code, 0);
  const line = r.out.split("\n").find((l) => l.includes("kingdom-hospital-diagnostics-"));
  assert.ok(line, "prints the path");
  const file = line!.slice(line!.indexOf(data));
  const text = readFileSync(file, "utf8");
  assert.match(text, /^Kingdom Hospital PC diagnostics/);
  assert.match(text, /AUTH_SECRET/);
  assert.ok(!text.includes("very-secret-session-value-123"));
});

test("push-file without a file name is a plain message and code 2", async () => {
  const dir = mkdtempSync(join(tmpdir(), "kh-pc-main-"));
  dirs.push(dir);
  const r = await cli(["push-file", "--program", join(dir, "program"), "--data", join(dir, "data")]);
  assert.equal(r.code, 2);
  assert.match(r.err, /Give the file/);
});
