import { readFile } from "node:fs/promises";
import type http from "node:http";
import { join, resolve } from "node:path";
import { ONLINE_URL } from "../offline/mode";
import { parseEnv, readEnvFile, readInstallInfo } from "./config";
import { createFront } from "./front";
import { addresses, guideAddresses } from "./net";
import { guideHtml, setupPageHtml, startingPageHtml } from "./pages";
import type { PcPaths } from "./paths";
import { setupApi } from "./setup-api";

/** A setting is missing or a port is taken: something a person has to fix. The message is plain, names the setting and never holds a value. */
export class ConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ConfigError";
  }
}

/**
 * Listens on every address of this PC: "::" (IPv4 and IPv6 together), or "0.0.0.0" when IPv6 is switched off. A port that is taken is not
 * worked around: another address would not help. Resolves with the address it bound.
 */
export async function listenFront(server: http.Server, port: number, hosts: string[] = ["::", "0.0.0.0"]): Promise<string> {
  let last: unknown;
  for (const host of hosts) {
    try {
      await new Promise<void>((resolve, reject) => {
        const onError = (e: Error) => {
          server.off("listening", onListening);
          reject(e);
        };
        const onListening = () => {
          server.off("error", onError);
          resolve();
        };
        server.once("error", onError);
        server.once("listening", onListening);
        server.listen({ port, host });
      });
      return host;
    } catch (e) {
      last = e;
      const code = (e as NodeJS.ErrnoException).code;
      if (code === "EADDRINUSE" || code === "EACCES") throw e;
    }
  }
  throw last;
}

const defaultRequire = (file: string): void => {
  require(file);
};

/**
 * What the app service runs. Starts the front on the outside port first, so the staff see the "starting up" page while the app loads, then
 * loads the app (Next's own server.js) in this same process, on the inside port and on this PC only. The app gets the settings file's
 * settings except the web app's login, which it has no use for.
 */
export async function startApp(
  paths: PcPaths,
  io: { requireApp?: (file: string) => void; say?: (line: string) => void } = {},
): Promise<{ front: http.Server; close(): Promise<void> }> {
  const say = io.say ?? ((line: string) => console.log(line));
  let info;
  try {
    info = await readInstallInfo(paths);
  } catch (e) {
    throw new ConfigError(e instanceof Error ? e.message : String(e));
  }
  if (!info) throw new ConfigError(`This PC is not installed yet: ${paths.installFile} is missing. Run the installer.`);
  const settings = await readEnvFile(paths.configFile);
  for (const key of ["AUTH_SECRET", "DATABASE_URL"]) {
    if (!settings[key]) throw new ConfigError(`${key} is missing from ${paths.configFile}. Run the installer again.`);
  }

  const { CLOUD_DATABASE_URL: _kept, ...forApp } = settings;
  delete process.env.CLOUD_DATABASE_URL;
  Object.assign(process.env, forApp, { PORT: String(info.internalPort), HOSTNAME: "127.0.0.1", NODE_ENV: "production" });

  const front = createFront({
    upstream: { host: "127.0.0.1", port: info.internalPort },
    pages: { setup: setupPageHtml, guide: () => guideHtml(join(paths.program, "guide.html"), guideAddresses(addresses(), info.port)), starting: startingPageHtml },
    api: setupApi(paths),
  });
  try {
    await listenFront(front, info.port);
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code;
    if (code === "EADDRINUSE") throw new ConfigError(`Port ${info.port} is used by another program on this PC. Stop that program, or run the installer again and choose another port.`);
    if (code === "EACCES") throw new ConfigError(`This PC does not allow the hospital system to use port ${info.port}. Run the installer again and choose another port.`);
    throw e;
  }
  say(`Kingdom Hospital: the front is listening on port ${info.port}; the app is loading on 127.0.0.1:${info.internalPort}`);
  (io.requireApp ?? defaultRequire)(join(paths.program, "app", "server.js"));
  return {
    front,
    close: () =>
      new Promise<void>((resolve) => {
        front.closeAllConnections();
        front.close(() => resolve());
      }),
  };
}

export type EngineIO = {
  /** Starts the engine in this process. Default: loads engine.cjs with `run` as its command. */
  startEngine?: (env: Record<string, string>) => void;
  /** How often the settings file is read, in milliseconds. */
  every?: number;
  /** Ends this process so the service wrapper starts it again. Default: process.exit. */
  exit?: (code: number) => void;
  say?: (line: string) => void;
  /** Stops the launcher without ending the process. For tests. */
  signal?: AbortSignal;
};

