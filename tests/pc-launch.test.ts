import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import http from "node:http";
import net from "node:net";
import type { NetworkInterfaceInfo } from "node:os";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import { writeEnvFile, writeInstallInfo } from "../lib/pc/config";
import { ConfigError, listenFront, runEngineLauncher, runPushFile, startApp } from "../lib/pc/launch";
import { addresses, guideAddresses } from "../lib/pc/net";
import { type PcPaths, pcPaths } from "../lib/pc/paths";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const dirs: string[] = [];
const closers: (() => Promise<void>)[] = [];

/** The environment the app and the engine read; startApp changes it, so each test gets it back as it was. */
const WATCHED = ["PORT", "HOSTNAME", "NODE_ENV", "AUTH_SECRET", "DATABASE_URL", "CLOUD_DATABASE_URL", "KH_OFFLINE_DIR", "KH_ONLINE_URL"];
let saved: Record<string, string | undefined> = {};
beforeEach(() => {
  saved = Object.fromEntries(WATCHED.map((k) => [k, process.env[k]]));
});
afterEach(async () => {
  for (const close of closers.splice(0)) await close().catch(() => {});
  for (const k of WATCHED) {
    if (saved[k] === undefined) delete process.env[k];
    else process.env[k] = saved[k];
  }
});

const freePort = (): Promise<number> =>
  new Promise((resolve) => {
    const s = net.createServer();
    s.listen(0, "127.0.0.1", () => {
      const { port } = s.address() as net.AddressInfo;
      s.close(() => resolve(port));
    });
  });

/** A PC folder with a settings file and an install file; `settings` replaces the default settings. */
async function pc(settings?: Record<string, string>) {
  const dir = mkdtempSync(join(tmpdir(), "kh-pc-launch-"));
  dirs.push(dir);
  const paths = pcPaths(join(dir, "program"), join(dir, "data"), "posix");
  const outside = await freePort();
  const inside = await freePort();
  await writeInstallInfo(paths, { version: "0.1.0", port: outside, internalPort: inside, pgPort: 54329 });
  await writeEnvFile(paths.configFile, settings ?? { AUTH_SECRET: "secret-for-the-session-1234567890", DATABASE_URL: "postgresql://kh_app:pw-1234@127.0.0.1:54329/kingdom_hospital", KH_OFFLINE_DIR: join(dir, "data", "offline-changes") });
  return { dir, paths, outside, inside };
}
const cleanDirs = () => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
};
afterEach(cleanDirs);

const get = (port: number, path = "/"): Promise<{ status: number; text: string; headers: http.IncomingHttpHeaders }> =>
  new Promise((resolve, reject) => {
    http
      .get({ host: "127.0.0.1", port, path, agent: false }, (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (c: Buffer) => chunks.push(c));
        res.on("end", () => resolve({ status: res.statusCode ?? 0, text: Buffer.concat(chunks).toString(), headers: res.headers }));
      })
      .on("error", reject);
  });

/** A stand-in for the app's server.js: listens where the real one would be told to, and says what environment it was started with. */
function fakeApp(seen: Record<string, string | undefined>, startAfterMs = 0) {
  return (file: string) => {
    seen.file = file;
    for (const k of WATCHED) seen[k] = process.env[k];
    const server = http.createServer((_req, res) => void res.end("fake app"));
    // The port and the address are read now, like the real server.js reads them at load: the test puts the environment back when it ends.
    const port = Number(process.env.PORT);
    const host = process.env.HOSTNAME;
    const timer = setTimeout(() => server.listen(port, host), startAfterMs);
    closers.push(() => new Promise<void>((resolve) => { clearTimeout(timer); server.closeAllConnections(); server.close(() => resolve()); }));
  };
}

