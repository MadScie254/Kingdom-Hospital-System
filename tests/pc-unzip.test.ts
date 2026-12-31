import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { mkdtemp, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { extractZip } from "../lib/pc/unzip";
import { zipOf } from "./zip-fixture";

async function folder(t: { after: (fn: () => unknown) => void }): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "kh-unzip-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

test("stored and packed files come out whole, in their folders", async (t) => {
  const dir = await folder(t);
  const long = Buffer.from("hospital ".repeat(5000));
  await writeFile(join(dir, "a.zip"), zipOf([{ name: "version", data: "45.8.3", store: true }, { name: "locales/" }, { name: "locales/en-GB.pak", data: long }, { name: "resources/a/b.txt", data: "" }]));
  assert.equal(await extractZip(join(dir, "a.zip"), join(dir, "out")), 3);
  assert.equal(await readFile(join(dir, "out", "version"), "utf8"), "45.8.3");
  assert.deepEqual(await readFile(join(dir, "out", "locales", "en-GB.pak")), long);
  assert.equal(await readFile(join(dir, "out", "resources", "a", "b.txt"), "utf8"), "");
});

test("a program stays runnable where files have that right", { skip: process.platform === "win32" }, async (t) => {
  const dir = await folder(t);
  await writeFile(join(dir, "a.zip"), zipOf([{ name: "electron", data: "x", mode: 0o100755 }, { name: "readme", data: "y", mode: 0o100644 }]));
  await extractZip(join(dir, "a.zip"), join(dir, "out"));
  assert.equal((await stat(join(dir, "out", "electron"))).mode & 0o111, 0o111);
  assert.equal((await stat(join(dir, "out", "readme"))).mode & 0o111, 0);
});

test("an archive that would write outside its folder is refused whole", async (t) => {
  const dir = await folder(t);
  for (const name of ["../evil.txt", "a/../../evil.txt", "/etc/evil", "C:/evil.txt", "..\\evil.txt"]) {
    await writeFile(join(dir, "a.zip"), zipOf([{ name: "fine.txt", data: "ok" }, { name, data: "no" }]));
    await assert.rejects(extractZip(join(dir, "a.zip"), join(dir, "out")), /not a safe file name/, name);
    assert.equal(existsSync(join(dir, "out", "fine.txt")), false, name);
  }
  assert.deepEqual(await readdir(dir), ["a.zip"]);
});

test("a link inside an archive is refused", async (t) => {
  const dir = await folder(t);
  await writeFile(join(dir, "a.zip"), zipOf([{ name: "link", data: "/etc/passwd", mode: 0o120777 }]));
  await assert.rejects(extractZip(join(dir, "a.zip"), join(dir, "out")), /not a safe file name|link/);
});

test("a damaged archive is refused", async (t) => {
  const dir = await folder(t);
  const good = zipOf([{ name: "a.txt", data: "abcdefgh", store: true }]);
  const flipped = Buffer.from(good);
  flipped[flipped.indexOf("abcdefgh")] ^= 1;
  await writeFile(join(dir, "crc.zip"), flipped);
  await assert.rejects(extractZip(join(dir, "crc.zip"), join(dir, "out1")), /damaged/);
  await writeFile(join(dir, "cut.zip"), good.subarray(0, good.length - 30));
  await assert.rejects(extractZip(join(dir, "cut.zip"), join(dir, "out2")), /not a zip file|damaged/);
});