const WAIT_SAY_EVERY_MS = 30_000;

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    const done = () => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", done);
      resolve();
    };
    const timer = setTimeout(done, ms);
    signal?.addEventListener("abort", done, { once: true });
  });
}

function loadEngine(paths: PcPaths, env: Record<string, string>, command: string[] = ["run"]): void {
  const file = join(paths.program, "pc", "engine.cjs");
  Object.assign(process.env, env);
  process.argv = [process.argv[0] ?? "node", file, ...command];
  require(file);
}

/** What the engine reads from its environment, taken from the PC's settings file. */
const engineEnv = (settings: Record<string, string>, paths: PcPaths): Record<string, string> => ({
  LOCAL_DATABASE_URL: settings.DATABASE_URL ?? "",
  CLOUD_DATABASE_URL: settings.CLOUD_DATABASE_URL ?? "",
  KH_ONLINE_URL: settings.KH_ONLINE_URL || ONLINE_URL,
  KH_OFFLINE_DIR: settings.KH_OFFLINE_DIR || paths.offlineChanges,
});

/**
 * For the day the engine service is not running: sends a saved file of offline work (offline-changes-*.json) to the web app's database, with the
 * login in this PC's settings. Runs the engine's `push-file` in this process, so the process lives until the engine is done.
 */
export async function runPushFile(paths: PcPaths, file: string, io: { startEngine?: (env: Record<string, string>, command: string[]) => void } = {}): Promise<void> {
  let settings: Record<string, string> = {};
  try {
    settings = parseEnv(await readFile(paths.configFile, "utf8"));
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e;
  }
  if (!settings.CLOUD_DATABASE_URL || !settings.DATABASE_URL) {
    throw new ConfigError(`This PC has no web app login yet. Open http://localhost/setup on this PC and connect it to the web app first (the settings are in ${paths.configFile}).`);
  }
  (io.startEngine ?? ((env, command) => loadEngine(paths, env, command)))(engineEnv(settings, paths), ["push-file", resolve(file)]);
}

/** The settings, whatever order they are written in and whatever the comments say: a change is a change of a value. */
const fingerprint = (settings: Record<string, string>): string => JSON.stringify(Object.entries(settings).sort(([a], [b]) => (a < b ? -1 : 1)));

/**
 * What the engine service runs. The engine needs the web app's login, which exists only after setup. Until then this waits and says so.
 * Once the login is in the settings file it starts the engine in this process, and when the settings change after that it asks the service
 * wrapper for a restart (exit code 3) so the engine starts again with the new settings. It never starts a second engine in this process.
 */
export async function runEngineLauncher(paths: PcPaths, io: EngineIO = {}): Promise<void> {
  const every = io.every ?? 5000;
  const say = io.say ?? ((line: string) => console.log(line));
  const exit = io.exit ?? ((code: number) => process.exit(code));
  const startEngine = io.startEngine ?? ((env: Record<string, string>) => loadEngine(paths, env));
  let startedWith: string | null = null;
  let saidWaitingAt = -Infinity;

  while (!io.signal?.aborted) {
    let settings: Record<string, string> = {};
    try {
      settings = parseEnv(await readFile(paths.configFile, "utf8"));
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e;
    }
    if (startedWith === null) {
      if (settings.CLOUD_DATABASE_URL) {
        if (!settings.DATABASE_URL) throw new ConfigError(`DATABASE_URL is missing from ${paths.configFile}. Run the installer again.`);
        startedWith = fingerprint(settings);
        say("Kingdom Hospital: the web app's login is set, starting the engine");
        startEngine(engineEnv(settings, paths));
      } else if (Date.now() - saidWaitingAt >= WAIT_SAY_EVERY_MS) {
        saidWaitingAt = Date.now();
        const port = await readInstallInfo(paths).then((i) => i?.port ?? 80, () => 80);
        say(`waiting for setup: open http://localhost${port === 80 ? "" : `:${port}`}/setup on this PC to connect it to the web app`);
      }
    } else if (fingerprint(settings) !== startedWith) {
      say("Kingdom Hospital: the settings changed, asking for a restart");
      exit(3);
      return;
    }
    await sleep(every, io.signal);
  }
}
