import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, test } from "node:test";
import { main } from "../lib/pc/main";

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

/** Runs the command and returns what it printed and its exit code. */
async function cli(argv: string[]) {
  const out: string[] = [];
  const err: string[] = [];
  const { log, error } = console;
  console.log = (...a: unknown[]) => void out.push(a.join(" "));
  console.error = (...a: unknown[]) => void err.push(a.join(" "));
  try {
    const code = await main(argv);
    return { code, out: out.join("\n"), err: err.join("\n") };
  } finally {
    console.log = log;
    console.error = error;
  }
}

test("the help text names every command", async () => {
  const r = await cli(["--help"]);
  assert.equal(r.code, 0);
  for (const word of ["install", "app", "engine", "--data", "--program", "--version"]) assert.ok(r.out.includes(word), `the help mentions ${word}`);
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