test("the app starts the front first and the front passes pages to the app", async () => {
  const p = await pc();
  const seen: Record<string, string | undefined> = {};
  const app = await startApp(p.paths, { requireApp: fakeApp(seen, 700), say: () => {} });
  closers.push(app.close);
  // The front answers at once, while the app is still loading.
  const early = await get(p.outside, "/login");
  assert.equal(early.status, 503, "the app is not up yet: the starting page");
  assert.match(early.text, /starting/i);
  assert.equal(early.headers["retry-after"], "5");
  assert.equal(seen.file, join(p.paths.program, "app", "server.js"));
  let late = { status: 0, text: "" };
  for (let i = 0; i < 40 && late.text !== "fake app"; i++) {
    await sleep(100);
    late = await get(p.outside, "/login");
  }
  assert.deepEqual({ status: late.status, text: late.text }, { status: 200, text: "fake app" });
  // The guide is the front's own page, read from guide.html in the program folder, with this PC's addresses (and the port) put in.
  assert.equal((await get(p.outside, "/guide")).status, 500, "no guide.html in this folder: a plain failure, the front goes on");
  mkdirSync(p.paths.program, { recursive: true });
  writeFileSync(join(p.paths.program, "guide.html"), "<!doctype html><p>Open __ADDRESS__ on a phone.</p>");
  const guide = await get(p.outside, "/guide");
  assert.equal(guide.status, 200);
  assert.match(guide.text, new RegExp(`Open http://[^ ]+:${p.outside}( or http://[^ ]+:${p.outside})* on a phone\\.`));
});

test("the environment the app sees is the one the settings file describes", async () => {
  const p = await pc({
    AUTH_SECRET: "secret-for-the-session-1234567890",
    DATABASE_URL: "postgresql://kh_app:pw-1234@127.0.0.1:54329/kingdom_hospital",
    CLOUD_DATABASE_URL: "postgresql://cloud:cloud-pw@db.example/hospital",
    KH_ONLINE_URL: "https://web.example",
    KH_OFFLINE_DIR: "/somewhere/offline-changes",
  });
  Object.assign(process.env, { NODE_ENV: "development" });
  const seen: Record<string, string | undefined> = {};
  const app = await startApp(p.paths, { requireApp: fakeApp(seen), say: () => {} });
  closers.push(app.close);
  assert.equal(seen.PORT, String(p.inside), "the app listens on the inside port");
  assert.equal(seen.HOSTNAME, "127.0.0.1", "and on this PC only");
  assert.equal(seen.NODE_ENV, "production");
  assert.equal(seen.AUTH_SECRET, "secret-for-the-session-1234567890");
  assert.equal(seen.DATABASE_URL, "postgresql://kh_app:pw-1234@127.0.0.1:54329/kingdom_hospital");
  assert.equal(seen.KH_ONLINE_URL, "https://web.example");
  assert.equal(seen.KH_OFFLINE_DIR, "/somewhere/offline-changes");
  assert.equal(seen.CLOUD_DATABASE_URL, undefined, "the app never gets the web app's login: it does not need it");
  assert.equal(process.env.CLOUD_DATABASE_URL, undefined);
});

test("a missing AUTH_SECRET stops the app with code 2 and names the key, not a value", async () => {
  const p = await pc({ DATABASE_URL: "postgresql://kh_app:pw-1234@127.0.0.1:54329/kingdom_hospital" });
  await assert.rejects(startApp(p.paths, { requireApp: () => assert.fail("the app must not start"), say: () => {} }), (e: unknown) => {
    assert.ok(e instanceof ConfigError);
    assert.match(e.message, /AUTH_SECRET/);
    assert.doesNotMatch(e.message, /pw-1234|postgresql:/);
    return true;
  });
  assert.equal((await get(p.outside).catch(() => null)), null, "and nothing listens on the outside port");

  // The command line: exit code 2 and the plain message.
  const run = spawnSync("npx", ["tsx", "lib/pc/main.ts", "app", "--data", p.paths.data, "--program", p.paths.program], { encoding: "utf8", timeout: 60_000 });
  assert.equal(run.status, 2, `${run.stdout}\n${run.stderr}`);
  assert.match(run.stderr, /AUTH_SECRET/);
  assert.doesNotMatch(run.stdout + run.stderr, /pw-1234|postgresql:/);
});

