import { posix, win32 } from "node:path";
import { type Fs, nodeFs } from "./fs";
import { InstallError } from "./install";
import type { Flavor, PcPaths } from "./paths";
import type { Runner } from "./runner";
import { FIREWALL_RULE, SERVICE, removeWrapperService, stopService } from "./services";

/** The one folder name the uninstaller will ever delete. */
export const DATA_FOLDER_NAME = "Kingdom Hospital";

export type UninstallOptions = {
  paths: PcPaths;
  runner: Runner;
  flavor: Flavor;
  /** Delete the data folder (the patients' data) too. Never on by default. */
  deleteData: boolean;
  log: (line: string) => void;
  fs?: Fs;
  sleep?: (ms: number) => Promise<void>;
};

/**
 * Takes the services and the firewall rule off this PC. The data folder, with the database and the offline work in it, stays unless `deleteData` is
 * set and its last folder name is exactly "Kingdom Hospital": that is checked first, before anything is stopped. The program folder is the
 * uninstaller's own to remove. Safe to run again.
 */
export async function runUninstall(o: UninstallOptions): Promise<void> {
  const fs = o.fs ?? nodeFs();
  const sleep = o.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  const path = o.flavor === "win32" ? win32 : posix;
  const { paths, runner, log } = o;
  const dataDir = paths.data.replace(/[\\/]+$/, "");

  if (o.deleteData && path.basename(dataDir) !== DATA_FOLDER_NAME) {
    throw new InstallError("uninstall", `The data folder ${dataDir} is not named "${DATA_FOLDER_NAME}", so it will not be deleted and nothing was changed. Delete it by hand if it really is the hospital's data.`);
  }

  for (const id of [SERVICE.engine, SERVICE.app]) {
    log(`Removing the service ${id}`);
    await removeWrapperService({ runner, fs, id, wrapper: path.join(paths.services, `${id}.exe`), sleep });
  }

  log(`Removing the service ${SERVICE.db}`);
  await stopService(runner, SERVICE.db, sleep);
  try {
    await runner.run(path.join(paths.program, "postgres", "bin", "pg_ctl.exe"), ["unregister", "-N", SERVICE.db], { allowFail: true });
  } catch {
    // pg_ctl is not there any more: the service is taken off with sc below.
  }
  if ((await runner.run("sc.exe", ["query", SERVICE.db], { allowFail: true })).code === 0) await runner.run("sc.exe", ["delete", SERVICE.db], { allowFail: true });

  log(`Removing the firewall rule ${FIREWALL_RULE}`);
  await runner.run("netsh.exe", ["advfirewall", "firewall", "delete", "rule", `name=${FIREWALL_RULE}`], { allowFail: true });

  if (!o.deleteData) {
    log(`The data folder ${dataDir} was kept.`);
    return;
  }
  log(`Deleting the data folder ${dataDir}`);
  try {
    await fs.removeTree(dataDir);
  } catch (e) {
    throw new InstallError("uninstall", `The data folder ${dataDir} could not be deleted: ${(e as Error).message}. Close any program that uses it, then delete the folder by hand.`);
  }
}
