import { randomBytes } from "node:crypto";
import { appendFile, copyFile, mkdir, readdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { dirname } from "node:path";

/**
 * The few file operations the installer needs, behind one small type, so a test can run the whole install against an in-memory folder with
 * Windows paths on Linux. Every operation makes missing parent folders; the only call that deletes a folder is `removeTree`, and only the uninstaller uses it, for the data folder.
 */
export type Fs = {
  /** A file or a folder. */
  exists(path: string): Promise<boolean>;
  /** The text of a file, or null when it is not there. */
  readText(path: string): Promise<string | null>;
  /**
   * Writes a file. By default through a temporary file renamed over the target, so a power cut leaves the old file or the whole new one. The
   * renamed file gets the folder's access rules, so a file that must keep its own rules is written in place (`atomic: false`) after they are set.
   */
  writeText(path: string, text: string, o?: { atomic?: boolean }): Promise<void>;
  append(path: string, text: string): Promise<void>;
  mkdirp(path: string): Promise<void>;
  /** The names (not paths) in a folder; none when it is not there. */
  list(path: string): Promise<string[]>;
  /** Moves a file or a folder with everything in it. */
  rename(from: string, to: string): Promise<void>;
  copy(from: string, to: string): Promise<void>;
  /** Removes one file. A file that is not there is not an error. */
  remove(path: string): Promise<void>;
  /** Removes a folder with everything in it. Only the uninstaller calls this, and only for the data folder. */
  removeTree(path: string): Promise<void>;
};

const missing = (e: unknown) => (e as NodeJS.ErrnoException).code === "ENOENT";

export function nodeFs(): Fs {
  return {
    async exists(path) {
      try {
        await readdir(path);
        return true;
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code === "ENOTDIR") return true;
        if (missing(e)) return false;
        throw e;
      }
    },
    async readText(path) {
      try {
        return await readFile(path, "utf8");
      } catch (e) {
        if (missing(e)) return null;
        throw e;
      }
    },
    async writeText(path, text, o = {}) {
      await mkdir(dirname(path), { recursive: true });
      if (o.atomic === false) return writeFile(path, text);
      const tmp = `${path}.tmp-${process.pid}-${randomBytes(4).toString("hex")}`;
      try {
        await writeFile(tmp, text);
        await rename(tmp, path);
      } catch (e) {
        await rm(tmp, { force: true });
        throw e;
      }
    },
    async append(path, text) {
      await mkdir(dirname(path), { recursive: true });
      await appendFile(path, text);
    },
    async mkdirp(path) {
      await mkdir(path, { recursive: true });
    },
    async list(path) {
      try {
        return await readdir(path);
      } catch (e) {
        if (missing(e) || (e as NodeJS.ErrnoException).code === "ENOTDIR") return [];
        throw e;
      }
    },
    async rename(from, to) {
      await mkdir(dirname(to), { recursive: true });
      await rename(from, to);
    },
    async copy(from, to) {
      await mkdir(dirname(to), { recursive: true });
      await copyFile(from, to);
    },
    async remove(path) {
      await rm(path, { force: true });
    },
    async removeTree(path) {
      await rm(path, { recursive: true, force: true });
    },
  };
}
