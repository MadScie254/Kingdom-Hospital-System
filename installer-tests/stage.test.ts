import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync, type Stats } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { after, before, describe, test } from "node:test";
import { fetchPieces, type Versions } from "../scripts/installer/fetch";
import { BUILD_ENV, stageAll } from "../scripts/installer/stage";

const root = resolve(__dirname, "..");
const versions = JSON.parse(readFileSync(join(root, "installer", "versions.json"), "utf8")) as Versions;
const tarballName = (p: { package: string; version: string }) => `${p.package.replace(/^@/, "").replace("/", "-")}-${p.version}.tgz`;

type Entry = { rel: string; abs: string; stat: Stats };
function* walk(dir: string, rel = ""): Generator<Entry> {
  for (const name of readdirSync(dir)) {
    const abs = join(dir, name);
    const here = rel ? `${rel}/${name}` : name;
    const stat = lstatSync(abs);
    yield { rel: here, abs, stat };
    if (stat.isDirectory()) yield* walk(abs, here);
  }
}

/** Values of secret-looking keys in the working copy's own settings files. Only the file and key name are ever printed. */
function localSecrets(): { file: string; key: string; value: string }[] {
  const found: { file: string; key: string; value: string }[] = [];
  for (const file of [".env", ".env.local", ".env.production", ".env.development", ".dev.vars"]) {
    const abs = join(root, file);
    if (!existsSync(abs)) continue;
    for (const line of readFileSync(abs, "utf8").split(/\r?\n/)) {
      const m = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/.exec(line);
      if (!m || !/SECRET|TOKEN|KEY|PASS|PWD|DATABASE|CRED/i.test(m[1])) continue;
      const value = m[2].trim().replace(/^(['"])(.*)\1$/, "$2");
      if (value.length >= 8 && !/^https?:\/\/[^@\s]*$/.test(value)) found.push({ file, key: m[1], value });
    }
  }
  return found;
}

const PLACEHOLDERS = new Set(["user", "username", "postgres", "pass", "password", "pwd", "passwd", "secret", "host", "hostname", "localhost", "pw", "example", "foo", "bar"]);
const isPlaceholder = (s: string) => PLACEHOLDERS.has(s.toLowerCase().replace(/[^a-z]/g, "")) || /^(\$\{|%|<|\{|\[)/.test(s) || /example\./.test(s);
/** Database addresses with a literal user and password. Documentation strings (`user:password@host`) and templates (`${user}:${pass}@`) in libraries do not count. */
const credentialUrls = (text: string): number =>
  [...text.matchAll(/postgres(?:ql)?:\/\/([^\s:@/]+):([^\s@]+)@/g)].filter((m) => !(isPlaceholder(m[1]) && isPlaceholder(m[2]))).length;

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
      "guide.html", "THIRD-PARTY.txt",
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
    const secrets = localSecrets();
    assert.equal(credentialUrls(BUILD_ENV.DATABASE_URL), 1, "the scan must see the build's dummy address");
    assert.equal(credentialUrls("postgresql://user:password@host/db and postgres://${u(a)}:${u(b)}@"), 0);
    const hits: string[] = [];
    let scanned = 0;
    for (const e of walk(out)) {
      if (!e.stat.isFile() || e.stat.size > 5 * 1024 * 1024) continue;
      const text = readFileSync(e.abs, "latin1");
      scanned++;
      if (text.includes(BUILD_ENV.AUTH_SECRET)) hits.push(`${e.rel}: the build's dummy session secret`);
      if (text.includes("AUTH_SECRET=")) hits.push(`${e.rel}: AUTH_SECRET=`);
      if (credentialUrls(text) > 0) hits.push(`${e.rel}: a database address with a password`);
      for (const s of secrets) if (text.includes(s.value)) hits.push(`${e.rel}: the value of ${s.key} in ${s.file}`);
    }
    assert.ok(scanned > 500, `scanned only ${scanned} files`);
    assert.deepEqual(hits, []);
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
