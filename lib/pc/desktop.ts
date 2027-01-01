/**
 * Puts the desktop program on this PC. Electron is downloaded once, used only if its SHA-256 is the pinned one, and unpacked into
 * <program>\desktop under the hospital's name, with the hospital's own files (<program>\desktop-app) as its app. A later run keeps Electron
 * and replaces only those files, so an update does not download it again. The services do not depend on any of this.
 */
import { createHash } from "node:crypto";
import { once } from "node:events";
import { createReadStream, createWriteStream, existsSync } from "node:fs";
import { cp, mkdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { finished } from "node:stream/promises";
import { brandExe, PROGRAM_NAME } from "./brand";
import type { PcPaths } from "./paths";
import { extractZip } from "./unzip";

export class DesktopError extends Error {}

/** What installer/versions.json pins: written beside the program as desktop-pin.json. */
export type DesktopPin = { electron: string; file: string; sha256: string; size: number; urls: string[] };

export type DesktopOptions = {
  paths: PcPaths;
  pin: DesktopPin;
  /** The port the server on this PC answers on. */
  port: number;
  /** A copy of the Electron zip that may already be on this PC, for one with slow internet. */
  zip?: string;
  log: (line: string) => void;
  brand?: (exe: Buffer, ico: Buffer) => Buffer;
  /** How long a download may stand still. */
  idleMs?: number;
};

const message = (e: unknown) => (e instanceof Error ? e.message : String(e));

export async function readDesktopPin(paths: PcPaths): Promise<DesktopPin> {
  const file = join(paths.program, "desktop-pin.json");
  let v: Partial<DesktopPin> | null = null;
  try {
    v = JSON.parse(await readFile(file, "utf8"));
  } catch {
    // said below
  }
  const fine =
    v && typeof v.electron === "string" && /^[\w.-]+$/.test(v.file ?? "") && /^[0-9a-f]{64}$/.test(v.sha256 ?? "") && Number.isInteger(v.size) && Array.isArray(v.urls) && v.urls.every((u) => typeof u === "string");
  if (!fine) throw new DesktopError(`${file} is missing or damaged. Run the installer again.`);
  return v as DesktopPin;
}

async function sha256Of(file: string): Promise<string> {
  try {
    const hash = createHash("sha256");
    for await (const chunk of createReadStream(file)) hash.update(chunk as Buffer);
    return hash.digest("hex");
  } catch {
    return "";
  }
}

const sizeOf = (file: string) => stat(file).then((s) => s.size, () => 0);

/** Continues `part` from where it stops. Gives up when nothing arrives for `idleMs`. */
async function fetchInto(url: string, part: string, pin: DesktopPin, log: (line: string) => void, idleMs: number): Promise<void> {
  let have = await sizeOf(part);
  if (have === pin.size) return;
  if (have > pin.size) have = 0;
  const stop = new AbortController();
  let timer: NodeJS.Timeout | undefined;
  const alive = () => {
    clearTimeout(timer);
    timer = setTimeout(() => stop.abort(), idleMs);
  };
  try {
    alive();
    const res = await fetch(url, { headers: have ? { range: `bytes=${have}-` } : {}, signal: stop.signal });
    if (!res.ok || !res.body) throw new Error(`the server answered ${res.status}`);
    const resumed = have > 0 && res.status === 206;
    if (!resumed) have = 0;
    const out = createWriteStream(part, { flags: resumed ? "a" : "w" });
    let reported = Math.floor((have / pin.size) * 10);
    try {
      const body = res.body.getReader();
      for (;;) {
        const { done, value: chunk } = await body.read();
        if (done) break;
        alive();
        have += chunk.length;
        if (!out.write(chunk)) await once(out, "drain");
        const tenth = Math.min(10, Math.floor((have / pin.size) * 10));
        if (tenth > reported) log(`  ${(reported = tenth) * 10}% of ${Math.round(pin.size / 1048576)} MB`);
      }
    } finally {
      out.end();
      await finished(out);
    }
  } catch (e) {
    if (stop.signal.aborted) throw new Error(`nothing arrived for ${Math.ceil(idleMs / 1000)} seconds`);
    // fetch reports a lost connection as "terminated" or "fetch failed", with the reason underneath.
    throw new Error((e as { cause?: Error }).cause?.message ?? message(e));
  } finally {
    clearTimeout(timer);
  }
}

/** Downloads the pinned file to `dest`: each address in turn, continuing a partial download, and only the file with the pinned hash. */
export async function downloadPinned(pin: DesktopPin, dest: string, log: (line: string) => void, idleMs = 60_000): Promise<void> {
  await mkdir(dirname(dest), { recursive: true });
  const part = `${dest}.part`;
  let why = "there is no address to download from";
  for (const url of pin.urls) {
    log(`Downloading the desktop program from ${new URL(url).host}`);
    for (let attempt = 1; attempt <= 3; attempt++) {
      try {
        await fetchInto(url, part, pin, log, idleMs);
      } catch (e) {
        why = message(e);
        log(`  stopped: ${why}`);
        continue;
      }
      if ((await sha256Of(part)) === pin.sha256) return void (await moveWhenFree(part, dest));
      why = "the file that arrived was not the expected one";
      await rm(part, { force: true });
      break; // this address has something else: try the next one
    }
  }
  throw new DesktopError(`The desktop program could not be downloaded (${why}). Check the internet and run the installer again.`);
}

/** The hospital's own files become the program's app, with the port of the server on this PC. */
async function putApp(dir: string, source: string, port: number): Promise<void> {
  const app = join(dir, "resources", "app");
  await rm(app, { recursive: true, force: true });
  await cp(source, app, { recursive: true });
  await writeFile(join(app, "settings.json"), JSON.stringify({ port }) + "\n");
}

/** electron.exe becomes "Kingdom Hospital.exe". A program that cannot be edited keeps its own details: it works the same. */
async function giveName(dir: string, ico: string, brand: (exe: Buffer, ico: Buffer) => Buffer, log: (line: string) => void): Promise<void> {
  const from = join(dir, "electron.exe");
  if (!existsSync(from)) throw new DesktopError("The downloaded archive holds no electron.exe.");
  let exe: Buffer = await readFile(from);
  try {
    exe = brand(exe, await readFile(ico));
  } catch (e) {
    log(`The program keeps Electron's own name and icon: ${message(e)}`);
  }
  await writeFile(join(dir, `${PROGRAM_NAME}.exe`), exe);
  await rm(from);
}

/** Windows keeps new files locked for a moment (antivirus reads them), and a folder that holds one cannot be moved. So a move is tried for about a minute. */
export async function moveWhenFree(from: string, to: string, o: { move?: (from: string, to: string) => Promise<void>; waitMs?: number; tries?: number } = {}): Promise<void> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await (o.move ?? rename)(from, to);
    } catch (e) {
      const code = (e as NodeJS.ErrnoException).code;
      if (attempt >= (o.tries ?? 60) || !["EPERM", "EACCES", "EBUSY"].includes(code ?? "")) throw e;
      await new Promise((resolve) => setTimeout(resolve, o.waitMs ?? 1000));
    }
  }
}

