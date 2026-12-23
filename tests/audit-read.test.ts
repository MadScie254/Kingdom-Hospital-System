import assert from "node:assert/strict";
import { test } from "node:test";
import { AREAS } from "../lib/audit-trail";
import { auditSql, parseAuditQuery, readAudit, readIntegrity } from "../lib/server/audit-read";
import { HttpError } from "../lib/server/http";

const P = (s = "") => new URLSearchParams(s);
const refused = (status: number, message?: RegExp) => (e: unknown) => {
  assert.ok(e instanceof HttpError, String(e));
  assert.equal(e.status, status, e.message);
  if (message) assert.match(e.message, message);
  return true;
};

type Q = { text: string; params: unknown[] };
/** A stand-in for the database that records what was asked. What the SQL does is checked on a real PostgreSQL, not here. */
function fake(tx: any[][] = []) {
  const reads: Q[] = [], sent: Q[][] = [];
  const s = {
    query: (text: string, params: unknown[] = []) => { const q: Q = { text, params }; reads.push(q); return Object.assign(Promise.resolve([]), { __q: q }); },
    transaction: async (list: Array<{ __q: Q }>) => { sent.push(list.map((x) => x.__q)); return tx; },
  };
  return { s: s as any, reads, sent };
}
const admin = { uid: 1, email: "admin@kingdom.test", name: "Admin", role: "admin", exp: 0, sv: 0 } as any;
const peter = { uid: 8, email: "peter@kingdom.test", name: "Peter Otieno", role: "accounts", exp: 0, sv: 3 } as any;
const jane = { uid: 7, email: "jane@kingdom.test", name: "Jane Wanjiru", role: "reception", exp: 0, sv: 0 } as any;
const row = (id: number | string, o: Record<string, unknown> = {}) => ({ id, at: "2026-12-06T09:15:00", actor: "jane@kingdom.test", actorName: "Jane Wanjiru", actorRole: "reception", action: "payment.record", collection: "invoices", recordId: "INV0012", ...o });

// ---------- who may ask ----------
test("only the administrator and accounts may ask for the trail", () => {
  assert.equal(parseAuditQuery(P(), "admin").scope, "all");
  assert.equal(parseAuditQuery(P(), "accounts").scope, "money");
  for (const role of ["doctor", "nurse", "lab", "pharmacy", "reception", "staff", "", "root"]) assert.throws(() => parseAuditQuery(P(), role), refused(403), role);
});

test("a role that may not read it is turned away before the database is asked anything", async () => {
  const { s, reads, sent } = fake();
  await assert.rejects(readAudit(s, jane, P()), refused(403));
  assert.equal(reads.length + sent.length, 0);
});

test("accounts see the money entries whatever area they ask for", () => {
  for (const area of ["", "access", "care", "other", "money"]) assert.equal(parseAuditQuery(P(area ? `area=${area}` : ""), "accounts").area, "money", area);
  const { rows } = auditSql(parseAuditQuery(P("area=access"), "accounts"));
  assert.deepEqual(rows.params[0], [...AREAS.money.collections]);
  assert.ok(!JSON.stringify(rows.params).includes("app_users"));
});

// ---------- what was asked ----------
test("with nothing asked for, it is the newest hundred, for everyone", () => {
  assert.deepEqual(parseAuditQuery(P(), "admin"), { scope: "all", from: null, to: null, area: null, q: "", who: "", before: null, limit: 100 });
});

test("the page size is kept between one and five hundred, and a size that is not a number is refused", () => {
  assert.equal(parseAuditQuery(P("limit=5000"), "admin").limit, 500);
  assert.equal(parseAuditQuery(P("limit=0"), "admin").limit, 1);
  assert.equal(parseAuditQuery(P("limit=25"), "admin").limit, 25);
  for (const bad of ["abc", "1.5", "1e3", " "]) assert.throws(() => parseAuditQuery(P(`limit=${bad}`), "admin"), refused(400), bad);
});

test("dates must be real days, and the start may not be after the end", () => {
  assert.deepEqual([parseAuditQuery(P("from=2026-12-01&to=2026-12-06"), "admin").from, parseAuditQuery(P("from=2026-12-01&to=2026-12-06"), "admin").to], ["2026-12-01", "2026-12-06"]);
  assert.equal(parseAuditQuery(P("from=2026-12-06&to=2026-12-06"), "admin").to, "2026-12-06");
  assert.equal(parseAuditQuery(P("from=2028-02-29"), "admin").from, "2028-02-29");
  for (const bad of ["2026-13-01", "2026-02-30", "2026-12-6", "yesterday", "2026-12-06T10:00", "0000-00-00", "0050-01-01"]) assert.throws(() => parseAuditQuery(P(`from=${bad}`), "admin"), refused(400, /date/i), bad);
  assert.throws(() => parseAuditQuery(P("from=2026-12-07&to=2026-12-06"), "admin"), refused(400, /after/));
});

