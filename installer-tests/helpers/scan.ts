import { existsSync, lstatSync, readdirSync, readFileSync, type Stats } from "node:fs";
import { join, resolve } from "node:path";
import { BUILD_ENV } from "../../scripts/installer/stage";

const root = resolve(__dirname, "..", "..");

export type Entry = { rel: string; abs: string; stat: Stats };
export function* walk(dir: string, rel = ""): Generator<Entry> {
  for (const name of readdirSync(dir)) {
    const abs = join(dir, name);
    const here = rel ? `${rel}/${name}` : name;
    const stat = lstatSync(abs);
    yield { rel: here, abs, stat };
    if (stat.isDirectory()) yield* walk(abs, here);
  }
}

/** Values of secret-looking keys in the working copy's own settings files. Only the file and key name are ever printed. */
export function localSecrets(): { file: string; key: string; value: string }[] {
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
export const credentialUrls = (text: string): number =>
  [...text.matchAll(/postgres(?:ql)?:\/\/([^\s:@/]+):([^\s@]+)@/g)].filter((m) => !(isPlaceholder(m[1]) && isPlaceholder(m[2]))).length;

/**
 * Looks in every file of a folder (the stage, or an unpacked installer) for what must never ship: the build's dummy session secret, a line
 * `AUTH_SECRET=`, a database address with a real-looking password, and the values of the secret-looking keys in this working copy's own
 * settings files. Returns the files it read and what it found; the hits name the file and the key, never a value.
 */
export function scanForSecrets(dir: string): { scanned: number; hits: string[] } {
  const secrets = localSecrets();
  const hits: string[] = [];
  let scanned = 0;
  for (const e of walk(dir)) {
    if (!e.stat.isFile() || e.stat.size > 5 * 1024 * 1024) continue;
    const text = readFileSync(e.abs, "latin1");
    scanned++;
    if (text.includes(BUILD_ENV.AUTH_SECRET)) hits.push(`${e.rel}: the build's dummy session secret`);
    if (text.includes("AUTH_SECRET=")) hits.push(`${e.rel}: AUTH_SECRET=`);
    if (credentialUrls(text) > 0) hits.push(`${e.rel}: a database address with a password`);
    for (const s of secrets) if (text.includes(s.value)) hits.push(`${e.rel}: the value of ${s.key} in ${s.file}`);
  }
  return { scanned, hits };
}
