/**
 * Fetches the three Windows pieces of the installer from npm and checks each against the hash pinned in installer/versions.json.
 *   tsx scripts/installer/fetch.ts      (or: npm run installer:fetch)
 * The tarballs are kept in installer/cache (git-ignored), so a second run needs no network.
 */
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, readFile, rm } from "node:fs/promises";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import type { DesktopPin } from "../../lib/pc/desktop";

const exec = promisify(execFile);

export type Piece = { package: string; version: string; integrity: string; size: number };
export type Versions = { installer: string; desktop: DesktopPin; pieces: { node: Piece; postgres: Piece; winsw: Piece } };
/** The unpacked `package` folder of each piece. */
export type Pieces = { node: string; postgres: string; winsw: string };
export type Npm = (args: string[]) => Promise<string>;

/** The file name npm gives a packed tarball: `@scope/name` becomes `scope-name`. */
export const tarballName = (p: Pick<Piece, "package" | "version">) => `${p.package.replace(/^@/, "").replace("/", "-")}-${p.version}.tgz`;

const defaultNpm: Npm = async (args) => (await exec("npm", args, { maxBuffer: 32 * 1024 * 1024 })).stdout;

const hashOf = async (file: string): Promise<string> => {
  try {
    return "sha512-" + createHash("sha512").update(await readFile(file)).digest("base64");
  } catch {
    return "";
  }
};

async function one(cacheDir: string, piece: Piece, npm: Npm): Promise<string> {
  const file = join(cacheDir, tarballName(piece));
  if ((await hashOf(file)) !== piece.integrity) {
    await rm(file, { force: true });
    await npm(["pack", `${piece.package}@${piece.version}`, "--pack-destination", cacheDir, "--json"]);
    if ((await hashOf(file)) !== piece.integrity) {
      await rm(file, { force: true });
      throw new Error(`Integrity mismatch for ${piece.package}: what npm served is not the pinned ${piece.version}. Nothing was unpacked.`);
    }
  }
  // Each tarball is unpacked into its own empty folder, and nothing is run from it.
  const dest = join(cacheDir, tarballName(piece).replace(/\.tgz$/, ""));
  await rm(dest, { recursive: true, force: true });
  await mkdir(dest, { recursive: true });
  await exec("tar", ["-xzf", file, "-C", dest, "--no-same-owner"]);
  return join(dest, "package");
}

/** One piece after the other, so a failure is always reported for the same piece. */
export async function fetchPieces(o: { cacheDir: string; versions: Versions; npm?: Npm }): Promise<Pieces> {
  await mkdir(o.cacheDir, { recursive: true });
  const got = {} as Pieces;
  for (const key of ["node", "postgres", "winsw"] as const) got[key] = await one(o.cacheDir, o.versions.pieces[key], o.npm ?? defaultNpm);
  return got;
}

if (require.main === module) {
  (async () => {
    const root = resolve(__dirname, "..", "..");
    const versions = JSON.parse(await readFile(join(root, "installer", "versions.json"), "utf8")) as Versions;
    const got = await fetchPieces({ cacheDir: join(root, "installer", "cache"), versions });
    for (const [k, v] of Object.entries(got)) console.log(`${k}: ${v}`);
  })().catch((e) => {
    console.error(e?.message || String(e));
    process.exit(1);
  });
}
