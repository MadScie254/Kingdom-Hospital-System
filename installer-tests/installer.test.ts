import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { closeSync, existsSync, mkdirSync, mkdtempSync, openSync, readFileSync, readSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";
import { after, before, describe, test } from "node:test";
import { type InstallerBuild, buildInstaller, installerVersion } from "../scripts/installer/build";
import { type Versions, fetchPieces } from "../scripts/installer/fetch";
import { stageAll } from "../scripts/installer/stage";
import { scanForSecrets } from "./helpers/scan";

const root = resolve(__dirname, "..");
const script = (): string => readFileSync(join(root, "installer", "kingdom-hospital.nsi"), "utf8");

/** The text of one function or section of the script, from its header line to the line that ends it. */
function part(nsi: string, header: RegExp): string {
  const start = header.exec(nsi);
  assert.ok(start, `the script has no ${header}`);
  const rest = nsi.slice(start.index);
  const end = /^(FunctionEnd|SectionEnd)\s*$/m.exec(rest);
  assert.ok(end, `${header} is never closed`);
  return rest.slice(0, end.index);
}

test("the script asks for administrator rights, is Unicode and refuses old or 32-bit Windows", () => {
  const nsi = script();
  assert.match(nsi, /^Unicode true\s*$/m);
  assert.match(nsi, /^RequestExecutionLevel admin\s*$/m);
  assert.match(nsi, /^SetCompressor \/SOLID lzma\s*$/m);
  assert.match(nsi, /^InstallDir "\$PROGRAMFILES64\\Kingdom Hospital"\s*$/m);
  assert.match(nsi, /^!include "?WinVer\.nsh"?\s*$/m);
  const init = part(nsi, /^Function \.onInit\s*$/m);
  assert.match(init, /SetShellVarContext all/, "so $APPDATA is C:\\ProgramData");
  assert.match(init, /\$\{IfNot\} \$\{AtLeastWin10\}[\s\S]*?Abort[\s\S]*?\$\{EndIf\}/, "Windows older than 10 is refused");
  assert.match(init, /\$\{IfNot\} \$\{RunningX64\}[\s\S]*?Abort[\s\S]*?\$\{EndIf\}/, "32-bit Windows is refused");
  assert.match(init, /ReadRegStr[^\n]*"ProgramDir"/, "the folder of an earlier install is used again");
});

test("the script runs the precheck before it stops anything", () => {
  const nsi = script();
  const init = part(nsi, /^Function \.onInit\s*$/m);
  assert.match(init, /\$\{If\} \$\{FileExists\} "\$INSTDIR\\pc\\pc\.cjs"/, "only when an earlier install is there");
  assert.match(init, /pc\.cjs" precheck /);
  assert.match(init, /\$\{If\} \$0 != 0[\s\S]*?MessageBox[\s\S]*?Abort/, "a non-zero code ends the installer with the tool's message");
  const stops = [...nsi.matchAll(/\b(?:net|sc)\.exe stop /g)].map((m) => m.index!);
  assert.ok(stops.length >= 3, "the three services are stopped");
  const precheckAt = nsi.indexOf(init) + init.indexOf(" precheck ");
  assert.ok(precheckAt < Math.min(...stops), "the precheck comes before the first stop");
  assert.ok(nsi.indexOf(init) < nsi.search(/^Section /m), ".onInit runs before any section");
});

test("the uninstaller keeps the data unless the box is ticked and confirmed", () => {
  const nsi = script();
  const uninit = part(nsi, /^Function un\.onInit\s*$/m);
  const leave = part(nsi, /^Function un\.DeleteDataLeave\s*$/m);
  const remove = part(nsi, /^Section "Uninstall"\s*$/m);
  assert.equal((nsi.match(/--delete-data/g) ?? []).length, 1, "the argument is written once");
  assert.match(remove, /\$\{If\} \$DeleteData == 1\s+StrCpy \$R0 " --delete-data"\s+\$\{EndIf\}/, "and only behind the flag");
  assert.match(uninit, /StrCpy \$DeleteData 0/, "a silent run never deletes data");
  assert.doesNotMatch(nsi, /\$\{NSD_Check\}/, "the box starts unticked");
  assert.match(leave, /MessageBox MB_YESNO\|MB_ICONEXCLAMATION\|MB_DEFBUTTON2 [\s\S]*?IDYES/, "the question has No as its default");
  const set = [...nsi.matchAll(/StrCpy \$DeleteData 1/g)];
  assert.equal(set.length, 1, "one place sets the flag");
  assert.ok(leave.includes("StrCpy $DeleteData 1") && leave.indexOf("StrCpy $DeleteData 1") > leave.indexOf("MessageBox"), "after the question");
  assert.match(leave, /Abort/, "No keeps the administrator on the page, with nothing deleted");
});

test("the script deletes only what it installed and holds no secret", () => {
  const nsi = script();
  assert.doesNotMatch(nsi, /RMDir \/r "?\$INSTDIR"?\s*$/m, "never the whole program folder");
  assert.doesNotMatch(nsi, /RMDir \/r[^\n]*(\$APPDATA|ProgramData|\$PROGRAMFILES|\$WINDIR|\$SYSDIR)"?\s*$/m, "never a folder it does not own");
  for (const word of ["AUTH_SECRET", "CLOUD_DATABASE_URL", "postgres://", "postgresql://", "PG_ADMIN_PASSWORD"]) assert.ok(!nsi.includes(word), `the script mentions ${word}`);
  assert.match(part(script(), /^Section "Uninstall"\s*$/m), /uninstall\$R0 --program "\$INSTDIR" --data "\$APPDATA\\Kingdom Hospital"/, "the data folder is the one the tool names");
});

test("the finish page opens the program, or the setup page in the browser, through Explorer, so neither runs with administrator rights", () => {
  const nsi = script();
  const open = part(nsi, /^Function OpenSetupPage\s*$/m);
  assert.match(open, /\$\{FileExists\} "\$INSTDIR\\desktop\\Kingdom Hospital\.exe"/);
  assert.match(open, /"\$WINDIR\\explorer\.exe" "\$INSTDIR\\desktop\\Kingdom Hospital\.exe"/, "Explorer starts it as the person signed in to Windows");
  assert.match(open, /"\$WINDIR\\explorer\.exe" "http:\/\/localhost:\$Port\/setup"/, "without the program, the setup page as before");
  assert.doesNotMatch(nsi, /ExecShell/, "ExecShell from the elevated installer starts the browser as an administrator");
});

test("the last line of the install log is read whole, whether the line ends in LF or in CR LF", () => {
  const read = part(script(), /^Function LastLogLine\s*$/m);
  assert.match(read, /\$\\n/, "a line feed is taken off");
  assert.match(read, /\$\\r/, "a carriage return is taken off");
  assert.doesNotMatch(read, /StrCpy \$R1 \$R1 -2/, "never a fixed two characters: the tool ends its lines with LF alone, and two would cut the last letters off");
});

test("the welcome page names the button the person presses", () => {
  const nsi = script();
  assert.match(nsi, /Click Install to begin\./, "the page before the install page has an Install button");
  assert.doesNotMatch(nsi, /Everything it needs is inside this installer/, "the desktop program is downloaded during the setup");
  assert.match(nsi, /MUI_WELCOMEPAGE_TEXT [^\n]*desktop program \(about 150 MB\) is downloaded/);
  assert.doesNotMatch(nsi, /Click Next to install/);
});

test("the installer puts a Kingdom Hospital icon on the desktop and in the Start menu that opens the system in its own window", () => {
  const nsi = script();
  const install = part(nsi, /^Section "Install"\s*$/m);
  const icon = part(nsi, /^Function MakeHospitalIcon\s*$/m);
  assert.match(install, /Push "\$DESKTOP\\Kingdom Hospital"\s+Call MakeHospitalIcon/, "on the desktop, where the person looks first");
  assert.match(install, /Push "\$SMPROGRAMS\\Kingdom Hospital\\Kingdom Hospital"\s+Call MakeHospitalIcon/, "and in the Start menu");
  assert.ok(install.indexOf("Call MakeHospitalIcon") > install.indexOf("ReadINIStr $Port"), "after the tool has told which port the system is on");
  assert.match(icon, /"--app=http:\/\/localhost:\$Port\/"/, "its own window with no address bar, on this PC's own address");
  assert.match(icon, /"\$INSTDIR\\kingdom-hospital\.ico"/, "with the hospital's own icon");
});

test("the installer gets the desktop program once the system is set up, and finishes without it when that fails", () => {
  const install = part(script(), /^Section "Install"\s*$/m);
  const get = install.indexOf(`pc.cjs" desktop --program "$INSTDIR" --data "$APPDATA\\Kingdom Hospital" --near "$EXEDIR"'`);
  assert.match(install, /node\.exe" --use-system-ca "\$INSTDIR\\pc\\pc\.cjs" desktop /, "the download trusts the certificates Windows trusts, so an antivirus that reads HTTPS does not stop it");
  assert.ok(get > install.indexOf('pc.cjs" install --program'), "after the install step, which writes the port it needs");
  assert.ok(install.indexOf("Call MakeHospitalIcon") > get, "before the icon is made, which looks for the program");
  const afterwards = install.slice(get, install.indexOf("Call MakeHospitalIcon"));
  assert.match(afterwards, /MessageBox [^\n]*\/SD IDOK/, "the person is told, and a silent install goes on");
  assert.doesNotMatch(afterwards, /\bAbort\b|SetErrorLevel/, "the hospital system is installed and working");
});

test("a running desktop program is closed before its files are replaced or removed", () => {
  const nsi = script();
  const close = /nsExec::Exec 'taskkill\.exe \/F \/FI "IMAGENAME eq Kingdom Hospital\.exe"'/;
  const install = part(nsi, /^Section "Install"\s*$/m);
  const remove = part(nsi, /^Section "Uninstall"\s*$/m);
  assert.ok(install.search(close) >= 0 && install.search(close) < install.indexOf("File /r"));
  assert.ok(remove.search(close) >= 0 && remove.search(close) < remove.indexOf("RMDir /r"));
});

test("an update keeps the downloaded program and replaces the hospital's files; uninstall removes both", () => {
  const nsi = script();
  const install = part(nsi, /^Section "Install"\s*$/m);
  const remove = part(nsi, /^Section "Uninstall"\s*$/m);
  assert.match(install, /RMDir \/r "\$INSTDIR\\desktop-app"/);
  assert.doesNotMatch(install, /RMDir \/r "\$INSTDIR\\desktop"/, "150 MB would have to be downloaded again");
  for (const dir of ["desktop", "desktop-app"]) assert.match(remove, new RegExp(`RMDir /r "\\$INSTDIR\\\\${dir}"`));
  assert.match(remove, /Delete "\$INSTDIR\\desktop-pin\.json"/);
});

test("the icon opens the desktop program when it is there", () => {
  const icon = part(script(), /^Function MakeHospitalIcon\s*$/m);
  const own = icon.indexOf('${FileExists} "$INSTDIR\\desktop\\Kingdom Hospital.exe"');
  assert.ok(own >= 0 && own < icon.indexOf("msedge.exe"), "the program comes first, the browser window only without it");
  assert.match(icon, /CreateShortcut "\$0\.lnk" "\$INSTDIR\\desktop\\Kingdom Hospital\.exe" "" "\$INSTDIR\\kingdom-hospital\.ico"/);
});

test("the icon uses Microsoft Edge, then Google Chrome, and the PC's usual browser when neither is there", () => {
  const icon = part(script(), /^Function MakeHospitalIcon\s*$/m);
  const edge = icon.indexOf("\\Microsoft\\Edge\\Application\\msedge.exe");
  const chrome = icon.indexOf("\\Google\\Chrome\\Application\\chrome.exe");
  assert.ok(edge >= 0 && chrome > edge, "Edge comes first: every Windows 10 and 11 PC has it");
  assert.match(icon, /\$PROGRAMFILES32\\Microsoft\\Edge\\Application\\msedge\.exe/, "Edge sits in Program Files (x86), also on 64-bit Windows");
  assert.match(icon, /WriteINIStr "\$0\.url" "InternetShortcut" "URL" "http:\/\/localhost:\$Port\/"/, "a plain web shortcut when neither browser is there");
});

test("the uninstaller takes the icon off the desktop and deletes only its own files there", () => {
  const nsi = script();
  const remove = part(nsi, /^Section "Uninstall"\s*$/m);
  assert.match(remove, /Delete "\$DESKTOP\\Kingdom Hospital\.lnk"/);
  assert.match(remove, /Delete "\$DESKTOP\\Kingdom Hospital\.url"/, "the plain web shortcut too");
  assert.match(remove, /Delete "\$INSTDIR\\kingdom-hospital\.ico"/);
  assert.doesNotMatch(nsi, /RMDir \/r "?\$DESKTOP/, "never the desktop folder");
  assert.doesNotMatch(nsi, /Delete "\$DESKTOP\\\*/, "never a wildcard on the desktop");
});

test("the hospital's icon file is a Windows icon with the sizes Windows asks for", () => {
  const file = join(root, "installer", "kingdom-hospital.ico");
  assert.ok(existsSync(file), "installer/kingdom-hospital.ico is missing");
  const ico = readFileSync(file);
  assert.equal(ico.readUInt16LE(0), 0, "reserved field");
  assert.equal(ico.readUInt16LE(2), 1, "type 1 is an icon");
  const sizes: number[] = [];
  for (let i = 0; i < ico.readUInt16LE(4); i++) {
    const at = 6 + i * 16;
    sizes.push(ico[at] || 256); // a width byte of 0 means 256
    const bytes = ico.readUInt32LE(at + 8);
    const offset = ico.readUInt32LE(at + 12);
    assert.ok(offset + bytes <= ico.length, `picture ${i} runs past the end of the file`);
    const head = ico.subarray(offset, offset + 4);
    assert.ok(head.equals(Buffer.from([0x89, 0x50, 0x4e, 0x47])) || head.readUInt32LE(0) === 40, `picture ${i} is neither a PNG nor a bitmap`);
  }
  for (const need of [16, 32, 48, 256]) assert.ok(sizes.includes(need), `no ${need}-pixel picture (it has ${sizes.join(", ")})`);
  assert.ok(ico.length < 400_000, "a few hundred kilobytes at most");
});

test("the build refuses a stage folder that is empty and says how to make one", async () => {
  const dir = mkdtempSync(join(tmpdir(), "kh-installer-empty-"));
  try {
    await assert.rejects(buildInstaller({ root, stage: dir, outDir: join(dir, "dist") }), /npm run installer:stage/);
    assert.equal(existsSync(join(dir, "dist")), false, "nothing was made");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("the installer version must be three numbers, because it becomes the Windows file version", async () => {
  const dir = mkdtempSync(join(tmpdir(), "kh-installer-version-"));
  try {
    mkdirSync(join(dir, "installer"));
    const write = (installer: unknown) => writeFileSync(join(dir, "installer", "versions.json"), JSON.stringify({ installer }));
    for (const bad of ["0.1", "v0.1.0", "0.1.0-rc1", "", undefined]) {
      write(bad);
      await assert.rejects(installerVersion(dir), /three numbers/, JSON.stringify(bad));
    }
    write("1.22.3");
    assert.equal(await installerVersion(dir), "1.22.3");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

describe("the built installer", () => {
  let scratch = "";
  let built: InstallerBuild;
  let version = "";
  const sevenZip = (args: string[]) => spawnSync("7z", args, { encoding: "utf8", maxBuffer: 256 * 1024 * 1024 });

  before(
    async () => {
      const versions = JSON.parse(readFileSync(join(root, "installer", "versions.json"), "utf8")) as Versions;
      const pieces = await fetchPieces({ cacheDir: join(root, "installer", "cache"), versions });
      scratch = mkdtempSync(join(tmpdir(), "kh-installer-"));
      const stage = join(scratch, "stage");
      await stageAll({ root, out: stage, pieces });
      version = await installerVersion(root);
      built = await buildInstaller({ root, stage, outDir: join(scratch, "dist") });
    },
    { timeout: 1_800_000 },
  );

  after(() => {
    if (scratch) rmSync(scratch, { recursive: true, force: true });
  });

  test("the installer builds", () => {
    assert.ok(!/warning:/i.test(built.output), "makensis printed a warning");
    assert.equal(basename(built.file), `KingdomHospitalOffline-${version}-setup.exe`);
    assert.ok(existsSync(built.file));
    const head = Buffer.alloc(2);
    const fd = openSync(built.file, "r");
    readSync(fd, head, 0, 2, 0);
    closeSync(fd);
    assert.equal(head.toString("latin1"), "MZ");
    const megabytes = statSync(built.file).size / 1048576;
    assert.ok(megabytes >= 40 && megabytes <= 150, `${megabytes.toFixed(0)} MB`);
    console.log(`  built ${megabytes.toFixed(1)} MB in ${built.seconds} s`);
  });

  test("the installer holds the files the PC needs", () => {
    const r = sevenZip(["l", "-slt", built.file]);
    assert.equal(r.status, 0, r.stderr);
    const paths = [...r.stdout.matchAll(/^Path = (.+)$/gm)].map((m) => m[1]!.replace(/\\/g, "/"));
    for (const need of ["node/node.exe", "postgres/bin/postgres.exe", "postgres/bin/initdb.exe", "postgres/bin/pg_ctl.exe", "services/winsw.exe", "services/winsw.exe.config", "app/server.js", "pc/pc.cjs", "pc/engine.cjs", "sql/schema.sql", "sql/offline.sql", "guide.html", "THIRD-PARTY.txt"]) {
      assert.ok(paths.some((p) => p === need || p.endsWith(`/${need}`)), `missing: ${need}`);
    }
    assert.ok(paths.some((p) => p.endsWith("/timezonesets/Default")), "files without an extension are packed too");
    assert.ok(paths.length > 500, `only ${paths.length} entries`);
  });

  test("the installer holds no secret", () => {
    const into = join(scratch, "unpacked");
    mkdirSync(into);
    const r = sevenZip(["x", "-y", `-o${into}`, built.file]);
    assert.equal(r.status, 0, r.stderr);
    const { scanned, hits } = scanForSecrets(into);
    assert.ok(scanned > 500, `scanned only ${scanned} files`);
    assert.deepEqual(hits, []);
  });

  test("the checksum file matches", () => {
    const text = readFileSync(built.checksumFile, "utf8");
    const m = /^([0-9a-f]{64}) {2}(\S+)\n$/.exec(text);
    assert.ok(m, `not in sha256sum format: ${JSON.stringify(text)}`);
    assert.equal(m[2], basename(built.file));
    assert.equal(m[1], createHash("sha256").update(readFileSync(built.file)).digest("hex"));
    assert.equal(m[1], built.sha256);
  });
});