test("a missing DATABASE_URL, a missing install file and a damaged one are plain messages too", async () => {
  const noDb = await pc({ AUTH_SECRET: "secret-for-the-session-1234567890" });
  await assert.rejects(startApp(noDb.paths, { requireApp: () => {}, say: () => {} }), /DATABASE_URL/);
  const bare = pcPaths(join(noDb.dir, "program"), join(noDb.dir, "nothing-here"), "posix");
  await assert.rejects(startApp(bare, { requireApp: () => {}, say: () => {} }), (e: unknown) => e instanceof ConfigError && /install/i.test(e.message));
  await writeInstallInfo(noDb.paths, { version: "0.1.0", port: 80, internalPort: 3811, pgPort: 54329 });
  writeFileSync(noDb.paths.installFile, "{ nope");
  await assert.rejects(startApp(noDb.paths, { requireApp: () => {}, say: () => {} }), (e: unknown) => e instanceof ConfigError && /damaged/i.test(e.message));
});

test("a port that is taken is a plain message that names the port", async () => {
  const p = await pc();
  const squatter = net.createServer();
  await new Promise<void>((resolve) => squatter.listen(p.outside, "0.0.0.0", () => resolve()));
  closers.push(() => new Promise<void>((resolve) => squatter.close(() => resolve())));
  await assert.rejects(startApp(p.paths, { requireApp: () => assert.fail("the app must not start"), say: () => {} }), (e: unknown) => e instanceof ConfigError && e.message.includes(String(p.outside)) && /another program/i.test(e.message));
});

test("the front listens on every address, and falls back when an address is not available", async () => {
  const dual = http.createServer();
  const first = await listenFront(dual, await freePort());
  closers.push(() => new Promise<void>((resolve) => dual.close(() => resolve())));
  assert.ok(["::", "0.0.0.0"].includes(first));
  const fallback = http.createServer((_req, res) => void res.end("ok"));
  const port = await freePort();
  // 203.0.113.9 is a documentation address no computer owns: binding it fails with EADDRNOTAVAIL, like "::" does when IPv6 is off.
  assert.equal(await listenFront(fallback, port, ["203.0.113.9", "127.0.0.1"]), "127.0.0.1");
  closers.push(() => new Promise<void>((resolve) => fallback.close(() => resolve())));
  assert.equal((await get(port)).text, "ok");
  const busy = http.createServer();
  await assert.rejects(listenFront(busy, port, ["127.0.0.1", "0.0.0.0"]), (e: NodeJS.ErrnoException) => e.code === "EADDRINUSE", "a busy port is not worked around");
});

const SETTINGS = { AUTH_SECRET: "secret-for-the-session-1234567890", DATABASE_URL: "postgresql://kh_app:pw-1234@127.0.0.1:54329/kingdom_hospital", KH_OFFLINE_DIR: "/x/offline-changes" };

async function engineRun(paths: PcPaths, every = 50) {
  const said: string[] = [];
  const started: Record<string, string>[] = [];
  const exits: number[] = [];
  const stop = new AbortController();
  const done = runEngineLauncher(paths, { every, say: (l) => said.push(l), startEngine: (env) => started.push(env), exit: (c) => exits.push(c), signal: stop.signal });
  closers.push(async () => {
    stop.abort();
    await done;
  });
  const until = async (what: string, ok: () => boolean, ms = 3000) => {
    for (let i = 0; i < ms / 20 && !ok(); i++) await sleep(20);
    assert.ok(ok(), `waited ${ms} ms for: ${what}`);
  };
  return { said, started, exits, until, stop, done };
}