async function swap(fresh: string, dir: string): Promise<void> {
  const old = `${dir}.old`;
  try {
    await rm(old, { recursive: true, force: true });
    if (existsSync(dir)) await moveWhenFree(dir, old);
    await moveWhenFree(fresh, dir);
  } catch (e) {
    throw new DesktopError(`The desktop program could not be put in place (${message(e)}). Close Kingdom Hospital if it is open and run the installer again.`);
  }
  await rm(old, { recursive: true, force: true }).catch(() => {});
}

export async function installDesktop(o: DesktopOptions): Promise<{ exe: string; downloaded: boolean }> {
  const dir = join(o.paths.program, "desktop");
  const source = join(o.paths.program, "desktop-app");
  const exe = join(dir, `${PROGRAM_NAME}.exe`);
  const marker = "kh-desktop.json";

  const installed = await readFile(join(dir, marker), "utf8").catch(() => "");
  if (existsSync(exe) && installed.includes(o.pin.sha256)) {
    await putApp(dir, source, o.port);
    return { exe, downloaded: false };
  }

  const cached = join(o.paths.data, "downloads", o.pin.file);
  let zip = "";
  if (o.zip && existsSync(o.zip)) {
    if ((await sha256Of(o.zip)) === o.pin.sha256) zip = o.zip;
    else o.log(`${o.zip} is not the file this version needs, so it is not used.`);
  }
  if (!zip) {
    if ((await sha256Of(cached)) !== o.pin.sha256) await downloadPinned(o.pin, cached, o.log, o.idleMs);
    zip = cached;
  }

  const fresh = `${dir}.new`;
  await rm(fresh, { recursive: true, force: true });
  o.log("Unpacking the desktop program");
  await extractZip(zip, fresh);
  await giveName(fresh, join(source, "kingdom-hospital.ico"), o.brand ?? brandExe, o.log);
  await rm(join(fresh, "resources", "default_app.asar"), { force: true });
  await putApp(fresh, source, o.port);
  await writeFile(join(fresh, marker), JSON.stringify({ electron: o.pin.electron, sha256: o.pin.sha256 }) + "\n");
  await swap(fresh, dir);
  await rm(cached, { force: true });
  return { exe, downloaded: true };
}
