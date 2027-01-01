import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as PE from "pe-library";
import * as ResEdit from "resedit";
import { brandExe } from "../lib/pc/brand";
import { DesktopError, type DesktopPin, installDesktop, readDesktopPin, moveWhenFree } from "../lib/pc/desktop";
import { pcPaths } from "../lib/pc/paths";
import { zipOf } from "./zip-fixture";

type T = { after: (fn: () => unknown) => void };

const electronZip = zipOf([
  { name: "electron.exe", data: "the electron program" },
  { name: "version", data: "1.2.3" },
  { name: "resources/default_app.asar", data: "demo" },
  { name: "locales/en-GB.pak", data: "words" },
]);
const sha = (data: Buffer) => createHash("sha256").update(data).digest("hex");

/** A program folder as the installer leaves it, and an empty data folder. */
async function pc(t: T) {
  const root = await mkdtemp(join(tmpdir(), "kh-desktop-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const program = join(root, "program");
  const data = join(root, "data");
  await mkdir(join(program, "desktop-app"), { recursive: true });
  await mkdir(data, { recursive: true });
  await writeFile(join(program, "desktop-app", "main.js"), "// window one");
  await writeFile(join(program, "desktop-app", "package.json"), "{}");
  await writeFile(join(program, "desktop-app", "kingdom-hospital.ico"), "icon");
  const desktop = join(program, "desktop");
  return { root, program, data, desktop, paths: pcPaths(program, data) };
}

/** A download server. `serve` decides what each request gets; every request is noted with its Range header. */
async function server(t: T, serve: (req: IncomingMessage, res: ServerResponse, n: number) => void) {
  const seen: { url: string; range: string | undefined }[] = [];
  const s = createServer((req, res) => {
    seen.push({ url: req.url!, range: req.headers.range });
    serve(req, res, seen.length);
  });
  await new Promise<void>((done) => s.listen(0, "127.0.0.1", done));
  t.after(() => {
    s.closeAllConnections();
    s.close();
  });
  return { seen, url: (path: string) => `http://127.0.0.1:${(s.address() as { port: number }).port}${path}` };
}

const file = (data: Buffer) => (req: IncomingMessage, res: ServerResponse) => {
  const from = Number(/^bytes=(\d+)-$/.exec(req.headers.range ?? "")?.[1] ?? NaN);
  if (Number.isNaN(from)) return void res.writeHead(200, { "content-length": data.length }).end(data);
  res.writeHead(206, { "content-length": data.length - from, "content-range": `bytes ${from}-${data.length - 1}/${data.length}` }).end(data.subarray(from));
};

const pinFor = (urls: string[], data = electronZip): DesktopPin => ({ electron: "1.2.3", file: "electron-v1.2.3-win32-x64.zip", sha256: sha(data), size: data.length, urls });

/** Stands for the real branding, which needs a real Windows program. */
const brand = (exe: Buffer) => Buffer.concat([exe, Buffer.from(" (ours)")]);

const run = (paths: ReturnType<typeof pcPaths>, pin: DesktopPin, extra: Partial<Parameters<typeof installDesktop>[0]> = {}) => installDesktop({ paths, pin, port: 8080, log: () => {}, brand, ...extra });

test("the program is downloaded, checked, unpacked, named and given the app", async (t) => {
  const p = await pc(t);
  const s = await server(t, file(electronZip));
  const done = await run(p.paths, pinFor([s.url("/e.zip")]));
  assert.equal(done.downloaded, true);
  assert.equal(done.exe, join(p.desktop, "Kingdom Hospital.exe"));
  assert.equal(await readFile(done.exe, "utf8"), "the electron program (ours)");
  assert.equal(existsSync(join(p.desktop, "electron.exe")), false);
  assert.equal(existsSync(join(p.desktop, "resources", "default_app.asar")), false);
  assert.equal(await readFile(join(p.desktop, "resources", "app", "main.js"), "utf8"), "// window one");
  assert.deepEqual(JSON.parse(await readFile(join(p.desktop, "resources", "app", "settings.json"), "utf8")), { port: 8080 });
  assert.equal(existsSync(join(p.desktop, "locales", "en-GB.pak")), true);
  assert.deepEqual(await readdir(join(p.data, "downloads")), []);
  assert.deepEqual((await readdir(p.program)).sort(), ["desktop", "desktop-app"]);
});

test("a second run keeps the program and only refreshes the app and the port", async (t) => {
  const p = await pc(t);
  const s = await server(t, file(electronZip));
  const pin = pinFor([s.url("/e.zip")]);
  await run(p.paths, pin);
  await writeFile(join(p.program, "desktop-app", "main.js"), "// window two");
  const again = await run(p.paths, pin, { port: 80 });
  assert.equal(again.downloaded, false);
  assert.equal(s.seen.length, 1);
  assert.equal(await readFile(join(p.desktop, "resources", "app", "main.js"), "utf8"), "// window two");
  assert.deepEqual(JSON.parse(await readFile(join(p.desktop, "resources", "app", "settings.json"), "utf8")), { port: 80 });
});

test("the second address is used when the first one fails", async (t) => {
  const p = await pc(t);
  const s = await server(t, (req, res) => (req.url === "/gone.zip" ? void res.writeHead(404).end("no") : file(electronZip)(req, res)));
  const done = await run(p.paths, pinFor([s.url("/gone.zip"), s.url("/mirror.zip")]));
  assert.equal(done.downloaded, true);
  assert.equal(s.seen.at(-1)!.url, "/mirror.zip");
});

test("a file that is not the pinned one is never used", async (t) => {
  const p = await pc(t);
  const other = zipOf([{ name: "electron.exe", data: "something else" }]);
  const s = await server(t, file(other));
  await assert.rejects(run(p.paths, pinFor([s.url("/e.zip")])), (e: Error) => e instanceof DesktopError && /could not be downloaded.*not the expected one/.test(e.message));
  assert.equal(existsSync(p.desktop), false);
  assert.deepEqual(await readdir(join(p.data, "downloads")), []);
});

test("a download that is cut off goes on from where it stopped", async (t) => {
  const p = await pc(t);
  const half = Math.floor(electronZip.length / 2);
  const s = await server(t, (req, res, n) => {
    if (n > 1) return file(electronZip)(req, res);
    res.writeHead(200, { "content-length": electronZip.length });
    res.write(electronZip.subarray(0, half), () => setTimeout(() => res.destroy(), 30));
  });
  const done = await run(p.paths, pinFor([s.url("/e.zip")]));
  assert.equal(done.downloaded, true);
  assert.equal(s.seen.length, 2);
  assert.match(s.seen[1]!.range ?? "", /^bytes=[1-9]\d*-$/);
});

test("a server that stops answering does not hang the install", async (t) => {
  const p = await pc(t);
  const s = await server(t, (_req, res) => {
    res.writeHead(200, { "content-length": electronZip.length });
    res.write(electronZip.subarray(0, 10));
  });
  await assert.rejects(run(p.paths, pinFor([s.url("/e.zip")]), { idleMs: 100 }), DesktopError);
  assert.equal(existsSync(p.desktop), false);
});

test("a zip beside the setup file is used without the internet, and a wrong one is passed over", async (t) => {
  const p = await pc(t);
  const s = await server(t, file(electronZip));
  const beside = join(p.root, "electron.zip");
  await writeFile(beside, electronZip);
  await run(p.paths, pinFor([s.url("/e.zip")]), { zip: beside });
  assert.equal(s.seen.length, 0);
  assert.equal(existsSync(beside), true, "the person's own file stays");

  const q = await pc(t);
  await writeFile(beside, "not it");
  await run(q.paths, pinFor([s.url("/e.zip")]), { zip: beside });
  assert.equal(s.seen.length, 1);
});

test("a program that cannot be given our name in its details is still installed", async (t) => {
  const p = await pc(t);
  const s = await server(t, file(electronZip));
  const lines: string[] = [];
  const done = await run(p.paths, pinFor([s.url("/e.zip")]), {
    log: (l) => lines.push(l),
    brand: () => {
      throw new Error("strange file");
    },
  });
  assert.equal(await readFile(done.exe, "utf8"), "the electron program");
  assert.match(lines.join("\n"), /strange file/);
});

test("the pinned download is read from the program folder", async (t) => {
  const p = await pc(t);
  await assert.rejects(readDesktopPin(p.paths), DesktopError);
  await writeFile(join(p.program, "desktop-pin.json"), JSON.stringify(pinFor(["https://example.invalid/e.zip"])));
  assert.equal((await readDesktopPin(p.paths)).electron, "1.2.3");
  await writeFile(join(p.program, "desktop-pin.json"), '{"electron":"1"}');
  await assert.rejects(readDesktopPin(p.paths), DesktopError);
});

test("the program's own name and icon are written into it", () => {
  const exe = PE.NtExecutable.createEmpty(false, false);
  const res = PE.NtExecutableResource.from(exe);
  const info = ResEdit.Resource.VersionInfo.createEmpty();
  info.lang = 1033;
  info.setStringValues({ lang: 1033, codepage: 1200 }, { ProductName: "Electron", FileDescription: "Electron", CompanyName: "GitHub, Inc.", LegalCopyright: "Copyright GitHub" });
  info.outputToResourceEntries(res.entries);
  const ico = readFileSync(join(__dirname, "..", "installer", "kingdom-hospital.ico"));
  const icons = ResEdit.Data.IconFile.from(ico).icons.map((i) => i.data);
  ResEdit.Resource.IconGroupEntry.replaceIconsForResource(res.entries, 1, 1033, icons.slice(0, 1));
  res.outputResource(exe);

  const out = brandExe(Buffer.from(exe.generate()), ico);
  const after = PE.NtExecutableResource.from(PE.NtExecutable.from(out));
  const strings = ResEdit.Resource.VersionInfo.fromEntries(after.entries)[0]!.getStringValues({ lang: 1033, codepage: 1200 });
  assert.equal(strings.ProductName, "Kingdom Hospital");
  assert.equal(strings.FileDescription, "Kingdom Hospital");
  assert.equal(strings.CompanyName, "Kingdom Faith Based Hospital");
  assert.equal(strings.LegalCopyright, "Copyright GitHub", "the licence notice stays");
  const groups = ResEdit.Resource.IconGroupEntry.fromEntries(after.entries);
  assert.equal(groups.length, 1);
  assert.equal(groups[0]!.icons.length, icons.length);
});

const held = (code: string) => Object.assign(new Error(`${code}: cannot move it`), { code });

test("a folder that Windows still holds is moved once it lets go", async () => {
  let calls = 0;
  await moveWhenFree("a", "b", { waitMs: 1, move: async () => { if (++calls < 3) throw held("EPERM"); } });
  assert.equal(calls, 3);
});

test("a move that cannot work is not tried again, and a folder that stays held is given up on", async () => {
  let calls = 0;
  await assert.rejects(moveWhenFree("a", "b", { waitMs: 1, move: async () => { calls++; throw held("ENOENT"); } }), /ENOENT/);
  assert.equal(calls, 1);
  calls = 0;
  await assert.rejects(moveWhenFree("a", "b", { waitMs: 1, tries: 5, move: async () => { calls++; throw held("EBUSY"); } }), /EBUSY/);
  assert.equal(calls, 5);
});