test("the place to continue from is a whole number above zero", () => {
  assert.equal(parseAuditQuery(P("before=123"), "admin").before, 123);
  for (const bad of ["0", "-1", "abc", "1.5", "9007199254740993"]) assert.throws(() => parseAuditQuery(P(`before=${bad}`), "admin"), refused(400), bad);
});

test("an area that does not exist is refused, and each real one is accepted", () => {
  for (const a of ["money", "care", "access", "other"]) assert.equal(parseAuditQuery(P(`area=${a}`), "admin").area, a);
  assert.throws(() => parseAuditQuery(P("area=everything"), "admin"), refused(400, /area/i));
});

test("the search text is trimmed, cleaned of control characters and kept to eighty characters", () => {
  assert.equal(parseAuditQuery(P("q=%20%20jane%20"), "admin").q, "jane");
  assert.equal(parseAuditQuery(P("q=a%00b%07c%0Ad"), "admin").q, "abcd");
  assert.equal(parseAuditQuery(P(`q=${"x".repeat(200)}`), "admin").q.length, 80);
  assert.equal(parseAuditQuery(P("q=%20%20"), "admin").q, "");
  assert.equal(parseAuditQuery(P(`who=${"y".repeat(300)}`), "admin").who.length, 120);
});

// ---------- the SQL ----------
test("what a person typed never becomes part of the SQL, and the wildcards in it are made plain", () => {
  const evil = `x'; drop table audit_log; --`;
  const { rows, count } = auditSql(parseAuditQuery(P(`q=${encodeURIComponent(evil)}&who=${encodeURIComponent("a@b'--")}`), "admin"));
  for (const q of [rows, count]) {
    assert.doesNotMatch(q.text, /drop table|a@b|'--/);
    assert.ok(q.params.includes("%x'; drop table audit\\_log; --%"), JSON.stringify(q.params)); // the underscore is a wildcard to LIKE, so it is made plain too
    assert.ok(q.params.includes("a@b'--"));
  }
  const wild = auditSql(parseAuditQuery(P(`q=${encodeURIComponent("50%_off\\")}`), "admin")).rows;
  assert.ok(wild.params.includes("%50\\%\\_off\\\\%"), JSON.stringify(wild.params));
});

test("a person's email is matched whatever the capitals", () => {
  const { rows, count } = auditSql(parseAuditQuery(P("who=Jane%40Kingdom.test"), "admin"));
  for (const q of [rows, count]) {
    assert.match(q.text, /lower\(a\.actor\) = lower\(\$\d+::text\)/);
    assert.ok(q.params.includes("Jane@Kingdom.test"));
  }
});

test("the search looks in the name, the email, the action, the kind of record and the record number", () => {
  const { text } = auditSql(parseAuditQuery(P("q=jane"), "admin")).rows;
  for (const col of ["a.actor ilike", "a.action ilike", "a.collection", "a.record_id", "u.name"]) assert.ok(text.includes(col), col);
});

test("a day is a Nairobi day, from its first moment to the moment before the next day begins", () => {
  const { text, params } = auditSql(parseAuditQuery(P("from=2026-12-05&to=2026-12-06"), "admin")).rows;
  assert.match(text, /a\.at >= \(\$\d+::date\)::timestamp at time zone 'Africa\/Nairobi'/);
  assert.match(text, /a\.at < \(\(\$\d+::date \+ 1\)::timestamp at time zone 'Africa\/Nairobi'\)/);
  assert.ok(params.includes("2026-12-05") && params.includes("2026-12-06"));
});

test("the other area is everything the three named areas do not list, including entries with no kind of record", () => {
  const { text, params } = auditSql(parseAuditQuery(P("area=other"), "admin")).rows;
  assert.match(text, /a\.collection is null or a\.collection <> all\(\$\d+::text\[\]\)/);
  const listed = Object.values(AREAS).flatMap((a) => [...a.collections]);
  assert.deepEqual(params[0], listed);
});

test("newest first, continuing below the last entry seen, with one more than the page so the end can be told", () => {
  const { rows, count } = auditSql(parseAuditQuery(P("before=500&limit=20"), "admin"));
  assert.match(rows.text, /a\.id < \$\d+/);
  assert.match(rows.text, /order by a\.id desc/);
  assert.equal(rows.params[rows.params.length - 1], 21);
  assert.ok(rows.params.includes(500));
  assert.doesNotMatch(count.text, /a\.id <|limit|order by/);
  assert.ok(!count.params.includes(500) && !count.params.includes(21));
});

test("every placeholder has a value, in the same order they are numbered", () => {
  const { rows, count } = auditSql(parseAuditQuery(P("area=care&from=2026-12-01&to=2026-12-06&who=jane%40kingdom.test&q=pat&before=90&limit=10"), "admin"));
  for (const q of [rows, count]) {
    const used = [...q.text.matchAll(/\$(\d+)/g)].map((m) => Number(m[1]));
    assert.equal(Math.max(...used), q.params.length);
    assert.deepEqual([...new Set(used)].sort((a, b) => a - b), q.params.map((_, i) => i + 1));
  }
});

// ---------- the answer ----------
test("the check on the person, the page and the count go to the database as one guarded transaction", async () => {
  const { s, sent } = fake([[{ ok: 1 }], [], [{ n: 0 }]]);
  await readAudit(s, peter, P());
  assert.equal(sent.length, 1);
  assert.equal(sent[0].length, 3);
  assert.match(sent[0][0].text, /app_users/);
  assert.deepEqual(sent[0][0].params, [8, "accounts", 3]);
  assert.match(sent[0][1].text, /from audit_log a/);
  assert.match(sent[0][2].text, /count\(\*\)/);
});

test("a short page is the whole of what is left: there is nowhere further to continue", async () => {
  const { s } = fake([[{ ok: 1 }], [row(7), row(6)], [{ n: 2 }]]);
  const out = await readAudit(s, admin, P("limit=5"));
  assert.deepEqual(out.entries.map((e) => e.id), [7, 6]);
  assert.equal(out.total, 2);
  assert.equal(out.nextBefore, null);
});

test("a full page says where to continue, and the extra entry fetched to find that out is not shown", async () => {
  const { s } = fake([[{ ok: 1 }], [row(9), row(8), row(7)], [{ n: 40 }]]);
  const out = await readAudit(s, admin, P("limit=2"));
  assert.deepEqual(out.entries.map((e) => e.id), [9, 8]);
  assert.equal(out.nextBefore, 8);
  assert.equal(out.total, 40);
});

test("a page that is exactly full, with nothing after it, is the last page", async () => {
  const { s } = fake([[{ ok: 1 }], [row(9), row(8)], [{ n: 2 }]]);
  const out = await readAudit(s, admin, P("limit=2"));
  assert.deepEqual(out.entries.map((e) => e.id), [9, 8]);
  assert.equal(out.nextBefore, null);
});

test("a value left empty means it was not asked for", () => {
  assert.deepEqual(parseAuditQuery(P("from=&to=&area=&before=&limit=&q=&who="), "admin"), { scope: "all", from: null, to: null, area: null, q: "", who: "", before: null, limit: 100 });
});

test("a number the database sends as text is made a number, and a missing detail is null", async () => {
  const { s } = fake([[{ ok: 1 }], [row("42", { actorName: undefined, actorRole: undefined, collection: undefined, recordId: undefined })], [{ n: "1" }]]);
  const out = await readAudit(s, admin, P());
  assert.deepEqual(out.entries[0], { id: 42, at: "2026-12-06T09:15:00", actor: "jane@kingdom.test", actorName: null, actorRole: null, action: "payment.record", collection: null, recordId: null, detail: null, changes: [] });
  assert.equal(out.total, 1);
});

// ---------- what changed ----------
test("each entry comes with the records changed in the same step; accounts get only the money ones", () => {
  const all = auditSql(parseAuditQuery(P(), "admin")).rows;
  assert.match(all.text, /from audit_changes c where c\.tx = a\.tx and c\.at = a\.at/);
  assert.doesNotMatch(all.text, /c\.collection = any/);
  const money = auditSql(parseAuditQuery(P(), "accounts")).rows;
  assert.match(money.text, /c\.collection = any\(\$\d+::text\[\]\)/);
  assert.ok(money.params.some((v) => JSON.stringify(v) === JSON.stringify(AREAS.money.collections)));
});

test("an entry carries its detail and its changes to the screen", async () => {
  const changes = [{ collection: "patients", recordId: "5", op: "update", before: { phone: "0700" }, after: { phone: "0711" } }];
  const { s } = fake([[{ ok: 1 }], [row(2, { detail: "from 41.90.1.2", changes }), row(1, { detail: null, changes: [] })], [{ n: 2 }]]);
  const out = await readAudit(s, admin, P());
  assert.equal(out.entries[0].detail, "from 41.90.1.2");
  assert.deepEqual(out.entries[0].changes, changes);
  assert.equal(out.entries[1].detail, null);
  assert.deepEqual(out.entries[1].changes, []);
});

test("the search also looks in the detail, so an address or a file name can be found", () => {
  assert.match(auditSql(parseAuditQuery(P("q=41.90"), "admin")).rows.text, /a\.detail ilike/);
});

test("only an administrator can ask whether the trail is intact, and gets the answer for both lists", async () => {
  const { s, sent } = fake([[{ ok: 1 }], [{ checked: 12, bad: null }], [{ checked: 7, bad: "5" }]]);
  await assert.rejects(readIntegrity(s, peter), refused(403));
  assert.deepEqual(await readIntegrity(s, admin), { entries: { checked: 12, bad: null }, changes: { checked: 7, bad: 5 } });
  assert.match(sent[0][0].text, /app_users/);
  assert.match(sent[0][1].text, /audit_log_hash/);
  assert.match(sent[0][2].text, /audit_changes_hash/);
});
