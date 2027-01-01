import { posix, win32 } from "node:path";

export type Flavor = "win32" | "posix";

/** The flavor of the computer this runs on. Tests pass the other one to check Windows paths on Linux. */
export const hostFlavor: Flavor = process.platform === "win32" ? "win32" : "posix";

/** Every folder and file the installed PC uses. The program folder holds what the installer put there; the data folder holds everything that grows. */
export type PcPaths = {
  program: string;
  data: string;
  config: string;
  /** The PC's settings: session secret, database passwords, the cloud login. Only SYSTEM, Administrators and the services may read it. */
  configFile: string;
  /** Version and ports of this install. Holds no secret. */
  installFile: string;
  /** The database administrator's password. SYSTEM and Administrators only; the app and the engine never read it. */
  adminFile: string;
  /** Written by the install after the database files, host rules and settings are complete. */
  markerFile: string;
  /** What the installer's last page shows (an INI file, so NSIS can read it). */
  resultFile: string;
  logs: string;
  /** The PostgreSQL data folder. */
  pgData: string;
  /** The hourly files of offline work. */
  offlineChanges: string;
  /** WinSW and the service definitions. */
  services: string;
};

export function pcPaths(program: string, data: string, flavor: Flavor = hostFlavor): PcPaths {
  const p = flavor === "win32" ? win32 : posix;
  const config = p.join(data, "config");
  return {
    program,
    data,
    config,
    configFile: p.join(config, "pc.env"),
    installFile: p.join(config, "install.json"),
    adminFile: p.join(config, "pg-admin.env"),
    markerFile: p.join(config, "database-files.done"),
    resultFile: p.join(config, "install-result.ini"),
    logs: p.join(data, "logs"),
    pgData: p.join(data, "data"),
    offlineChanges: p.join(data, "offline-changes"),
    services: p.join(program, "services"),
  };
}
