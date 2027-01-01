/**
 * Unpacks a zip file with nothing but Node. It checks every name before writing anything, and every file against its own checksum.
 * Made for the Electron archive: no passwords, no zip64, no links.
 */
import { chmod, mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { crc32, inflateRawSync } from "node:zlib";

export class ZipError extends Error {}

type Entry = { name: string; method: number; crc: number; packed: number; size: number; header: number; mode: number };

const NOT_ZIP = "That is not a zip file, or it is not complete.";
const DAMAGED = "The zip file is damaged.";

function entries(zip: Buffer): Entry[] {
  // The end record is the last thing in the file, after at most 64 KB of comment.
  let end = -1;
  for (let i = zip.length - 22; i >= Math.max(0, zip.length - 22 - 0xffff); i--) {
    if (zip.readUInt32LE(i) === 0x06054b50) {
      end = i;
      break;
    }
  }
  if (end < 0) throw new ZipError(NOT_ZIP);
  const count = zip.readUInt16LE(end + 10);
  let at = zip.readUInt32LE(end + 16);
  const list: Entry[] = [];
  for (let i = 0; i < count; i++) {
    if (at + 46 > zip.length || zip.readUInt32LE(at) !== 0x02014b50) throw new ZipError(DAMAGED);
    const nameLength = zip.readUInt16LE(at + 28);
    const unix = zip.readUInt16LE(at + 4) >> 8 === 3;
    list.push({
      name: zip.toString("utf8", at + 46, at + 46 + nameLength),
      method: zip.readUInt16LE(at + 10),
      crc: zip.readUInt32LE(at + 16),
      packed: zip.readUInt32LE(at + 20),
      size: zip.readUInt32LE(at + 24),
      header: zip.readUInt32LE(at + 42),
      mode: unix ? zip.readUInt32LE(at + 38) >>> 16 : 0,
    });
    at += 46 + nameLength + zip.readUInt16LE(at + 30) + zip.readUInt16LE(at + 32);
  }
  return list;
}

/** The name with forward slashes, or null when it could leave the folder it is unpacked into. */
function safeName(name: string): string | null {
  const n = name.replace(/\\/g, "/");
  if (!n || n.startsWith("/") || /^[a-z]:/i.test(n) || n.includes("\0") || n.split("/").includes("..")) return null;
  return n;
}

const isLink = (mode: number) => (mode & 0o170000) === 0o120000;

function content(zip: Buffer, e: Entry): Buffer {
  if (e.header + 30 > zip.length || zip.readUInt32LE(e.header) !== 0x04034b50) throw new ZipError(DAMAGED);
  const start = e.header + 30 + zip.readUInt16LE(e.header + 26) + zip.readUInt16LE(e.header + 28);
  const packed = zip.subarray(start, start + e.packed);
  let data: Buffer;
  try {
    if (e.method === 0) data = packed;
    // Never more than the archive says the file is.
    else if (e.method === 8) data = inflateRawSync(packed, { maxOutputLength: Math.max(e.size, 1) });
    else throw new ZipError(DAMAGED);
  } catch {
    throw new ZipError(DAMAGED);
  }
  if (data.length !== e.size || crc32(data) !== e.crc) throw new ZipError(DAMAGED);
  return data;
}

/** Unpacks `file` into `dest` (made when missing). Returns the number of files written. */
export async function extractZip(file: string, dest: string): Promise<number> {
  const zip = await readFile(file);
  const list = entries(zip);
  for (const e of list) {
    if (safeName(e.name) === null || isLink(e.mode)) throw new ZipError(`"${e.name}" in the zip file is not a safe file name.`);
  }
  let files = 0;
  for (const e of list) {
    const name = safeName(e.name)!;
    const target = join(dest, ...name.split("/"));
    if (name.endsWith("/")) {
      await mkdir(target, { recursive: true });
      continue;
    }
    const data = content(zip, e);
    await mkdir(dirname(target), { recursive: true });
    await writeFile(target, data);
    if (process.platform !== "win32" && e.mode & 0o111) await chmod(target, e.mode & 0o777);
    files++;
  }
  return files;
}
