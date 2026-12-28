import { mkdir, readdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { ChangeSet } from "./changes";

/** While the PC works offline it saves a file of the work this often. */
export const FILE_EVERY_MS = 3_600_000;
/** Newest files kept in each folder; older ones are deleted. */
export const KEEP_FILES = 3;

const NAME = /^offline-changes-\d{8}-\d{4}\.json$/;

/** "20261228-1405": the time in Nairobi (UTC+3, no daylight saving), so a person reading the folder sees the local clock. */
const stamp = (at: Date) => {
  const t = new Date(at.getTime() + 3 * 3_600_000).toISOString();
  return `${t.slice(0, 10).replace(/-/g, "")}-${t.slice(11, 16).replace(":", "")}`;
};

/**
 * Saves the offline work as offline-changes-YYYYMMDD-HHmm.json in every folder, the folder made if it is missing. The file is written under a
 * temporary name and renamed, so a folder never holds half a file. Only the newest three files of that name are kept. One folder that cannot
 * be written is reported in `failed` and never stops the others.
 */
export async function writeChangeFile(
  set: ChangeSet,
  dirs: string[],
  now: Date = new Date(),
): Promise<{ ok: string[]; failed: { dir: string; message: string }[] }> {
  const name = `offline-changes-${stamp(now)}.json`;
  const text = JSON.stringify(set);
  const ok: string[] = [];
  const failed: { dir: string; message: string }[] = [];
  for (const dir of new Set(dirs)) {
    const tmp = join(dir, `${name}.tmp`);
    try {
      await mkdir(dir, { recursive: true, mode: 0o700 });
      try {
        await writeFile(tmp, text, { encoding: "utf8", mode: 0o600 }); // patient records: only this account reads it
        await rename(tmp, join(dir, name));
      } catch (e) {
        await rm(tmp, { force: true });
        throw e;
      }
      ok.push(dir);
    } catch (e: any) {
      failed.push({ dir, message: e?.message || String(e) });
      continue;
    }
    try {
      for (const old of (await readdir(dir)).filter((f) => NAME.test(f)).sort().slice(0, -KEEP_FILES)) await rm(join(dir, old), { force: true });
    } catch { /* an old file that cannot be deleted does not make the new file any less saved */ }
  }
  return { ok, failed };
}

/** Reads a saved file of offline work. Anything that is not one is refused before a word of it is used. */
export async function readChangeFile(path: string): Promise<ChangeSet> {
  const text = await readFile(path, "utf8");
  let set: any;
  try { set = JSON.parse(text); } catch { throw new Error(`${path} is not an offline changes file: it cannot be read as JSON.`); }
  const good =
    set && set.format === "kh-offline-changes/1" && typeof set.pc === "string" && Array.isArray(set.records) && Array.isArray(set.skipped) &&
    set.trail && Array.isArray(set.trail.log) && Array.isArray(set.trail.changes);
  if (!good) throw new Error(`${path} is not an offline changes file (the format must be kh-offline-changes/1).`);
  return set as ChangeSet;
}
