/**
 * The Kingdom Hospital PC tool: the one program the installer, the services and the Start Menu shortcuts run.
 * It is bundled with esbuild into installer/stage/pc/pc.cjs. Commands are added by the tasks that need them.
 */
import { resolve, win32 } from "node:path";
import { InstallError, runInstall } from "./install";
import { ConfigError, runEngineLauncher, startApp } from "./launch";
import { type PcPaths, hostFlavor, pcPaths } from "./paths";
import { realRunner } from "./runner";

export const USAGE = `Kingdom Hospital PC tool

Commands:
  install   set up this PC: folders, database, services, firewall (the installer runs this; needs --version <number>)
  app       run the app and the setup page (the app service runs this)
  engine    run the offline engine (the engine service runs this)
  --help    show this text

Every command takes --data <folder> (default: C:\\ProgramData\\Kingdom Hospital on Windows) and
--program <folder> (default: the folder above the one that holds this file).
`;

export type Args = {
  command: string;
  help: boolean;
  /** `--name value` and `--name=value`. */
  values: Record<string, string>;
  /** `--name` with no value after it. */
  flags: Set<string>;
};

export function parseArgs(argv: string[]): Args {
  const values: Record<string, string> = {};
  const flags = new Set<string>();
  const positional: string[] = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    if (a.startsWith("--") && a.length > 2) {
      const eq = a.indexOf("=");
      const next = argv[i + 1];
      if (eq > 0) values[a.slice(2, eq)] = a.slice(eq + 1);
      else if (next !== undefined && !next.startsWith("--")) values[a.slice(2)] = argv[++i]!;
      else flags.add(a.slice(2));
    } else {
      positional.push(a);
    }
  }
  const help = argv.includes("--help") || argv.includes("-h");
  return { command: positional[0] ?? "--help", help, values, flags };
}

/** The two folders every command works with: the program folder (what the installer put there) and the data folder (everything that grows). */
export function resolvePaths(args: Args): PcPaths {
  const data = args.values.data ?? (process.platform === "win32" ? win32.join(process.env.ProgramData || "C:\\ProgramData", "Kingdom Hospital") : undefined);
  if (!data) throw new ConfigError("Give the data folder with --data <folder>.");
  // Resolved now: the app changes its working folder when it starts.
  return pcPaths(resolve(args.values.program ?? resolve(__dirname, "..")), resolve(data));
}

/** A command returns its exit code, or undefined when it keeps running (the process then lives as long as its servers do). */
type Command = (paths: PcPaths, args: Args) => Promise<number | undefined>;

const COMMANDS: Record<string, Command> = {
  install: async (paths, args) => {
    const version = args.values.version;
    if (!version) throw new ConfigError("Give the version of this installer with --version <number>.");
    try {
      await runInstall({ programDir: paths.program, dataDir: paths.data, version, flavor: hostFlavor, runner: realRunner(), log: (line) => console.log(line) });
      return 0;
    } catch (e) {
      if (!(e instanceof InstallError)) throw e;
      console.error(`Setup stopped at "${e.step}": ${e.message}`);
      return 1;
    }
  },
  app: async (paths) => {
    await startApp(paths);
    return undefined;
  },
  engine: async (paths) => {
    await runEngineLauncher(paths);
    return 0;
  },
};

export async function main(argv: string[]): Promise<number | undefined> {
  const args = parseArgs(argv);
  if (args.help || args.command === "--help" || args.command === "-h") {
    console.log(USAGE);
    return 0;
  }
  const run = Object.hasOwn(COMMANDS, args.command) ? COMMANDS[args.command] : undefined;
  if (!run) {
    console.error(`Unknown command "${args.command}".\n\n${USAGE}`);
    return 1;
  }
  try {
    return await run(resolvePaths(args), args);
  } catch (e) {
    if (e instanceof ConfigError) {
      console.error(e.message);
      return 2;
    }
    throw e;
  }
}

if (require.main === module) {
  main(process.argv.slice(2)).then(
    (code) => {
      if (code !== undefined) process.exit(code);
    },
    (e) => {
      console.error(e?.message || String(e));
      process.exit(1);
    },
  );
}
