import net from "node:net";
import os from "node:os";

/** What this PC is called and which IPv4 addresses other computers in the hospital can use to reach it. */
export type Machine = { computerName: string; ipv4: string[] };

/** Addresses of the private networks come first: those are the ones another computer or a phone on the hospital's Wi-Fi can reach. */
const privateRank = (ip: string): number => (/^(?:10\.|192\.168\.|172\.(?:1[6-9]|2\d|3[01])\.)/.test(ip) ? 0 : 1);

export function addresses(io: { hostname?: () => string; interfaces?: () => NodeJS.Dict<os.NetworkInterfaceInfo[]> } = {}): Machine {
  const found: string[] = [];
  for (const list of Object.values((io.interfaces ?? os.networkInterfaces)())) {
    for (const nic of list ?? []) {
      const isV4 = nic.family === "IPv4" || (nic.family as unknown) === 4; // Node 18.0 to 18.3 says 4
      // Not the PC itself (127.x), and not 169.254.x.x: Windows gives itself that when it found no network.
      if (!isV4 || nic.internal || nic.address.startsWith("127.") || nic.address.startsWith("169.254.")) continue;
      if (!found.includes(nic.address)) found.push(nic.address);
    }
  }
  const ipv4 = [...found.entries()].sort(([ia, a], [ib, b]) => privateRank(a) - privateRank(b) || ia - ib).map(([, ip]) => ip);
  return { computerName: (io.hostname ?? os.hostname)(), ipv4 };
}

/** The addresses to print in the staff guide: `http://192.168.1.10`, then the computer's name, with the port only when it is not 80. */
export function guideAddresses(machine: Machine, port: number): string[] {
  const suffix = port === 80 ? "" : `:${port}`;
  return [...machine.ipv4, ...(machine.computerName ? [machine.computerName] : [])].map((host) => `http://${host}${suffix}`);
}

/** True when nothing on this PC is listening on the port (on any address). A program that holds it, or a rule that forbids it, makes it false. */
export function portFree(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const server = net.createServer();
    server.once("error", () => resolve(false));
    server.listen({ port, host: "0.0.0.0" }, () => server.close(() => resolve(true)));
  });
}