test("the engine launcher waits while there is no cloud login and starts once, when it appears", async () => {
  const p = await pc(SETTINGS);
  const e = await engineRun(p.paths);
  await sleep(300);
  assert.equal(e.started.length, 0, "no cloud login yet: no engine");
  assert.equal(e.said.filter((l) => /waiting for setup/.test(l)).length, 1, "it says so once, not at every look");
  assert.match(e.said[0]!, /setup/);
  assert.ok(!e.said.join("\n").includes("pw-1234"), "and never says a login");
  await writeEnvFile(p.paths.configFile, { ...SETTINGS, CLOUD_DATABASE_URL: "postgresql://cloud:cloud-pw@db.example/hospital", KH_ONLINE_URL: "https://web.example" });
  await e.until("the engine to start", () => e.started.length === 1);
  await sleep(200);
  assert.equal(e.started.length, 1, "started once");
  assert.deepEqual(e.started[0], {
    LOCAL_DATABASE_URL: SETTINGS.DATABASE_URL,
    CLOUD_DATABASE_URL: "postgresql://cloud:cloud-pw@db.example/hospital",
    KH_ONLINE_URL: "https://web.example",
    KH_OFFLINE_DIR: "/x/offline-changes",
  });
  assert.deepEqual(e.exits, []);
});

test("the engine launcher fills in the web address and the folder for the hourly file when the settings do not say", async () => {
  const p = await pc({ AUTH_SECRET: SETTINGS.AUTH_SECRET, DATABASE_URL: SETTINGS.DATABASE_URL, CLOUD_DATABASE_URL: "postgresql://cloud:cloud-pw@db.example/hospital" });
  const e = await engineRun(p.paths);
  await e.until("the engine to start", () => e.started.length === 1);
  assert.equal(e.started[0]!.KH_OFFLINE_DIR, p.paths.offlineChanges);
  assert.match(e.started[0]!.KH_ONLINE_URL!, /^https:\/\//);
  assert.equal(Object.keys(e.started[0]!).sort().join(), "CLOUD_DATABASE_URL,KH_OFFLINE_DIR,KH_ONLINE_URL,LOCAL_DATABASE_URL", "nothing else from the settings reaches the engine");
});

test("it asks the service wrapper for a restart (exit 3) when the settings change after the engine started", async () => {
  const p = await pc({ ...SETTINGS, CLOUD_DATABASE_URL: "postgresql://cloud:cloud-pw@db.example/hospital" });
  const e = await engineRun(p.paths);
  await e.until("the engine to start", () => e.started.length === 1);
  // The same settings written again (a new file with the same content) are not a change.
  await writeEnvFile(p.paths.configFile, { ...SETTINGS, CLOUD_DATABASE_URL: "postgresql://cloud:cloud-pw@db.example/hospital" });
  await sleep(250);
  assert.deepEqual(e.exits, []);
  await writeEnvFile(p.paths.configFile, { ...SETTINGS, CLOUD_DATABASE_URL: "postgresql://cloud:another-pw@db.example/hospital" });
  await e.until("exit 3", () => e.exits.length === 1);
  assert.deepEqual(e.exits, [3]);
  await e.done;
});

test("it never starts a second engine in the same process", async () => {
  const p = await pc({ ...SETTINGS, CLOUD_DATABASE_URL: "postgresql://cloud:cloud-pw@db.example/hospital" });
  const e = await engineRun(p.paths);
  await e.until("the engine to start", () => e.started.length === 1);
  await writeEnvFile(p.paths.configFile, { ...SETTINGS, CLOUD_DATABASE_URL: "postgresql://cloud:one@db.example/hospital" });
  await e.until("exit 3", () => e.exits.length === 1);
  await e.done;
  await writeEnvFile(p.paths.configFile, { ...SETTINGS, CLOUD_DATABASE_URL: "postgresql://cloud:two@db.example/hospital" });
  await sleep(300);
  assert.equal(e.started.length, 1, "a change asks for a new process; it never starts another engine here");
  assert.deepEqual(e.exits, [3], "and asks only once");
});

test("a cloud login without the PC's own database address is a plain message, not an engine", async () => {
  const p = await pc({ AUTH_SECRET: SETTINGS.AUTH_SECRET, CLOUD_DATABASE_URL: "postgresql://cloud:cloud-pw@db.example/hospital" });
  await assert.rejects(runEngineLauncher(p.paths, { every: 20, say: () => {}, startEngine: () => assert.fail("no engine") }), (e: unknown) => e instanceof ConfigError && /DATABASE_URL/.test(e.message) && !/cloud-pw/.test(e.message));
});

test("push-file runs the engine's push-file with the PC's own settings and the full path of the file", async () => {
  const p = await pc({ ...SETTINGS, CLOUD_DATABASE_URL: "postgresql://cloud:cloud-pw@db.example/hospital" });
  const calls: { env: Record<string, string>; command: string[] }[] = [];
  await runPushFile(p.paths, "saved/offline-changes-1.json", { startEngine: (env, command) => void calls.push({ env, command }) });
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0]!.command, ["push-file", resolve("saved/offline-changes-1.json")]);
  assert.equal(calls[0]!.env.CLOUD_DATABASE_URL, "postgresql://cloud:cloud-pw@db.example/hospital");
  assert.equal(calls[0]!.env.LOCAL_DATABASE_URL, SETTINGS.DATABASE_URL);
  assert.equal(calls[0]!.env.KH_OFFLINE_DIR, SETTINGS.KH_OFFLINE_DIR);
});

