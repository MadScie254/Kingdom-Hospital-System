/**
 * Packs the stage folder into the Windows installer with NSIS, and writes its checksum next to it:
 *   dist/KingdomHospitalOffline-<version>-setup.exe
 *   dist/KingdomHospitalOffline-<version>-setup.exe.sha256     (`sha256sum -c` format)
 *   tsx scripts/installer/build.ts [--stage <folder>] [--out <folder>]      (npm run installer:build fetches and stages first)
 * The version is `installer` in installer/versions.json. makensis runs with warnings as errors.
 */
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { createReadStream, existsSync } from "node:fs";
import { mkdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { basename, join, resolve } from "node:path";

export const INSTALL_HINT = "Install the two tools with: apt-get install -y --no-install-recommends nsis p7zip-full";

export type InstallerBuild = {
  file: string;
  checksumFile: string;
  bytes: number;
  sha256: string;
  seconds: number;
  /** Everything makensis printed. */
  output: string;
};

/** The version of the installer, from installer/versions.json. It becomes the Windows file version, so it must be three numbers. */
export async function installerVersion(root: string): Promise<string> {
  const { installer } = JSON.parse(await readFile(join(root, "installer", "versions.json"), "utf8")) as { installer?: string };
  if (!installer || !/^\d+\.\d+\.\d+$/.test(installer)) {
    throw new Error(`"installer" in installer/versions.json must be three numbers like 0.1.0, not ${JSON.stringify(installer)}.`);
  }
  return installer;
}

function sha256Of(file: string): Promise<string> {
  return new Promise((resolveHash, reject) => {
    const hash = createHash("sha256");
    createReadStream(file)
      .on("data", (chunk) => hash.update(chunk))
      .on("error", reject)
      .on("end", () => resolveHash(hash.digest("hex")));
  });
}

function runMakensis(args: string[], cwd: string): Promise<{ code: number; output: string }> {
  return new Promise((resolveRun, reject) => {
    execFile("makensis", args, { cwd, maxBuffer: 64 * 1024 * 1024 }, (error, stdout, stderr) => {
      const output = `${stdout}${stderr}`;
      if (error && (error as NodeJS.ErrnoException).code === "ENOENT") {
        reject(new Error(`makensis is not installed. ${INSTALL_HINT}`));
        return;
      }
      const code = error ? (typeof (error as { code?: unknown }).code === "number" ? ((error as { code: number }).code) : 1) : 0;
      resolveRun({ code, output });
    });
  });
}

export async function buildInstaller(o: { root: string; stage: string; outDir: string; version?: string }): Promise<InstallerBuild> {
  const version = o.version ?? (await installerVersion(o.root));
  if (!existsSync(join(o.stage, "node", "node.exe")) || !existsSync(join(o.stage, "pc", "pc.cjs"))) {
    throw new Error(`The stage folder ${o.stage} is empty or incomplete. Make it first: npm run installer:stage`);
  }
  await mkdir(o.outDir, { recursive: true });
  const file = resolve(o.outDir, `KingdomHospitalOffline-${version}-setup.exe`);
  await rm(file, { force: true });
  const started = Date.now();
  const { code, output } = await runMakensis(["-V3", "-WX", `-DVERSION=${version}`, `-DSTAGE=${resolve(o.stage)}`, `-DOUTFILE=${file}`, join("installer", "kingdom-hospital.nsi")], o.root);
  if (code !== 0 || !existsSync(file)) {
    const tail = output.trim().split("\n").slice(-25).join("\n");
    throw new Error(`makensis stopped with code ${code}:\n${tail}`);
  }
  const sha256 = await sha256Of(file);
  const checksumFile = `${file}.sha256`;
  await writeFile(checksumFile, `${sha256}  ${basename(file)}\n`);
  return { file, checksumFile, bytes: (await stat(file)).size, sha256, seconds: Math.round((Date.now() - started) / 1000), output };
}

if (require.main === module) {
  (async () => {
    const root = resolve(__dirname, "..", "..");
    const arg = (name: string) => {
      const i = process.argv.indexOf(`--${name}`);
      return i >= 0 ? process.argv[i + 1] : undefined;
    };
    const built = await buildInstaller({ root, stage: resolve(arg("stage") ?? join(root, "installer", "stage")), outDir: resolve(arg("out") ?? join(root, "dist")) });
    console.log(`${basename(built.file)}  ${(built.bytes / 1048576).toFixed(1)} MB  sha256 ${built.sha256}  (${built.seconds} s)`);
    console.log(`Written to ${built.file}`);
  })().catch((e) => {
    console.error(e?.message || String(e));
    process.exit(1);
  });
}
