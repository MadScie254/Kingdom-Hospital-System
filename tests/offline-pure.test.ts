import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { afterEach, test } from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { POST as hie } from "../app/api/hie/[action]/route";
import { POST as hieCallback } from "../app/api/hie/callback/[secret]/route";
import { PcBanner } from "../components/pc-banner";
import { touched } from "../lib/offline/follow";
import { guardWrite, refusal, writeBlocked } from "../lib/offline/guard";
import { FOLLOW_NOTE, offlinePc, ONLINE_ONLY_NOTE, RETURNING_NOTE, SHA_NOTE, shaLabel } from "../lib/offline/mode";
import { redact } from "../lib/offline/redact";
import { NUMBERED, remaining } from "../lib/offline/reserve";
import { checkDue, nextDelayMs } from "../lib/offline/schedule";
import { COLLECTIONS, TABLE } from "../lib/collections";
import { clearCookie, sessionCookie } from "../lib/server/auth";
import { setCookie } from "../lib/server/duty/tokens";
import { sameDatabase } from "../scripts/connect";

const flag = (v?: string) => {
  if (v === undefined) delete process.env.NEXT_PUBLIC_KH_OFFLINE_PC;
  else process.env.NEXT_PUBLIC_KH_OFFLINE_PC = v;
};
afterEach(() => flag());

test("the PC switch is on only for the value 1", () => {
  flag(); assert.equal(offlinePc(), false);
  flag("0"); assert.equal(offlinePc(), false);
  flag("1"); assert.equal(offlinePc(), true);
});

test("the SHA entry reads coming soon on the PC only", () => {
  flag(); assert.equal(shaLabel(), "SHA claims");
  flag("1"); assert.equal(shaLabel(), "SHA (coming soon)");
});

test("SHA calls answer 503 with the note on the PC", async () => {
  flag("1");
  const res = await hie(new Request("https://h.example/api/hie/eligibility", { method: "POST" }), { params: Promise.resolve({ action: "eligibility" }) });
  assert.equal(res.status, 503);
  assert.deepEqual(await res.json(), { error: SHA_NOTE });
});

test("the SHA callback answers 503 with the note on the PC", async () => {
  flag("1");
  const res = await hieCallback(new Request("https://h.example/api/hie/callback/x", { method: "POST" }), { params: Promise.resolve({ secret: "x" }) });
  assert.equal(res.status, 503);
  assert.deepEqual(await res.json(), { error: SHA_NOTE });
});

test("cookies carry Secure on the web app and not on the PC", () => {
  flag();
  assert.match(sessionCookie("t"), /; Secure;/);
  assert.match(clearCookie(), /; Secure;/);
  assert.match(setCookie("n", "v", 5), /; Secure;/);
  flag("1");
  assert.doesNotMatch(sessionCookie("t"), /Secure/);
  assert.doesNotMatch(clearCookie(), /Secure/);
  assert.doesNotMatch(setCookie("n", "v", 5), /Secure/);
});

test("the last line for a record decides what the PC does with it", () => {
  const t = touched([
    { collection: "patients", record_id: "1", op: "create", chain_pos: "1" },
    { collection: "patients", record_id: "1", op: "delete", chain_pos: "2" },
    { collection: "patients", record_id: "2", op: "update", chain_pos: 3 },
    { collection: "patients", record_id: "2", op: "update", chain_pos: 4 },
    { collection: "patients", record_id: "3", op: "delete", chain_pos: 5 },
    { collection: "patients", record_id: "3", op: "create", chain_pos: 6 },
    { collection: "labOrders", record_id: "9", op: "create", chain_pos: 7 },
    { collection: "nope", record_id: "9", op: "create", chain_pos: 8 },
  ]);
  assert.deepEqual(t.fetch.get("patients"), [2, 3]);
  assert.deepEqual(t.gone.get("patients"), [1]);
  assert.deepEqual(t.fetch.get("lab_orders"), [9]);
  assert.equal(t.fetch.has("nope"), false);
  assert.equal(t.last, 8);
});