test("push-file without the web app's login in the settings says what to do and starts nothing", async () => {
  const p = await pc();
  await assert.rejects(runPushFile(p.paths, "x.json", { startEngine: () => assert.fail("no engine") }), (e: unknown) => e instanceof ConfigError && /\/setup/.test(e.message));
  const none = await pc({ AUTH_SECRET: SETTINGS.AUTH_SECRET });
  await assert.rejects(runPushFile(none.paths, "x.json", { startEngine: () => assert.fail("no engine") }), (e: unknown) => e instanceof ConfigError);
});

const nic = (address: string, o: Partial<NetworkInterfaceInfo> = {}): NetworkInterfaceInfo => ({ address, netmask: "255.255.255.0", family: "IPv4", mac: "00:00:00:00:00:00", internal: false, cidr: `${address}/24`, ...o }) as NetworkInterfaceInfo;

test("addresses lists this PC's usable IPv4 addresses, private networks first, and its name", () => {
  const a = addresses({
    hostname: () => "KH-PC",
    interfaces: () => ({
      Loopback: [nic("127.0.0.1", { internal: true })],
      Ethernet: [nic("fe80::1", { family: "IPv6" }), nic("8.8.4.4"), nic("192.168.1.10")],
      "Wi-Fi": [nic("169.254.3.4"), nic("10.1.2.3")],
      vEthernet: [nic("172.20.0.1"), nic("192.168.1.10")],
      Old: [nic("172.40.0.1", { family: 4 as unknown as "IPv4" })],
    }),
  });
  assert.equal(a.computerName, "KH-PC");
  assert.deepEqual(a.ipv4, ["192.168.1.10", "10.1.2.3", "172.20.0.1", "8.8.4.4", "172.40.0.1"]);
  assert.deepEqual(addresses({ hostname: () => "X", interfaces: () => ({}) }).ipv4, []);
  assert.ok(addresses().computerName.length > 0, "the real one answers too");
});

test("guideAddresses writes the addresses a phone can open, with the port only when it is not 80", () => {
  const info = { computerName: "KH-PC", ipv4: ["192.168.1.10", "10.1.2.3"] };
  assert.deepEqual(guideAddresses(info, 80), ["http://192.168.1.10", "http://10.1.2.3", "http://KH-PC"]);
  assert.deepEqual(guideAddresses(info, 8080), ["http://192.168.1.10:8080", "http://10.1.2.3:8080", "http://KH-PC:8080"]);
  assert.deepEqual(guideAddresses({ computerName: "", ipv4: [] }, 80), []);
});
