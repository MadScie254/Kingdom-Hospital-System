import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { after, before, describe, test } from "node:test";
import { fetchPieces, type Versions } from "../scripts/installer/fetch";
import { BUILD_ENV, stageAll } from "../scripts/installer/stage";
import { credentialUrls, scanForSecrets, walk } from "./helpers/scan";

const root = resolve(__dirname, "..");
const versions = JSON.parse(readFileSync(join(root, "installer", "versions.json"), "utf8")) as Versions;
const tarballName = (p: { package: string; version: string }) => `${p.package.replace(/^@/, "").replace("/", "-")}-${p.version}.tgz`;

test("versions.json pins the three Windows pieces", () => {
  const { node, postgres, winsw } = versions.pieces;
  assert.deepEqual([node.package, node.version], ["node-win-x64", "24.24.0"]);
  assert.deepEqual([postgres.package, postgres.version], ["@embedded-postgres/windows-x64", "18.7.0-beta.19"]);
  assert.deepEqual([winsw.package, winsw.version], ["node-windows", "1.0.0-beta.8"]);
  for (const p of [node, postgres, winsw]) assert.match(p.integrity, /^sha512-[A-Za-z0-9+/]+=*$/);
});

test("a tarball that does not match its pinned integrity is refused", async () => {
  const cacheDir = mkdtempSync(join(tmpdir(), "kh-fetch-"));
  try {
    const npm = async (args: string[]) => {
      const dir = args[args.indexOf("--pack-destination") + 1];
      writeFileSync(join(dir, "node-win-x64-24.24.0.tgz"), "not the real tarball");
      return "[]";
    };
    await assert.rejects(fetchPieces({ cacheDir, versions, npm }), /Integrity mismatch for node-win-x64/);
    assert.equal(existsSync(join(cacheDir, "node-win-x64-24.24.0.tgz")), false, "the refused file is not kept");
  } finally {
    rmSync(cacheDir, { recursive: true, force: true });
  }
});

test("a cached tarball with the pinned hash is reused and unpacked without npm", async () => {
  const cacheDir = mkdtempSync(join(tmpdir(), "kh-fetch-"));
  const work = mkdtempSync(join(tmpdir(), "kh-pkg-"));
  try {
    const fake = JSON.parse(JSON.stringify(versions)) as Versions;
    for (const piece of Object.values(fake.pieces)) {
      const src = join(work, piece.package.replace(/\W+/g, "_"));
      mkdirSync(join(src, "package"), { recursive: true });
      writeFileSync(join(src, "package", "package.json"), JSON.stringify({ name: piece.package, version: piece.version }));
      const file = join(cacheDir, tarballName(piece));
      assert.equal(spawnSync("tar", ["-czf", file, "-C", src, "package"]).status, 0);
      piece.integrity = "sha512-" + createHash("sha512").update(readFileSync(file)).digest("base64");
    }
    const npm = async (): Promise<string> => { throw new Error("npm must not run"); };
    const got = await fetchPieces({ cacheDir, versions: fake, npm });
    for (const dir of Object.values(got)) assert.ok(existsSync(join(dir, "package.json")), dir);
  } finally {
    rmSync(cacheDir, { recursive: true, force: true });
    rmSync(work, { recursive: true, force: true });
  }
});

