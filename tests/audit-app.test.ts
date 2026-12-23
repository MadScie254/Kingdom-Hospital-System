import assert from "node:assert/strict";
import { test } from "node:test";
import { cleanWho, ipOf, logEvent, parseAccess } from "../lib/server/audit-events";
import { guard, guardRead, stamped } from "../lib/server/db";

type Q = { text: string; params: unknown[] };
/** A stand-in for the database that records what was sent. What the statements do is checked on PostgreSQL, in audit-db. */
function fake(fail = false) {
  const sent: Q[][] = [], direct: Q[] = [];
  const s = {
    query: (text: string, params: unknown[] = []) => {
      const q: Q = { text, params };
      return { __q: q, then: (ok: (v: unknown) => unknown, no: (e: unknown) => unknown) => { direct.push(q); return (fail ? Promise.reject(new Error("no column detail")) : Promise.resolve(["direct"])).then(ok, no); } };
    },
    transaction: async (list: Array<{ __q: Q }>) => { sent.push(list.map((x) => x.__q)); return list.map((_, i) => [`result ${i}`]); },
  };
  return { s: s as any, sent, direct };
}
const textOf = (q: any): Q => q.__q;
const nurse = { uid: 3, role: "nurse", sv: 2 };

test("the guard for a write says who is writing and takes the trail's lock", () => {
  const q = textOf(guard(fake().s, nurse));
  assert.match(q.text, /set_config\('app\.actor'/);
  assert.match(q.text, /pg_advisory_xact_lock\(hashtext\('kh_audit'\)\)/);
  assert.deepEqual(q.params, [3, "nurse", 2]);
});

test("the guard for a read checks the same person and holds nothing", () => {
  const q = textOf(guardRead(fake().s, nurse));
  assert.doesNotMatch(q.text, /pg_advisory_xact_lock|set_config/);
  assert.match(q.text, /session_version/);
  assert.deepEqual(q.params, [3, "nurse", 2]);
});

test("a write through a stamped connection is sent after saying who it is for, and gives back its own rows", async () => {
  const { s, sent, direct } = fake();
  const rows = await stamped(s, "desk@kh.test").query("update patients set data = data", [1]);
  assert.deepEqual(rows, ["result 1"]);
  assert.equal(sent.length, 1);
  assert.match(sent[0][0].text, /set_config\('app\.actor'/);
  assert.deepEqual(sent[0][0].params, ["desk@kh.test"]);
  assert.deepEqual(sent[0][1], { text: "update patients set data = data", params: [1] });
  assert.equal(direct.length, 0);
});

test("a read through a stamped connection goes straight to the database", async () => {
  const { s, sent, direct } = fake();
  await stamped(s, "desk@kh.test").query("select 1");
  assert.equal(sent.length, 0);
  assert.equal(direct.length, 1);
});

test("inserts, deletes and statements that start with `with` are writes too", async () => {
  const { s, sent } = fake();
  const db = stamped(s, "desk@kh.test");
  for (const text of ["insert into patients values (1)", "  delete from patients", "with c as (insert into x default values) select 1"]) await db.query(text);
  assert.equal(sent.length, 3);
});

test("an event line that cannot be written is reported, never thrown, so a sign-in is not lost to it", async () => {
  const lines: string[] = [];
  const original = console.error;
  console.error = (line: string) => { lines.push(String(line)); };
  try {
    assert.equal(await logEvent(fake(true).s, { actor: "a@kh.test", action: "session.login" }), false);
  } finally {
    console.error = original;
  }
  assert.match(lines.join("\n"), /session\.login.*no column detail/);
});

test("the address comes from Cloudflare, and is empty without it", () => {
  assert.equal(ipOf(new Request("http://x", { headers: { "cf-connecting-ip": "41.90.1.2" } })), "41.90.1.2");
  assert.equal(ipOf(new Request("http://x", { headers: { "x-forwarded-for": "1.2.3.4" } })), "");
});

test("what someone typed as their email is cut short and cleared of control characters before it is kept", () => {
  assert.equal(cleanWho("  A@KH.test\u0000\n "), "a@kh.test");
  assert.equal(cleanWho("x".repeat(500)).length, 200);
  assert.equal(cleanWho("\u0007"), "unknown");
});

test("opening a patient's file is recorded against that patient and the screen it was opened on", () => {
  assert.deepEqual(parseAccess({ what: "patient", patientId: 5, screen: "lab report" }, "lab"), {
    event: { action: "patient.view", collection: "patients", recordId: 5, detail: "lab report" }, patientId: 5, onceInMinutes: 10,
  });
});

test("a download is recorded with the name of the file", () => {
  assert.deepEqual(parseAccess({ what: "export", file: "kingdom-hospital-cash-ups-2026-12-23.xlsx" }, "accounts"), {
    event: { action: "data.export", collection: "session", detail: "kingdom-hospital-cash-ups-2026-12-23.xlsx" }, patientId: null, onceInMinutes: 1,
  });
});

test("someone who cannot see patients cannot write that they opened one", () => {
  assert.throws(() => parseAccess({ what: "patient", patientId: 5, screen: "file" }, "staff"), (e: any) => e.status === 403);
});

test("what the screens would never send is refused", () => {
  const bad = [{}, { what: "other" }, { what: "patient", patientId: 0, screen: "file" }, { what: "patient", patientId: "5", screen: "file" }, { what: "patient", patientId: 5, screen: "elsewhere" },
    { what: "export" }, { what: "export", file: "" }, { what: "export", file: "a\nb.csv" }, { what: "export", file: "x".repeat(200) }];
  for (const body of bad) assert.throws(() => parseAccess(body as any, "admin"), (e: any) => e.status === 400, JSON.stringify(body));
});
