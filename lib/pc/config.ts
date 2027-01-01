import { randomBytes } from "node:crypto";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import type { PcPaths } from "./paths";

const KEY = /^[A-Z][A-Z0-9_]*$/;

/** Lines `KEY=value`. Blank lines and lines starting with `#` are skipped; the value is everything after the first `=`, trimmed. */
export function parseEnv(text: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    const eq = line.indexOf("=");
    if (eq < 1) continue;
    const key = line.slice(0, eq).trim();
    if (key) out[key] = line.slice(eq + 1).trim();
  }
  return out;
}

/** What parseEnv reads back exactly: a value that could not survive the round trip is refused instead of changed. */
export function serializeEnv(cfg: Record<string, string>): string {
  const lines = ["# Kingdom Hospital PC settings. Written by the installer and the setup page. Holds secrets: do not copy or send this file."];
  for (const [key, value] of Object.entries(cfg)) {
    if (!KEY.test(key)) throw new Error(`"${key}" is not a valid setting key: use capital letters, digits and underscores.`);
    if (/[\r\n]/.test(value)) throw new Error(`The value of ${key} has a newline in it.`);
    if (value.includes("\0")) throw new Error(`The value of ${key} has a NUL character in it.`);
    if (value !== value.trim()) throw new Error(`The value of ${key} starts or ends with a space.`);
    lines.push(`${key}=${value}`);
  }
  return lines.join("\n") + "\n";
}

/** Writes to a temporary file and renames it over the target, so a power cut leaves either the old file or the whole new one. */
async function writeAtomic(file: string, text: string, mode: number): Promise<void> {
  await mkdir(dirname(file), { recursive: true });
  const tmp = `${file}.tmp-${process.pid}-${randomBytes(4).toString("hex")}`;
  try {
    await writeFile(tmp, text, { mode });
    await rename(tmp, file);
  } catch (e) {
    await rm(tmp, { force: true });
    throw e;
  }
}

export async function readEnvFile(file: string): Promise<Record<string, string>> {
  try {
    return parseEnv(await readFile(file, "utf8"));
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return {};
    throw e;
  }
}

export async function writeEnvFile(file: string, cfg: Record<string, string>): Promise<void> {
  await writeAtomic(file, serializeEnv(cfg), 0o600);
}

export type InstallInfo = { version: string; port: number; internalPort: number; pgPort: number };

const isPort = (n: unknown): n is number => Number.isInteger(n) && (n as number) >= 1 && (n as number) <= 65535;

/** The text of install.json for these ports. Holds no secret. */
export const serializeInstallInfo = (info: InstallInfo): string => JSON.stringify(info, null, 2) + "\n";

/** A file that is there but not valid is an error: guessing new ports could split the app from its database. */
export function parseInstallInfo(text: string, file: string): InstallInfo {
  let v: Partial<InstallInfo>;
  try {
    v = JSON.parse(text);
  } catch {
    v = {};
  }
  if (typeof v.version !== "string" || !v.version || !isPort(v.port) || !isPort(v.internalPort) || !isPort(v.pgPort)) {
    throw new Error(`${file} is damaged. Run the installer again, or ask for help with the diagnostics file.`);
  }
  return { version: v.version, port: v.port, internalPort: v.internalPort, pgPort: v.pgPort };
}

/** Null when there is no install yet. */
export async function readInstallInfo(paths: PcPaths): Promise<InstallInfo | null> {
  let text: string;
  try {
    text = await readFile(paths.installFile, "utf8");
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw e;
  }
  return parseInstallInfo(text, paths.installFile);
}

export async function writeInstallInfo(paths: PcPaths, info: InstallInfo): Promise<void> {
  await writeAtomic(paths.installFile, serializeInstallInfo(info), 0o644);
}
