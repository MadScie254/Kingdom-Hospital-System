import type { IncomingMessage, ServerResponse } from "node:http";
import pg from "pg";
import { connect, sameDatabase } from "../../scripts/connect";
import { unreachable } from "../offline/probe";
import { redact } from "../offline/redact";
import { getState } from "../offline/state";
import { KEYS } from "../offline/switch";
import type { Db } from "../offline/types";
import { readEnvFile, writeEnvFile } from "./config";
import type { PcPaths } from "./paths";

/**
 * What the setup page needs from the PC: check the web app's database login, save it, and say what the PC is doing. The login is a secret.
 * It goes from the page into the settings file and nowhere else: no answer, status, log line or message holds it, or any other database
 * address (an error that mentions one is passed through `redact` first).
 */

export type CloudCheck = { ok: true; role: string; server: string } | { ok: false; message: string };
export type SaveResult = { ok: true } | { ok: false; message: string };
export type SetupStatus = { configured: boolean; cloudHost: string | null; mode: string | null; copiedAt: string | null; error: string | null };

const fail = (message: string): { ok: false; message: string } => ({ ok: false, message });

const MSG = {
  empty: "Paste the web app's database login first.",
  notAddress: "That is not a database address. The web app's database login starts with postgresql:// and holds a user name, a password, the server and the database name.",
  noCredentials: "The login must hold a user name and a password. Paste the whole login the way it was given to you.",
  own: "That is this PC's own database. Paste the web app's database login instead.",
  refused: "The database refused that user name or password. Check the login and try again.",
  noDatabase: "The server answered, but it has no database with that name. Check the last part of the address.",
  silent: "The database did not answer. Check that this PC is connected to the internet, then try again.",
  noLocal: "This PC's own settings are not complete. Run the installer again, or ask for help.",
  localDown: "The PC's own database is not answering yet. Wait a minute and try again. If it keeps happening, restart the PC.",
  broken: "Something went wrong on this PC. Try again. If it keeps happening, ask for help and give the setup log.",
};

/** Tables the PC must be able to read to copy the hospital's data (docs/offline/pc-role.sql gives the login these rights). */
const REQUIRED = ["patients", "invoices", "payments", "app_users", "settings", "audit_changes", "audit_log"];
/** One question that answers all three: who am I, which server, and which of the required tables are missing or cannot be read. */
const CHECK_SQL = `select current_user::text as role, current_setting('server_version') as server,
  coalesce(string_agg(t.name, ', ' order by t.name) filter (where c.oid is null), '') as missing,
  coalesce(string_agg(t.name, ', ' order by t.name) filter (where c.oid is not null and not has_any_column_privilege(current_user, c.oid, 'select')), '') as unreadable
  from (values ${REQUIRED.map((n) => `('${n}')`).join(", ")}) as t(name)
  left join pg_class c on c.relname = t.name and c.relnamespace = 'public'::regnamespace and c.relkind in ('r', 'p')`;

const CHECK_MS = 15_000;
const LOCAL_MS = 5_000;

const codeOf = (e: unknown, depth = 0): string => {
  if (!e || typeof e !== "object" || depth > 3) return "";
  const x = e as { code?: unknown; cause?: unknown; sourceError?: unknown };
  if (typeof x.code === "string") return x.code;
  return codeOf(x.cause, depth + 1) || codeOf(x.sourceError, depth + 1);
};

function explain(e: unknown, secrets: string[]): string {
  const code = codeOf(e);
  if (code === "28P01" || code === "28000") return MSG.refused;
  if (code === "3D000") return MSG.noDatabase;
  if (unreachable(e)) return MSG.silent;
  return `The database gave an error: ${redact(e instanceof Error ? e.message : String(e), secrets)}`;
}

/** The result of `work`, or "silent" when nothing came back in `ms`. A late failure after the timeout is not news. */
async function within<T>(ms: number, work: PromiseLike<T>): Promise<T | "silent"> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const answer = Promise.resolve(work);
  answer.catch(() => {});
  try {
    return await Promise.race([answer, new Promise<"silent">((resolve) => { timer = setTimeout(() => resolve("silent"), ms); })]);
  } finally {
    clearTimeout(timer);
  }
}

