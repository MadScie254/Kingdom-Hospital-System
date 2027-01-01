/**
 * The desktop program made from the real Windows download of Electron, on this machine: nothing here runs Windows, so what is checked is
 * that the files are the pinned ones, and that giving the program our name and icon changed its resources and nothing else.
 */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { after, before, test } from "node:test";
import { build } from "esbuild";
import * as PE from "pe-library";
import * as ResEdit from "resedit";
import { downloadPinned, installDesktop, type DesktopPin } from "../lib/pc/desktop";
import { pcPaths } from "../lib/pc/paths";
import { extractZip } from "../lib/pc/unzip";
import type { Versions } from "../scripts/installer/fetch";

const root = resolve(__dirname, "..");
const pin: DesktopPin = (JSON.parse(readFileSync(join(root, "installer", "versions.json"), "utf8")) as Versions).desktop;
const cached = join(root, "installer", "cache", pin.file);
let work = "";

before(async () => {
  // About 150 MB, once: kept in installer/cache like the other Windows pieces.
  if (!existsSync(cached)) await downloadPinned(pin, cached, console.log);
  work = mkdtempSync(join(tmpdir(), "kh-electron-"));
});
after(() => {
  if (work) rmSync(work, { recursive: true, force: true });
});

test("the real Electron download becomes Kingdom Hospital.exe, with its code untouched", async () => {
  const program = join(work, "program");
  mkdirSync(join(program, "desktop-app"), { recursive: true });
  writeFileSync(join(program, "desktop-app", "main.js"), "// window");
  writeFileSync(join(program, "desktop-app", "package.json"), "{}");
  writeFileSync(join(program, "desktop-app", "kingdom-hospital.ico"), readFileSync(join(root, "installer", "kingdom-hospital.ico")));
  const lines: string[] = [];
  const done = await installDesktop({ paths: pcPaths(program, join(work, "data")), pin: { ...pin, urls: [] }, zip: cached, port: 80, log: (l) => lines.push(l) });
  assert.equal(done.downloaded, true);
  assert.doesNotMatch(lines.join("\n"), /keeps Electron's own name/, lines.join("\n"));

  await extractZip(cached, join(work, "original"));
  const read = (file: string) => PE.NtExecutable.from(readFileSync(file), { ignoreCert: true });
  const original = read(join(work, "original", "electron.exe"));
  const ours = read(done.exe);
  assert.equal(ours.newHeader.optionalHeader.addressOfEntryPoint, original.newHeader.optionalHeader.addressOfEntryPoint);
  const sections = (x: PE.NtExecutable) => x.getAllSections().map((s) => ({ name: s.info.name, at: s.info.virtualAddress, data: Buffer.from(s.data ?? new ArrayBuffer(0)) }));
  const kept = sections(original).filter((s) => s.name !== ".rsrc" && s.name !== ".reloc");
  for (const s of kept) {
    const same = sections(ours).find((o) => o.name === s.name)!;
    assert.equal(same.at, s.at, `${s.name} moved`);
    assert.ok(same.data.equals(s.data), `${s.name} changed`);
  }

  const resources = PE.NtExecutableResource.from(ours);
  const info = ResEdit.Resource.VersionInfo.fromEntries(resources.entries)[0]!;
  assert.equal(info.getStringValues(info.getAllLanguagesForStringValues()[0]!).FileDescription, "Kingdom Hospital");
  const icons = ResEdit.Resource.IconGroupEntry.fromEntries(resources.entries)[0]!.icons;
  assert.equal(icons.length, ResEdit.Data.IconFile.from(readFileSync(join(root, "installer", "kingdom-hospital.ico"))).icons.length);

  const top = readdirSync(join(program, "desktop"));
  assert.ok(top.includes("ffmpeg.dll") && top.includes("LICENSES.chromium.html") && !top.includes("electron.exe"), top.join(" "));
  assert.deepEqual(readdirSync(join(program, "desktop", "resources")).sort(), ["app"]);
});

test("the bundled PC tool, as the installer runs it, does the same with the real download", async () => {
  const program = join(work, "bundled");
  const data = join(work, "bundled-data");
  mkdirSync(join(program, "desktop-app"), { recursive: true });
  mkdirSync(join(data, "config"), { recursive: true });
  writeFileSync(join(program, "desktop-app", "kingdom-hospital.ico"), readFileSync(join(root, "installer", "kingdom-hospital.ico")));
  writeFileSync(join(program, "desktop-pin.json"), JSON.stringify(pin));
  writeFileSync(join(data, "config", "install.json"), JSON.stringify({ version: "0.0.0", port: 8080, internalPort: 3811, pgPort: 54329 }));
  // As scripts/installer/stage.ts bundles it.
  await build({ bundle: true, platform: "node", format: "cjs", target: "node24", external: ["pg-native"], logLevel: "error", entryPoints: [join(root, "lib", "pc", "main.ts")], outfile: join(program, "pc", "pc.cjs") });
  const near = join(work, "beside-setup");
  mkdirSync(near);
  copyFileSync(cached, join(near, pin.file));
  const r = spawnSync(process.execPath, [join(program, "pc", "pc.cjs"), "desktop", "--program", program, "--data", data, "--near", near], { encoding: "utf8", timeout: 300_000 });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.doesNotMatch(r.stdout, /keeps Electron's own name/, r.stdout);
  assert.ok(existsSync(join(program, "desktop", "Kingdom Hospital.exe")));
  assert.equal(JSON.parse(readFileSync(join(program, "desktop", "resources", "app", "settings.json"), "utf8")).port, 8080);
});
