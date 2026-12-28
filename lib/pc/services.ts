import type { Fs } from "./fs";
import type { Runner } from "./runner";

/** The Windows services of the hospital PC, the account they run as, and the permission targets. */

export const SERVICE = { db: "KingdomHospitalDB", app: "KingdomHospitalApp", engine: "KingdomHospitalEngine" } as const;

/** The services run as the built-in network service: no password, and no right to change anything outside their own folders. */
export const ACCOUNT = "NT AUTHORITY\\NetworkService";

/** Permission targets as SIDs, so no account name has to be quoted or translated (the names differ between Windows languages). */
export const SID = {
  networkService: "*S-1-5-20",
  system: "*S-1-5-18",
  administrators: "*S-1-5-32-544",
  users: "*S-1-5-32-545",
  authenticatedUsers: "*S-1-5-11",
} as const;

export const FIREWALL_RULE = "KingdomHospitalPC";

const escapeXml = (text: string): string => text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

/** One word of a command line: quoted when it holds a space, because the service wrapper joins the words with spaces itself. */
const word = (w: string): string => (/\s/.test(w) ? `"${w}"` : w);

export type ServiceDefinition = {
  id: string;
  name: string;
  description: string;
  node: string;
  script: string;
  args: string[];
  workdir: string;
  logs: string;
  depend: string[];
};

/**
 * The definition WinSW 1.x reads (the elements `node-windows` itself writes for this exact program). It names no account and sets no
 * environment: the account is set with `sc config` after the install, and every setting, secret or not, comes from the settings file the
 * program reads itself. So the definition holds nothing worth hiding.
 */
export function winswXml(s: ServiceDefinition): string {
  const lines = [
    "<service>",
    `  <id>${escapeXml(s.id)}</id>`,
    `  <name>${escapeXml(s.name)}</name>`,
    `  <description>${escapeXml(s.description)}</description>`,
    `  <executable>${escapeXml(s.node)}</executable>`,
    ...[s.script, ...s.args].map((a) => `  <argument>${escapeXml(word(a))}</argument>`),
    "  <startmode>Automatic</startmode>",
    '  <log mode="roll-by-size">',
    "    <sizeThreshold>10240</sizeThreshold>",
    "    <keepFiles>8</keepFiles>",
    "  </log>",
    `  <logpath>${escapeXml(s.logs)}</logpath>`,
    ...s.depend.map((d) => `  <depend>${escapeXml(d)}</depend>`),
    '  <onfailure action="restart" delay="10 sec"/>',
    '  <onfailure action="restart" delay="30 sec"/>',
    '  <onfailure action="restart" delay="60 sec"/>',
    "  <resetfailure>1 hour</resetfailure>",
    `  <workingdirectory>${escapeXml(s.workdir)}</workingdirectory>`,
    "</service>",
  ];
  return `${lines.join("\r\n")}\r\n`;
}

/** Asks a service to stop and waits (up to 30 seconds) until it has. A service that is not there, or not running, is fine. */
export async function stopService(runner: Runner, id: string, sleep: (ms: number) => Promise<void>): Promise<void> {
  await runner.run("sc.exe", ["stop", id], { allowFail: true });
  for (let i = 0; i < 30; i++) {
    const q = await runner.run("sc.exe", ["query", id], { allowFail: true });
    if (q.code !== 0 || /STOPPED/.test(q.stdout)) return;
    await sleep(1000);
  }
}

/** Stops and removes a service that WinSW made, if there is one: through its own wrapper, and with `sc delete` if something is left. */
export async function removeWrapperService(o: { runner: Runner; fs: Fs; id: string; wrapper: string; sleep: (ms: number) => Promise<void> }): Promise<void> {
  const { runner, id } = o;
  if ((await runner.run("sc.exe", ["query", id], { allowFail: true })).code !== 0) return;
  await stopService(runner, id, o.sleep);
  if (await o.fs.exists(o.wrapper)) {
    try {
      await runner.run(o.wrapper, ["uninstall"], { allowFail: true });
    } catch {
      // The wrapper cannot be started (damaged, or held by a virus scanner): the service is taken off with sc below.
    }
  }
  if ((await runner.run("sc.exe", ["query", id], { allowFail: true })).code === 0) await runner.run("sc.exe", ["delete", id], { allowFail: true });
}