test("numbers still unused in a block", () => {
  const b = { seq: "s", first: 101, last: 300 };
  assert.equal(remaining(b, 100), 200); // nothing used: the sequence sits just before the block
  assert.equal(remaining(b, 250), 50);
  assert.equal(remaining(b, 5), 200);   // a sequence from before the block counts as nothing used
  assert.equal(remaining(b, 300), 0);
});

test("the three numbered sequences and their block sizes", () => {
  assert.deepEqual(NUMBERED.map((n) => [n.seq, n.table, n.size]), [["patient_mrn_seq", "patients", 200], ["invoice_no_seq", "invoices", 1000], ["cashup_no_seq", "cashups", 100]]);
});

test("writes are refused while following, except sign in and out", () => {
  for (const m of ["POST", "PATCH", "PUT", "DELETE"]) assert.equal(writeBlocked(m, "/api/records/patients", "following", true), true);
  for (const m of ["GET", "HEAD"]) assert.equal(writeBlocked(m, "/api/records/patients", "following", true), false);
  assert.equal(writeBlocked("post", "/api/records/patients", "following", true), true); // method case does not matter
  assert.equal(writeBlocked("POST", "/api/login", "following", true), false);
  assert.equal(writeBlocked("POST", "/api/logout", "following", true), false);
  assert.equal(writeBlocked("POST", "/api/hie/eligibility", "following", true), false); // SHA answers with its own note
  assert.equal(writeBlocked("POST", "/api/audit/access", "following", true), false); // the log of who opened a record writes only the PC's own audit log
  assert.equal(writeBlocked("POST", "/api/loginx", "following", true), true); // the allowed paths are exact, not prefixes
  assert.equal(writeBlocked("POST", "/api/records/patients", "offline", true), false);
  assert.equal(writeBlocked("POST", "/api/records/patients", "following", false), false);
});

test("an offline PC refuses only what cannot be sent back, and says to use the web app", () => {
  assert.equal(ONLINE_ONLY_NOTE, "This needs the internet. Use the online hospital system (the web app).");
  assert.equal(refusal("POST", "/api/records/patients", "offline", true), null);
  assert.equal(refusal("POST", "/api/actions/anything", "offline", true), null);
  assert.equal(refusal("POST", "/api/users", "offline", true), ONLINE_ONLY_NOTE);
  assert.equal(refusal("PATCH", "/api/users/5", "offline", true), ONLINE_ONLY_NOTE);
  assert.equal(refusal("POST", "/api/mail/test", "offline", true), ONLINE_ONLY_NOTE);
  assert.equal(refusal("POST", "/api/me/password", "offline", true), ONLINE_ONLY_NOTE);
  assert.equal(refusal("POST", "/api/duty/admin", "offline", true), ONLINE_ONLY_NOTE);
  for (const p of ["/api/forgot", "/api/reset", "/api/mail", "/api/signup", "/api/duty/phone"]) assert.equal(refusal("POST", p, "offline", true), ONLINE_ONLY_NOTE, p);
  assert.equal(refusal("POST", "/api/usersx", "offline", true), null); // a prefix of the name is not the path
  assert.equal(refusal("POST", "/api/login", "offline", true), null);
  assert.equal(refusal("GET", "/api/users", "offline", true), null); // reads are never refused
});

test("a PC that is sending its offline work refuses every write, sign in included, and says to try again", () => {
  assert.equal(RETURNING_NOTE, "The internet is back. The hospital PC is sending the offline work to the web app. Try again in a minute.");
  for (const p of ["/api/login", "/api/records/patients", "/api/offline/finish", "/api/users"]) assert.equal(refusal("POST", p, "returning", true), RETURNING_NOTE, p);
  assert.equal(refusal("POST", "/api/hie/eligibility", "returning", true), null); // SHA answers with its own note
  for (const m of ["GET", "HEAD"]) assert.equal(refusal(m, "/api/records/patients", "returning", true), null);
});