describe("the stage folder", () => {
  let out = "";
  let scratch = "";

  before(async () => {
    const pieces = await fetchPieces({ cacheDir: join(root, "installer", "cache"), versions });
    scratch = mkdtempSync(join(tmpdir(), "kh-stage-"));
    out = join(scratch, "stage");
    await stageAll({ root, out, pieces });
  }, { timeout: 900_000 });

  after(() => {
    if (scratch) rmSync(scratch, { recursive: true, force: true });
  });

  test("the stage holds every piece the PC needs", () => {
    const need = [
      "node/node.exe",
      "postgres/bin/initdb.exe", "postgres/bin/pg_ctl.exe", "postgres/bin/postgres.exe",
      "postgres/lib/pgcrypto.dll", "postgres/lib/plpgsql.dll", "postgres/share/extension/pgcrypto.control",
      "services/winsw.exe", "services/winsw.exe.config",
      "app/server.js", "app/.next/static", "app/public",
      "pc/pc.cjs", "pc/engine.cjs",
      "sql/schema.sql", "sql/offline.sql",
      "guide.html", "THIRD-PARTY.txt", "kingdom-hospital.ico",
      "desktop-app/main.js", "desktop-app/package.json", "desktop-app/kingdom-hospital.ico", "desktop-pin.json",
    ];
    for (const rel of need) assert.ok(existsSync(join(out, rel)), `missing: ${rel}`);
    const pgCopies = readdirSync(join(out, "app", ".next", "node_modules")).filter((n) => n.startsWith("pg-"));
    assert.ok(pgCopies.length >= 1, "the app's own copy of pg is missing");
    for (const n of pgCopies) assert.ok(existsSync(join(out, "app", ".next", "node_modules", n, "package.json")), n);
    assert.equal(existsSync(join(out, "postgres", "share", "doc")), false, "share/doc is not shipped");
    const config = readFileSync(join(out, "services", "winsw.exe.config"), "utf8");
    assert.match(config, /v4\.0/);
    assert.doesNotMatch(config, /v2\.0/);
  });

  test("the stage has no symlink, no Linux binary and no settings file", () => {
    let files = 0;
    for (const e of walk(out)) {
      const base = e.rel.split("/").pop() as string;
      assert.ok(!e.stat.isSymbolicLink(), `symlink: ${e.rel}`);
      assert.ok(!/\.so(\.|$)/.test(base) && !base.endsWith(".node"), `Linux binary: ${e.rel}`);
      assert.ok(!base.startsWith(".env") && base !== ".dev.vars", `settings file: ${e.rel}`);
      if (e.stat.isDirectory()) assert.ok(base !== "sharp" && base !== "@img", `Linux-only image library: ${e.rel}`);
      else files++;
    }
    assert.ok(files > 500, `only ${files} files in the stage`);
  });

  test("the stage holds no secret", () => {
    assert.equal(credentialUrls(BUILD_ENV.DATABASE_URL), 1, "the scan must see the build's dummy address");
    assert.equal(credentialUrls("postgresql://user:password@host/db and postgres://${u(a)}:${u(b)}@"), 0);
    const { scanned, hits } = scanForSecrets(out);
    assert.ok(scanned > 500, `scanned only ${scanned} files`);
    assert.deepEqual(hits, []);
  });

  test("the desktop program's own files are ready to be put into Electron", () => {
    const pkg = JSON.parse(readFileSync(join(out, "desktop-app", "package.json"), "utf8"));
    assert.deepEqual(pkg, { name: "kingdom-hospital", productName: "Kingdom Hospital", version: versions.installer, main: "main.js" });
    const main = readFileSync(join(out, "desktop-app", "main.js"), "utf8");
    assert.match(main, /require\("electron"\)/, "Electron is what runs it, not part of the bundle");
    assert.ok(main.length < 40_000, `main.js is ${main.length} bytes: something large was bundled into it`);
    assert.deepEqual(JSON.parse(readFileSync(join(out, "desktop-pin.json"), "utf8")), versions.desktop);
  });

  test("the bundled tools start", () => {
    const env = { PATH: process.env.PATH || "", NODE_ENV: "production" } as NodeJS.ProcessEnv;
    const help = spawnSync(process.execPath, [join(out, "pc", "pc.cjs"), "--help"], { env, encoding: "utf8" });
    assert.equal(help.status, 0, help.stderr);
    assert.match(help.stdout, /Kingdom Hospital PC tool/);
    const engine = spawnSync(process.execPath, [join(out, "pc", "engine.cjs"), "nothing"], { env, encoding: "utf8" });
    assert.equal(engine.status, 1);
    assert.match(engine.stderr, /Use one of: setup, copy, follow, check, run, push-file/);
  });
});