/** Checks a database login: it must be a database address, not this PC's own database, work, hold the hospital's tables and be able to read them. */
export async function checkCloud(url: string, localUrl: string): Promise<CloudCheck> {
  const text = String(url ?? "").trim();
  if (!text) return fail(MSG.empty);
  let parsed: URL;
  try {
    parsed = new URL(text);
  } catch {
    return fail(MSG.notAddress);
  }
  if (!/^postgres(?:ql)?:$/i.test(parsed.protocol) || !parsed.hostname) return fail(MSG.notAddress);
  if (!parsed.username || !parsed.password) return fail(MSG.noCredentials);
  if (sameDatabase(text, localUrl)) return fail(MSG.own);

  let silent = false;
  let db: ReturnType<typeof connect> | undefined;
  try {
    db = connect(text);
    const rows = await within(CHECK_MS, db.query(CHECK_SQL, []));
    if (rows === "silent") {
      silent = true;
      return fail(MSG.silent);
    }
    const row = rows[0] as { role: string; server: string; missing: string; unreadable: string };
    if (row.missing.split(", ").includes("patients")) {
      return fail("That database does not look like the hospital's: it has no patients table. Check that this is the web app's database, and the last part of the address.");
    }
    if (row.missing) return fail(`That database is missing tables the hospital system needs (${row.missing}). Is it the web app's database, and is it up to date?`);
    if (row.unreadable) {
      return fail(`That login can connect, but it cannot read the hospital's tables (${row.unreadable}). Ask whoever looks after the web app's database to give it read access: the exact statements are in docs/offline/pc-role.sql in the project.`);
    }
    return { ok: true, role: row.role, server: row.server };
  } catch (e) {
    return fail(explain(e, [text, localUrl]));
  } finally {
    const closing = Promise.resolve(db?.end()).catch(() => {});
    if (!silent) await closing;
  }
}

/**
 * Reads rows of the PC's own offline_state through a connection of its own. It must not use `pgConnect`: that keeps one pool per address
 * for the whole process, and the app runs in this process on the same address, so ending that pool here would break the app.
 * Throws when the PC's database does not answer in time.
 */
async function readState(local: string, keys: string[]): Promise<(string | null)[]> {
  const client = new pg.Client({ connectionString: local, connectionTimeoutMillis: LOCAL_MS, query_timeout: LOCAL_MS });
  client.on("error", () => {});
  try {
    await client.connect();
    const db: Db = {
      query: (text, params) => client.query(text, params as any[]).then((r) => r.rows),
      transaction: async () => {
        throw new Error("A transaction is not needed here.");
      },
    };
    const values: (string | null)[] = [];
    for (const key of keys) values.push(await getState(db, key));
    return values;
  } finally {
    await client.end().catch(() => {});
  }
}

/** A web address for the PC to probe: http or https, no user name or password, no query. Null when it is not one. */
function cleanWeb(text: string): string | null {
  try {
    const u = new URL(text.trim());
    if (!/^https?:$/.test(u.protocol) || !u.hostname || u.username || u.password) return null;
    return (u.origin + u.pathname).replace(/\/+$/, "");
  } catch {
    return null;
  }
}

/**
 * Checks the login and, if it is good, writes `CLOUD_DATABASE_URL` (and `KH_ONLINE_URL`, when a web address is given) into the settings file,
 * keeping every other setting. Refused while the PC works offline or sends its work: the engine owns the connection to the web app then.
 * The mode is read first, because offline the web app cannot be reached and the check would blame the login. The engine launcher notices the
 * new settings and restarts the engine.
 */
export async function saveSetup(paths: PcPaths, input: { cloudUrl: string; webUrl?: string }): Promise<SaveResult> {
  const settings = await readEnvFile(paths.configFile);
  const local = settings.DATABASE_URL;
  if (!local) return fail(MSG.noLocal);
  const web = input.webUrl === undefined || input.webUrl.trim() === "" ? undefined : cleanWeb(input.webUrl);
  if (web === null) return fail("The web app's address must start with https:// (or http://) and must hold no user name or password.");

  let mode: string | null;
  try {
    [mode] = await readState(local, [KEYS.mode]);
  } catch {
    return fail(MSG.localDown);
  }
  if (mode === "offline") return fail("This PC is working offline right now, so the web app's login cannot be changed. Wait until the internet is back and the PC has sent its work.");
  if (mode === "returning") return fail("This PC is sending its offline work to the web app right now. Wait until it has finished, then try again.");

  const checked = await checkCloud(input.cloudUrl, local);
  if (!checked.ok) return checked;
  await writeEnvFile(paths.configFile, { ...settings, CLOUD_DATABASE_URL: input.cloudUrl.trim(), ...(web ? { KH_ONLINE_URL: web } : {}) });
  return { ok: true };
}

const hostOf = (url: string): string | null => {
  try {
    return new URL(url).hostname || null;
  } catch {
    return null;
  }
};