test("while following the PC also lets an administrator set up its entrance screen and use its own switch", () => {
  assert.equal(refusal("POST", "/api/duty/screen", "following", true), null);
  assert.equal(refusal("POST", "/api/offline/start", "following", true), null);
  assert.equal(refusal("POST", "/api/records/patients", "following", true), FOLLOW_NOTE);
  assert.equal(refusal("POST", "/api/users", "following", true), FOLLOW_NOTE);
});

test("the web app is never refused, in any mode", () => {
  for (const mode of ["following", "offline", "returning"] as const) {
    for (const p of ["/api/records/patients", "/api/users", "/api/login", "/api/offline/finish"]) assert.equal(refusal("POST", p, mode, false), null, `${mode} ${p}`);
  }
});

test("a refused write answers 409 with the note, and the web app is never refused", async () => {
  const post = () => new Request("https://h.example/api/records/patients", { method: "POST" });
  flag("1");
  const res = await guardWrite(post(), async () => "following");
  assert.equal(res?.status, 409);
  assert.deepEqual(await res?.json(), { error: FOLLOW_NOTE });
  flag();
  assert.equal(await guardWrite(post(), async () => "following"), null);
});

test("the mode is asked for every write except SHA's, and an offline PC lets most writes through", async () => {
  flag("1");
  const never = async () => { throw new Error("the mode was asked"); };
  assert.equal(await guardWrite(new Request("https://h.example/api/data", { method: "GET" }), never), null);
  assert.equal(await guardWrite(new Request("https://h.example/api/hie/eligibility", { method: "POST" }), never), null);
  assert.equal(await guardWrite(new Request("https://h.example/api/login", { method: "POST" }), async () => "following"), null);
  assert.equal(await guardWrite(new Request("https://h.example/api/records/patients", { method: "POST" }), async () => "offline"), null);
  const sending = await guardWrite(new Request("https://h.example/api/login", { method: "POST" }), async () => "returning");
  assert.equal(sending?.status, 409);
  assert.deepEqual(await sending?.json(), { error: RETURNING_NOTE });
  const online = await guardWrite(new Request("https://h.example/api/users", { method: "POST" }), async () => "offline");
  assert.deepEqual(await online?.json(), { error: ONLINE_ONLY_NOTE });
});

test("the banner shows on the PC only", () => {
  flag();
  assert.equal(renderToStaticMarkup(createElement(PcBanner)), "");
  flag("1");
  assert.match(renderToStaticMarkup(createElement(PcBanner)), /The internet is working\. Use the online hospital system/);
});

const at = (iso: string) => new Date(iso);

test("the delay is 15 minutes by day and 2 hours by night, in Nairobi time", () => {
  assert.equal(nextDelayMs(at("2026-12-28T03:00:00Z")), 15 * 60_000); // 06:00 in Nairobi
  assert.equal(nextDelayMs(at("2026-12-28T18:59:00Z")), 15 * 60_000); // 21:59
  assert.equal(nextDelayMs(at("2026-12-28T19:00:00Z")), 2 * 3_600_000); // 22:00
  assert.equal(nextDelayMs(at("2026-12-28T02:59:00Z")), 2 * 3_600_000); // 05:59
  assert.equal(nextDelayMs(at("2026-12-28T21:00:00Z")), 2 * 3_600_000); // midnight
});

