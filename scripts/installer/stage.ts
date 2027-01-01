/**
 * Puts everything the PC runs into one folder (installer/stage), ready for NSIS:
 *   node/        node.exe
 *   postgres/    bin, lib, share of PostgreSQL 18 (without share/doc)
 *   services/    winsw.exe and our own winsw.exe.config
 *   app/         the PC build of the web app (Next standalone output, real files only, no Linux-only image library)
 *   pc/          pc.cjs (the PC tool) and engine.cjs (scripts/offline.ts), both bundled with esbuild
 *   sql/         schema.sql and offline.sql
 *   guide.html, THIRD-PARTY.txt
 *   desktop-app/  the hospital's own part of the desktop program (lib/desktop), put into Electron on the PC
 *   desktop-pin.json       which Electron the PC downloads, and its SHA-256
 *   kingdom-hospital.ico   the icon on the desktop and in the Start menu: public/icons/icon-512.png as a Windows icon, 16 to 256 pixels
 *                          (Pillow: Image.open(png).convert("RGBA").save("installer/kingdom-hospital.ico", sizes=[(16, 16), (24, 24), (32, 32), (48, 48), (64, 64), (128, 128), (256, 256)]))
 *   tsx scripts/installer/stage.ts [--reuse-build]      (or: npm run installer:stage)
 */
import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { cp, lstat, mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { join, relative, resolve } from "node:path";
import { promisify } from "node:util";
import { build, type BuildOptions } from "esbuild";
import { fetchPieces, type Pieces, type Versions } from "./fetch";

const exec = promisify(execFile);

/** What the app is built with. Nothing of it may reach the stage: the PC makes its own secrets at install. */
export const BUILD_ENV = {
  AUTH_SECRET: "stage-build-only-secret-6f1c0b7d",
  DATABASE_URL: "postgresql://stage:stage-build-only@127.0.0.1:1/stage",
} as const;

/** WinSW 1.x asks for .NET 2.0/3.5 first; every supported Windows has 4.x, so only that is listed. */
const WINSW_CONFIG = `<configuration>
  <startup>
    <supportedRuntime version="v4.0" />
  </startup>
</configuration>
`;

export type StageOptions = { root: string; out: string; pieces: Pieces; rebuildApp?: boolean };

async function buildApp(root: string): Promise<void> {
  try {
    await exec("npm", ["run", "pc:build"], { cwd: root, env: { ...process.env, ...BUILD_ENV }, maxBuffer: 128 * 1024 * 1024 });
  } catch (e) {
    const err = e as { stdout?: string; stderr?: string; message?: string };
    const tail = `${err.stdout || ""}\n${err.stderr || ""}`.trim().split("\n").slice(-25).join("\n");
    throw new Error(`The PC build of the app failed:\n${tail || err.message}`);
  }
}

/** Removes every folder with one of these names, wherever it sits below `dir`. */
async function pruneDirs(dir: string, names: readonly string[]): Promise<void> {
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const path = join(dir, entry.name);
    if (names.includes(entry.name)) await rm(path, { recursive: true, force: true });
    else await pruneDirs(path, names);
  }
}

async function count(dir: string): Promise<{ files: number; bytes: number }> {
  let files = 0;
  let bytes = 0;
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) {
      const inner = await count(path);
      files += inner.files;
      bytes += inner.bytes;
    } else {
      files++;
      bytes += (await lstat(path)).size;
    }
  }
  return { files, bytes };
}

export async function stageAll(o: StageOptions): Promise<{ files: number; bytes: number }> {
  const { root, out, pieces } = o;
  const standalone = join(root, ".next", "standalone");
  if (o.rebuildApp || !existsSync(join(standalone, "server.js"))) await buildApp(root);

  await rm(out, { recursive: true, force: true });
  await mkdir(join(out, "node"), { recursive: true });
  await mkdir(join(out, "services"), { recursive: true });
  await mkdir(join(out, "pc"), { recursive: true });
  await mkdir(join(out, "sql"), { recursive: true });
  await mkdir(join(out, "desktop-app"), { recursive: true });
  const versions = JSON.parse(await readFile(join(root, "installer", "versions.json"), "utf8")) as Versions;

  await cp(join(pieces.node, "bin", "node.exe"), join(out, "node", "node.exe"));

  const native = join(pieces.postgres, "native");
  for (const part of ["bin", "lib", "share"]) {
    await cp(join(native, part), join(out, "postgres", part), {
      recursive: true,
      dereference: true,
      filter: (source) => relative(join(native, "share"), source) !== "doc",
    });
  }

  await cp(join(pieces.winsw, "bin", "winsw", "winsw.exe"), join(out, "services", "winsw.exe"));
  await writeFile(join(out, "services", "winsw.exe.config"), WINSW_CONFIG);

  // The standalone output holds one symlink (the app's own copy of pg); dereference makes it a real folder.
  await cp(standalone, join(out, "app"), { recursive: true, dereference: true });
  await cp(join(root, ".next", "static"), join(out, "app", ".next", "static"), { recursive: true });
  await cp(join(root, "public"), join(out, "app", "public"), { recursive: true });
  // The app does not use next/image, and sharp's native files are for Linux.
  await pruneDirs(join(out, "app"), ["sharp", "@img"]);

  const common: BuildOptions = { bundle: true, platform: "node", format: "cjs", target: "node24", external: ["pg-native"], logLevel: "error", legalComments: "none" };
  await build({ ...common, entryPoints: [join(root, "lib", "pc", "main.ts")], outfile: join(out, "pc", "pc.cjs") });
  await build({ ...common, entryPoints: [join(root, "scripts", "offline.ts")], outfile: join(out, "pc", "engine.cjs") });

  // The desktop program's own part: Electron itself is downloaded on the PC, so it is not bundled in.
  await build({ ...common, external: ["electron"], entryPoints: [join(root, "lib", "desktop", "main.ts")], outfile: join(out, "desktop-app", "main.js") });
  const pkg = { name: "kingdom-hospital", productName: "Kingdom Hospital", version: versions.installer, main: "main.js" };
  await writeFile(join(out, "desktop-app", "package.json"), JSON.stringify(pkg, null, 2) + "\n");
  await cp(join(root, "installer", "kingdom-hospital.ico"), join(out, "desktop-app", "kingdom-hospital.ico"));
  await writeFile(join(out, "desktop-pin.json"), JSON.stringify(versions.desktop, null, 2) + "\n");

  await cp(join(root, "db", "schema.sql"), join(out, "sql", "schema.sql"));
  await cp(join(root, "db", "offline.sql"), join(out, "sql", "offline.sql"));
  await cp(join(root, "installer", "guide.html"), join(out, "guide.html"));
  await cp(join(root, "installer", "THIRD-PARTY.txt"), join(out, "THIRD-PARTY.txt"));
  await cp(join(root, "installer", "kingdom-hospital.ico"), join(out, "kingdom-hospital.ico"));

  return count(out);
}

if (require.main === module) {
  (async () => {
    const root = resolve(__dirname, "..", "..");
    const versions = JSON.parse(await readFile(join(root, "installer", "versions.json"), "utf8")) as Versions;
    const pieces = await fetchPieces({ cacheDir: join(root, "installer", "cache"), versions });
    const out = join(root, "installer", "stage");
    const done = await stageAll({ root, out, pieces, rebuildApp: !process.argv.includes("--reuse-build") });
    console.log(`Stage ready in ${out}: ${done.files} files, ${(done.bytes / 1048576).toFixed(0)} MB.`);
  })().catch((e) => {
    console.error(e?.message || String(e));
    process.exit(1);
  });
}
