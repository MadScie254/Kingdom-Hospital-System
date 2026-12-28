import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { parseEnv, readEnvFile, readInstallInfo, serializeEnv, writeEnvFile, writeInstallInfo } from "../lib/pc/config";
import { pcPaths } from "../lib/pc/paths";

const scratch = () => mkdtempSync(join(tmpdir(), "kh-pc-config-"));

test("parseEnv reads comments, blank lines, CRLF and an equals sign inside a value", () => {
  const text = "# settings\r\n\r\nA=1\r\n  B = two words  \r\nURL=postgresql://u:p@h/db?x=1&y=2\r\n#C=hidden\r\nnot a setting\r\n=nokey\r\nD=\r\n";
  assert.deepEqual(parseEnv(text), { A: "1", B: "two words", URL: "postgresql://u:p@h/db?x=1&y=2", D: "" });
});

test("serializeEnv refuses a newline or NUL in a value, a value with edge spaces, and a bad key", () => {
  assert.throws(() => serializeEnv({ A: "one\ntwo" }), /newline/i);
  assert.throws(() => serializeEnv({ A: "one\rtwo" }), /newline/i);
  assert.throws(() => serializeEnv({ A: "one\0two" }), /NUL/);
  assert.throws(() => serializeEnv({ A: " padded" }), /space/i);
  assert.throws(() => serializeEnv({ A: "padded " }), /space/i);
  for (const key of ["a", "1A", "A B", "A=B", "", "A-B"]) assert.throws(() => serializeEnv({ [key]: "x" }), /key/i, key);
});

test("what serializeEnv writes, parseEnv reads back exactly", () => {
  const cfg = { AUTH_SECRET: "9f86d081884c7d659a2feaa0c55ad015", DATABASE_URL: "postgresql://kh_app:p%3Dw@127.0.0.1:54329/kingdom_hospital", EMPTY: "", KH_OFFLINE_DIR: "C:\\ProgramData\\Kingdom Hospital\\offline-changes" };
  assert.deepEqual(parseEnv(serializeEnv(cfg)), cfg);
});

test("readEnvFile gives nothing for a missing file", async () => {
  const d = scratch();
  try {
    assert.deepEqual(await readEnvFile(join(d, "none.env")), {});
  } finally {
    rmSync(d, { recursive: true, force: true });
  }
});

test("writeEnvFile leaves either the old file or the whole new one, and no temporary file", async () => {
  const d = scratch();
  const file = join(d, "config", "pc.env");
  try {
    await writeEnvFile(file, { A: "1", B: "two" });
    assert.deepEqual(await readEnvFile(file), { A: "1", B: "two" });
    await writeEnvFile(file, { A: "3" });
    assert.deepEqual(await readEnvFile(file), { A: "3" });
    await assert.rejects(writeEnvFile(file, { A: "line1\nline2" }), /newline/i);
    assert.deepEqual(await readEnvFile(file), { A: "3" }, "a refused write must not touch the old file");
    assert.deepEqual(readdirSync(join(d, "config")), ["pc.env"]);
  } finally {
    rmSync(d, { recursive: true, force: true });
  }
});

test("the settings file is readable by its owner only", { skip: process.platform === "win32" }, async () => {
  const d = scratch();
  const file = join(d, "pc.env");
  try {
    await writeEnvFile(file, { A: "1" });
    await writeEnvFile(file, { A: "2" });
    assert.equal(statSync(file).mode & 0o777, 0o600);
  } finally {
    rmSync(d, { recursive: true, force: true });
  }
});

test("pcPaths builds the Windows paths from the two folders", () => {
  const p = pcPaths("C:\\Program Files\\Kingdom Hospital", "C:\\ProgramData\\Kingdom Hospital", "win32");
  assert.equal(p.configFile, "C:\\ProgramData\\Kingdom Hospital\\config\\pc.env");
  assert.equal(p.installFile, "C:\\ProgramData\\Kingdom Hospital\\config\\install.json");
  assert.equal(p.adminFile, "C:\\ProgramData\\Kingdom Hospital\\config\\pg-admin.env");
  assert.equal(p.markerFile, "C:\\ProgramData\\Kingdom Hospital\\config\\database-files.done");
  assert.equal(p.resultFile, "C:\\ProgramData\\Kingdom Hospital\\config\\install-result.ini");
  assert.equal(p.config, "C:\\ProgramData\\Kingdom Hospital\\config");
  assert.equal(p.pgData, "C:\\ProgramData\\Kingdom Hospital\\data");
  assert.equal(p.logs, "C:\\ProgramData\\Kingdom Hospital\\logs");
  assert.equal(p.offlineChanges, "C:\\ProgramData\\Kingdom Hospital\\offline-changes");
  assert.equal(p.services, "C:\\Program Files\\Kingdom Hospital\\services");
  assert.equal(p.program, "C:\\Program Files\\Kingdom Hospital");
  assert.equal(p.data, "C:\\ProgramData\\Kingdom Hospital");
  const q = pcPaths("/opt/kh", "/var/kh", "posix");
  assert.equal(q.configFile, "/var/kh/config/pc.env");
  assert.equal(q.services, "/opt/kh/services");
});

test("install info round-trips, a missing file is nothing and a damaged one is an error", async () => {
  const d = scratch();
  try {
    const paths = pcPaths(join(d, "program"), join(d, "data"), "posix");
    assert.equal(await readInstallInfo(paths), null);
    const info = { version: "0.1.0", port: 8080, internalPort: 3811, pgPort: 54329 };
    await writeInstallInfo(paths, info);
    assert.deepEqual(await readInstallInfo(paths), info);
    writeFileSync(paths.installFile, "{ not json");
    await assert.rejects(readInstallInfo(paths), /damaged/i);
    writeFileSync(paths.installFile, JSON.stringify({ ...info, port: 0 }));
    await assert.rejects(readInstallInfo(paths), /damaged/i);
    writeFileSync(paths.installFile, JSON.stringify({ ...info, version: 1 }));
    await assert.rejects(readInstallInfo(paths), /damaged/i);
    assert.match(readFileSync(paths.installFile, "utf8"), /"version"/);
  } finally {
    rmSync(d, { recursive: true, force: true });
  }
});

test("writing install info makes the config folder when it is not there yet", async () => {
  const d = scratch();
  try {
    const paths = pcPaths(join(d, "program"), join(d, "fresh-data"), "posix");
    mkdirSync(d, { recursive: true });
    await writeInstallInfo(paths, { version: "0.1.0", port: 80, internalPort: 3811, pgPort: 54329 });
    assert.equal((await readInstallInfo(paths))?.port, 80);
  } finally {
    rmSync(d, { recursive: true, force: true });
  }
});
