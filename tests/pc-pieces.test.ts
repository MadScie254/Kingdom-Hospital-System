import assert from "node:assert/strict";
import { mkdtempSync, rmSync, statSync, readdirSync, writeFileSync, mkdirSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { nodeFs } from "../lib/pc/fs";
import { RunError, realRunner } from "../lib/pc/runner";
import { winswXml } from "../lib/pc/services";

const root = mkdtempSync(join(tmpdir(), "kh-pc-pieces-"));
after(() => rmSync(root, { recursive: true, force: true }));
const show = `console.log(JSON.stringify(process.argv.slice(1)))`;

test("the runner passes every argument as one word, with no shell in between", async () => {
  const r = await realRunner().run(process.execPath, ["-e", show, "a b", "obj=", "NT AUTHORITY\\NetworkService", "$HOME", "x;y", "&&", "'q'"]);
  assert.equal(r.code, 0);
  assert.deepEqual(JSON.parse(r.stdout), ["a b", "obj=", "NT AUTHORITY\\NetworkService", "$HOME", "x;y", "&&", "'q'"]);
});

test("the runner gives a command its environment without putting it on the command line", async () => {
  const r = await realRunner().run(process.execPath, ["-e", "console.log(process.env.KH_RUNNER_SECRET + '|' + process.argv.length)"], { env: { KH_RUNNER_SECRET: "s3cret" } });
  assert.equal(r.stdout.trim(), "s3cret|1");
  assert.equal(process.env.KH_RUNNER_SECRET, undefined, "and not into this process");
});

test("the runner runs a command in the folder it is given", async () => {
  const r = await realRunner().run(process.execPath, ["-e", "console.log(process.cwd())"], { cwd: root });
  assert.equal(r.stdout.trim(), root);
});

test("a command that fails is an error with its code and its first line of complaint, unless the caller expects that", async () => {
  const fail = ["-e", "console.error('first\\nsecond'); process.exit(7)"];
  await assert.rejects(realRunner().run(process.execPath, fail), (e: unknown) => {
    assert.ok(e instanceof RunError);
    assert.equal(e.code, 7);
    assert.match(e.message, /stopped with code 7: first$/);
    assert.equal(e.stderr.trim(), "first\nsecond");
    return true;
  });
  const r = await realRunner().run(process.execPath, fail, { allowFail: true });
  assert.deepEqual([r.code, r.stderr.trim()], [7, "first\nsecond"]);
});

test("a program that cannot start is an error even when failure is allowed, and says which program", async () => {
  await assert.rejects(realRunner().run(join(root, "no-such-program.exe"), ["x"], { allowFail: true }), (e: unknown) => e instanceof RunError && e.code === null && /no-such-program\.exe could not be started/.test(e.message));
});

const def = { id: "KhApp", name: "Kh app", description: "plain", node: "C:\\n\\node.exe", script: "pc\\pc.cjs", args: ["app"], workdir: "C:\\p", logs: "C:\\l", depend: ["KhDb"] };

test("the service definition escapes what XML would otherwise read as markup, and quotes a word that holds a space", () => {
  const xml = winswXml({ ...def, name: `A & B <"c">`, description: "it's <ok>", args: ["app", "--data", "D:\\My Data"] });
  assert.match(xml, /<name>A &amp; B &lt;&quot;c&quot;&gt;<\/name>/);
  assert.match(xml, /<description>it's &lt;ok&gt;<\/description>/);
  assert.match(xml, /<argument>--data<\/argument>\r\n  <argument>&quot;D:\\My Data&quot;<\/argument>/);
  assert.ok(xml.startsWith("<service>\r\n") && xml.endsWith("</service>\r\n"));
  assert.doesNotMatch(xml, /<env|<serviceaccount|<password/);
});

test("the service definition has the rolling log, three restarts and one dependency per name given", () => {
  const xml = winswXml({ ...def, depend: ["KhDb", "Other"] });
  assert.equal([...xml.matchAll(/<depend>/g)].length, 2);
  assert.match(xml, /<log mode="roll-by-size">\r\n    <sizeThreshold>10240<\/sizeThreshold>\r\n    <keepFiles>8<\/keepFiles>\r\n  <\/log>/);
  assert.match(xml, /<resetfailure>1 hour<\/resetfailure>/);
  assert.equal([...xml.matchAll(/<onfailure /g)].length, 3);
});

test("the file helper writes through a temporary file, or in place when the file must keep its own rules", async () => {
  const fs = nodeFs();
  const dir = join(root, "fs", "deep");
  const file = join(dir, "a.txt");
  await fs.writeText(file, "one");
  assert.equal(await fs.readText(file), "one");
  assert.deepEqual(readdirSync(dir), ["a.txt"], "no temporary file is left behind");
  const before = statSync(file).ino;
  await fs.writeText(file, "two");
  assert.notEqual(statSync(file).ino, before, "the default replaces the file");
  const mid = statSync(file).ino;
  await fs.writeText(file, "three", { atomic: false });
  assert.equal(statSync(file).ino, mid, "in place: the same file, so its access rules stay");
  assert.equal(await fs.readText(file), "three");
});

test("the file helper tells a missing file from an existing one, lists, moves, copies and appends", async () => {
  const fs = nodeFs();
  const base = join(root, "fs2");
  mkdirSync(join(base, "old", "sub"), { recursive: true });
  writeFileSync(join(base, "old", "sub", "f.txt"), "data");
  assert.equal(await fs.readText(join(base, "none")), null);
  assert.deepEqual([await fs.exists(base), await fs.exists(join(base, "old", "sub", "f.txt")), await fs.exists(join(base, "none"))], [true, true, false]);
  assert.deepEqual(await fs.list(join(base, "none")), []);
  assert.deepEqual(await fs.list(join(base, "old")), ["sub"]);
  await fs.rename(join(base, "old"), join(base, "moved", "old2"));
  assert.equal(readFileSync(join(base, "moved", "old2", "sub", "f.txt"), "utf8"), "data");
  assert.equal(await fs.exists(join(base, "old")), false);
  await fs.copy(join(base, "moved", "old2", "sub", "f.txt"), join(base, "c", "copy.txt"));
  assert.equal(await fs.readText(join(base, "c", "copy.txt")), "data");
  await fs.append(join(base, "logs", "x.log"), "a\n");
  await fs.append(join(base, "logs", "x.log"), "b\n");
  assert.equal(await fs.readText(join(base, "logs", "x.log")), "a\nb\n");
  await fs.remove(join(base, "c", "copy.txt"));
  await fs.remove(join(base, "c", "copy.txt"));
  assert.equal(await fs.exists(join(base, "c", "copy.txt")), false);
  await fs.mkdirp(join(base, "m1", "m2"));
  assert.equal(await fs.exists(join(base, "m1", "m2")), true);
});