/** What the PC is doing, for the setup page: the web app's host name only, never a login or a password. */
export async function setupStatus(paths: PcPaths): Promise<SetupStatus> {
  const settings = await readEnvFile(paths.configFile);
  const cloud = settings.CLOUD_DATABASE_URL ?? "";
  const local = settings.DATABASE_URL;
  const status: SetupStatus = { configured: cloud !== "", cloudHost: cloud ? hostOf(cloud) : null, mode: null, copiedAt: null, error: null };
  if (!local) {
    status.error = MSG.noLocal;
    return status;
  }
  try {
    const [mode, copiedAt, error] = await readState(local, [KEYS.mode, "copied_at", KEYS.error]);
    status.mode = mode;
    status.copiedAt = copiedAt;
    status.error = error === null ? null : redact(error, [cloud, local]);
  } catch {
    status.error = MSG.localDown;
  }
  return status;
}

const MAX_BODY = 10 * 1024;

function send(res: ServerResponse, status: number, body: unknown, extra: Record<string, string> = {}): void {
  const text = JSON.stringify(body);
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "content-length": Buffer.byteLength(text),
    "cache-control": "no-store",
    "x-content-type-options": "nosniff",
    ...extra,
  });
  res.end(text);
}

/** The body as text, or null when it is over 10 KB (the rest is read and thrown away). */
function readBody(req: IncomingMessage): Promise<string | null> {
  return new Promise((resolve, reject) => {
    if (Number(req.headers["content-length"] ?? 0) > MAX_BODY) {
      req.resume();
      return resolve(null);
    }
    const parts: Buffer[] = [];
    let size = 0;
    let over = false;
    req.on("data", (chunk: Buffer) => {
      if (over) return;
      size += chunk.length;
      if (size > MAX_BODY) {
        over = true;
        parts.length = 0;
        resolve(null);
      } else {
        parts.push(chunk);
      }
    });
    req.on("end", () => {
      if (!over) resolve(Buffer.concat(parts).toString("utf8"));
    });
    req.on("error", reject);
  });
}

/**
 * The setup routes for the front: `POST /setup/check`, `POST /setup/save` (JSON up to 10 KB, header `x-requested-with: kh` required, which no other
 * website can add to a request to this PC) and `GET /setup/status`. Returns true when it answered, false for a route it does not know.
 */
export function setupApi(paths: PcPaths, log: (line: string) => void = (line) => console.error(line)) {
  return async (req: IncomingMessage, res: ServerResponse, pathname: string): Promise<boolean> => {
    try {
      if (pathname === "/setup/status") {
        if (req.method !== "GET" && req.method !== "HEAD") send(res, 405, { ok: false, message: "Method not allowed." }, { allow: "GET, HEAD" });
        else send(res, 200, await setupStatus(paths));
        return true;
      }
      if (pathname !== "/setup/check" && pathname !== "/setup/save") return false;
      if (req.method !== "POST") {
        send(res, 405, { ok: false, message: "Method not allowed." }, { allow: "POST" });
        return true;
      }
      if (req.headers["x-requested-with"] !== "kh") {
        send(res, 403, { ok: false, message: "Not allowed from here. Use the setup page on this PC." });
        return true;
      }
      const text = await readBody(req);
      if (text === null) {
        send(res, 413, { ok: false, message: "That is too much data for this page." }, { connection: "close" });
        return true;
      }
      let input: { cloudUrl?: unknown; webUrl?: unknown } | null = null;
      try {
        const parsed: unknown = JSON.parse(text);
        if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) input = parsed;
      } catch {
        // not JSON: answered below
      }
      const cloudUrl = input?.cloudUrl;
      const webUrl = input?.webUrl;
      if (typeof cloudUrl !== "string" || (webUrl !== undefined && typeof webUrl !== "string")) {
        send(res, 400, { ok: false, message: "That request did not look right. Reload the page and try again." });
        return true;
      }
      if (pathname === "/setup/check") {
        const local = (await readEnvFile(paths.configFile)).DATABASE_URL;
        const result = local ? await checkCloud(cloudUrl, local) : fail(MSG.noLocal);
        log(`setup: check ${result.ok ? "ok" : `refused (${result.message})`}`);
        send(res, 200, result);
      } else {
        const result = await saveSetup(paths, { cloudUrl, webUrl });
        log(`setup: save ${result.ok ? "ok" : `refused (${result.message})`}`);
        send(res, 200, result);
      }
      return true;
    } catch (e) {
      log(`setup: error ${redact(e instanceof Error ? e.message : String(e), [])}`);
      if (!res.headersSent) send(res, 500, { ok: false, message: MSG.broken });
      return true;
    }
  };
}