test("the check is due once a night between 02:00 and 05:00 in Nairobi", () => {
  assert.equal(checkDue(at("2026-12-27T23:30:00Z"), null), true); // 02:30
  assert.equal(checkDue(at("2026-12-27T23:30:00Z"), at("2026-12-27T23:00:00Z")), false); // already done tonight
  assert.equal(checkDue(at("2026-12-28T23:30:00Z"), at("2026-12-27T23:30:00Z")), true); // a new night
  assert.equal(checkDue(at("2026-12-28T10:00:00Z"), null), false); // 13:00
  assert.equal(checkDue(at("2026-12-27T23:00:00Z"), null), true); // 02:00 exactly
  assert.equal(checkDue(at("2026-12-28T01:59:00Z"), null), true); // 04:59
  assert.equal(checkDue(at("2026-12-28T02:00:00Z"), null), false); // 05:00 exactly
  assert.equal(checkDue(at("2026-12-27T22:59:00Z"), null), false); // 01:59
  assert.equal(checkDue(at("2026-12-27T23:30:00Z"), at("garbage")), true); // a lastCheck that cannot be read counts as never
});

test("connection strings, passwords and hosts are left out of log lines", () => {
  const url = "postgresql://kh_pc:s3cretpw@ep-cool-123.eu-central-1.aws.neon.tech/kingdom_hospital?sslmode=require";
  const out = redact(`connect ECONNREFUSED ep-cool-123.eu-central-1.aws.neon.tech:5432 for ${url}; password s3cretpw; also postgres://u:p@other.example/db`, [url]);
  assert.doesNotMatch(out, /s3cretpw|neon\.tech|ep-cool|other\.example|kh_pc/);
  assert.match(out, /ECONNREFUSED/);
  assert.ok(redact("x".repeat(500), []).length <= 200);
  assert.equal(redact("permission denied for table patients", ["not a url"]), "permission denied for table patients");
});

test("two addresses for one database are told apart from two databases", () => {
  const a = "postgresql://root@localhost/kh_pc_it?host=/var/run/postgresql";
  assert.equal(sameDatabase(a, a), true);
  assert.equal(sameDatabase(a, "postgresql://other@LOCALHOST:5432/kh_pc_it"), true); // another login, host written in capitals, default port
  assert.equal(sameDatabase(a, "postgresql://root@localhost/kh_cloud_it?host=/var/run/postgresql"), false);
  assert.equal(sameDatabase("postgresql://u:p@ep-a.neon.tech/db", "postgresql://u:p@ep-b.neon.tech/db"), false);
  assert.equal(sameDatabase("postgresql://root@localhost:5433/x", "postgresql://root@localhost/x"), false);
});

test("the cloud login for the PC reads what the PC copies, only that, and cannot change a row", () => {
  const sql = readFileSync("docs/offline/pc-role.sql", "utf8");
  const code = sql.replace(/--.*$/gm, ""); // the statements without their comments
  const reads = [...code.matchAll(/grant select on\s+([^;]+?)\s+to kh_pc;/gi)].flatMap((m) => m[1].split(",").map((t) => t.trim()));
  const wanted = [...COLLECTIONS.map((c) => TABLE[c]), "app_users", "app_config", "duty_people", "duty_devices", "duty_codes", "duty_screens"];
  assert.deepEqual([...reads].sort(), [...wanted].sort());
  assert.match(code, /grant select \(chain_pos, collection, record_id, op\) on audit_changes to kh_pc;/i); // never the old and new values
  assert.match(code, /grant maintain on patients, invoices, cashups to kh_pc;/i);
  assert.match(code, /grant usage, update on patient_mrn_seq, invoice_no_seq, cashup_no_seq to kh_pc;/i);
  assert.doesNotMatch(code, /grant (all|insert|delete|truncate|references|trigger)\b/i);
  assert.doesNotMatch(code, /grant update on (?!patient_mrn_seq|invoice_no_seq|cashup_no_seq)/i);
  for (const left of ["hie_", "password_resets", "email_log", "audit_log", "duty_attempts"]) assert.equal(code.includes(left), false, left);
  assert.match(sql, /^-- /); // the first line says what the file is and that it is run by hand
  assert.match(code, /create role kh_pc login password 'REPLACE-WITH/i);
});
