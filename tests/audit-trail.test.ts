import assert from "node:assert/strict";
import { test } from "node:test";
import { ROLES } from "../lib/access";
import { COLLECTIONS } from "../lib/collections";
import { AREAS, AREA_KEYS, AUDIT_ROLES, NOUN, actorLabel, areaOf, auditScope, auditSheets, changeLines, changeTitle, describeAudit, groupByDay, integrityMessage, recordRef, type AuditEntry } from "../lib/audit-trail";
import { buildXlsx } from "../lib/xlsx";

const entry = (o: Partial<AuditEntry> = {}): AuditEntry => ({
  id: 1, at: "2026-12-06T09:15:00", actor: "jane@kingdom.test", actorName: "Jane Wanjiru", actorRole: "reception",
  action: "create", collection: "patients", recordId: "17", ...o,
});

// ---------- who sees what ----------
test("an accountant follows the money: invoices, payments, cash-ups, expenses, prices, pharmacy sales and SHA claims", () => {
  for (const c of ["invoices", "payments", "cashups", "expenses", "services", "pharmacySales", "shaClaims"]) assert.equal(areaOf(c), "money", c);
});

test("patients, wards and clinical records are Patients and care; accounts and email settings are Staff and access", () => {
  for (const c of ["patients", "visits", "appointments", "prescriptions", "labOrders", "admissions", "beds", "dental"]) assert.equal(areaOf(c), "care", c);
  for (const c of ["app_users", "app_config"]) assert.equal(areaOf(c), "access", c);
});

test("a record with no collection, or one the system does not know, falls under Other", () => {
  for (const c of [null, undefined, "", "mystery", "settings", "doctors"]) assert.equal(areaOf(c as any), "other", String(c));
});

test("every area lists only things that exist, and no collection is in two areas", () => {
  // "session" is not a table: sign-ins, sign-outs and downloads are filed under it
  const known = new Set<string>([...COLLECTIONS, "app_users", "app_config", "session"]);
  const seen = new Map<string, string>();
  for (const [area, def] of Object.entries(AREAS)) {
    for (const c of def.collections) {
      assert.ok(known.has(c), `${area} lists ${c}, which is not a collection`);
      assert.equal(seen.get(c), undefined, `${c} is in ${seen.get(c)} and ${area}`);
      seen.set(c, area);
    }
  }
  assert.deepEqual([...AREA_KEYS].sort(), ["access", "care", "money", "other"]);
});

test("the administrator reads the whole trail, accounts read the money entries, and nobody else reads any of it", () => {
  assert.equal(auditScope("admin"), "all");
  assert.equal(auditScope("accounts"), "money");
  for (const r of ["doctor", "nurse", "lab", "pharmacy", "reception", "staff", undefined, "", "root"]) assert.equal(auditScope(r), null, String(r));
});

test("the roles that may open the screen are exactly the roles with a scope", () => {
  assert.deepEqual([...AUDIT_ROLES].sort(), ROLES.filter((r) => auditScope(r)).sort());
});

// ---------- what an entry says ----------
test("every collection has a name a person would say, so a new one cannot show up as a code", () => {
  for (const c of [...COLLECTIONS, "app_users", "app_config"]) assert.ok(NOUN[c], `no name for ${c}`);
});

test("adding, changing and deleting a record say what was done to which kind of record", () => {
  assert.equal(describeAudit(entry({ action: "create", collection: "patients" })), "Added a patient");
  assert.equal(describeAudit(entry({ action: "update", collection: "labOrders" })), "Changed a lab request");
  assert.equal(describeAudit(entry({ action: "delete", collection: "appointments" })), "Deleted an appointment");
  assert.equal(describeAudit(entry({ action: "create", collection: "expenses" })), "Added an expense");
  assert.equal(describeAudit(entry({ action: "create", collection: "shaClaims" })), "Added an SHA claim");
});

test("a record of a kind the system does not name is still described, as a record", () => {
  assert.equal(describeAudit(entry({ action: "create", collection: "mystery" })), "Added a record");
  assert.equal(describeAudit(entry({ action: "update", collection: null })), "Changed a record");
});

test("the billing, cash-up, ward, pharmacy and staff workflows each have a plain sentence", () => {
  const say = (action: string) => describeAudit(entry({ action, collection: null }));
  const cases: Record<string, string> = {
    "invoice.create": "Created an invoice",
    "invoice.update": "Changed an invoice",
    "payment.record": "Recorded a payment",
    "cashup.close": "Closed a cash-up",
    "cashup.approve": "Approved a cash-up",
    "admission.admit": "Admitted a patient to a bed",
    "admission.transfer": "Moved a patient to another bed",
    "admission.discharge": "Discharged a patient",
    "pharmacy.sale": "Made a pharmacy sale",
    "user.create": "Created a staff account",
    "user.approve": "Approved a staff account",
    "user.decline": "Declined a staff account request",
    "user.reset_password": "Sent a new temporary password",
    "user.reset_by_email": "Reset a password with an email link",
    "user.update": "Changed a staff account",
    "user.active": "Changed a staff account",
    "signup.request": "Asked for a staff account",
    "mail.config": "Changed the email settings",
  };
  for (const [action, text] of Object.entries(cases)) assert.equal(say(action), text, action);
});

test("what SHA did and what SHA sent back are told apart", () => {
  const say = (action: string) => describeAudit(entry({ action, collection: "shaClaims" }));
  assert.equal(say("hie.authorize"), "Started an SHA authorisation");
  assert.equal(say("hie.visit.start"), "Started an SHA visit");
  assert.equal(say("hie.emergency.create"), "Opened an SHA emergency claim");
  assert.equal(say("hie.callback.claim"), "SHA sent a status update on a claim");
  assert.equal(say("hie.callback.preauth"), "SHA sent a status update on a pre-authorisation");
  assert.equal(say("hie.callback.authorization"), "SHA sent a status update on an authorisation");
  assert.equal(say("hie.refund.request"), "SHA: refund request");
});

test("an action nobody wrote a sentence for is spelled out rather than hidden", () => {
  assert.equal(describeAudit(entry({ action: "thing.did_stuff", collection: null })), "Thing did stuff");
  assert.equal(describeAudit(entry({ action: "", collection: null })), "Unknown action");
});

// ---------- who did it ----------
test("a person is shown by name with their email and role under it", () => {
  assert.deepEqual(actorLabel(entry()), { name: "Jane Wanjiru", sub: "jane@kingdom.test, Front desk" });
});

test("a person who is no longer on the staff list is shown by their email alone", () => {
  assert.deepEqual(actorLabel(entry({ actorName: null, actorRole: null, actor: "gone@kingdom.test" })), { name: "gone@kingdom.test", sub: "" });
});

test("an update that arrived from SHA is not attributed to a person", () => {
  assert.deepEqual(actorLabel(entry({ actor: "SHA", actorName: null, actorRole: null })), { name: "SHA", sub: "Sent automatically" });
});

test("a role the system does not know does not break the line under the name", () => {
  assert.equal(actorLabel(entry({ actorRole: "wizard" })).sub, "jane@kingdom.test");
});

// ---------- which record ----------
test("an invoice and a cash-up link to their own page", () => {
  assert.deepEqual(recordRef(entry({ action: "payment.record", collection: "invoices", recordId: "INV0012" })), { text: "INV0012", href: "/billing/INV0012" });
  assert.deepEqual(recordRef(entry({ action: "cashup.close", collection: "cashups", recordId: "CU0004" })), { text: "CU0004", href: "/billing/cash-up/CU0004" });
});

test("a patient links to the patient's page", () => {
  assert.deepEqual(recordRef(entry({ action: "update", collection: "patients", recordId: "17" })), { text: "Patient 17", href: "/patients/17" });
});

test("the number kept for a ward move or a pharmacy sale is described for what it is", () => {
  assert.equal(recordRef(entry({ action: "admission.admit", collection: "admissions", recordId: "7" })).text, "Bed 7");
  assert.equal(recordRef(entry({ action: "admission.discharge", collection: "admissions", recordId: "7" })).text, "Admission 7");
  assert.equal(recordRef(entry({ action: "pharmacy.sale", collection: "pharmacySales", recordId: "3" })).text, "3 items");
  assert.equal(recordRef(entry({ action: "pharmacy.sale", collection: "pharmacySales", recordId: "1" })).text, "1 item");
});

test("any other numbered record is named by its kind, and an email or code is shown as it is", () => {
  assert.deepEqual(recordRef(entry({ action: "create", collection: "expenses", recordId: "9" })), { text: "Expense 9", href: null });
  assert.deepEqual(recordRef(entry({ action: "hie.visit.start", collection: "shaClaims", recordId: "12" })), { text: "SHA claim 12", href: null });
  assert.deepEqual(recordRef(entry({ action: "user.update", collection: "app_users", recordId: "5" })), { text: "Account 5", href: null });
  assert.deepEqual(recordRef(entry({ action: "signup.request", collection: "app_users", recordId: "new@kingdom.test" })), { text: "new@kingdom.test", href: null });
});

test("an entry with no record shows nothing, and a page address is never made from text that is not a number or a code", () => {
  assert.deepEqual(recordRef(entry({ recordId: null })), { text: "", href: null });
  assert.equal(recordRef(entry({ collection: "invoices", recordId: "INV1/../../x" })).href, null);
  assert.equal(recordRef(entry({ collection: "cashups", recordId: "CU1/../../x" })).href, null);
  assert.equal(recordRef(entry({ collection: "patients", recordId: "17/../x" })).href, null);
});

// ---------- the list ----------
test("entries are grouped under their day, in the order they came, newest day first", () => {
  const a = entry({ id: 5, at: "2026-12-06T10:00:00" }), b = entry({ id: 4, at: "2026-12-06T08:00:00" }), c = entry({ id: 3, at: "2026-12-05T23:59:59" });
  const days = groupByDay([a, b, c]);
  assert.deepEqual(days.map((d) => d.date), ["2026-12-06", "2026-12-05"]);
  assert.deepEqual(days[0].entries.map((x) => x.id), [5, 4]);
  assert.deepEqual(days[1].entries.map((x) => x.id), [3]);
  assert.deepEqual(groupByDay([]), []);
});

test("a day that comes back after another day is a new group, not a merge", () => {
  const days = groupByDay([entry({ id: 3, at: "2026-12-06T10:00:00" }), entry({ id: 2, at: "2026-12-05T10:00:00" }), entry({ id: 1, at: "2026-12-06T09:00:00" })]);
  assert.deepEqual(days.map((d) => d.date), ["2026-12-06", "2026-12-05", "2026-12-06"]);
});

// ---------- the workbook ----------
test("the workbook has one row per entry with the day, the time, who, what, where and the code behind it", () => {
  const [sheet] = auditSheets(
    [entry({ id: 2, action: "payment.record", collection: "invoices", recordId: "INV0012" }), entry({ id: 1, actor: "SHA", actorName: null, actorRole: null, action: "hie.callback.claim", collection: "shaClaims", recordId: "3", at: "2026-12-05T07:05:09" })],
    { title: "Kingdom Faith Based Hospital", generated: "6 December 2026 at 11:30", note: "All entries from 5 to 6 December 2026." },
  );
  assert.equal(sheet.name, "Audit trail");
  assert.deepEqual(sheet.columns.map((c) => c.header), ["Date", "Time", "Who", "Email", "Role", "What", "Area", "Record", "What changed", "Detail", "Action code"]);
  assert.equal(sheet.rows.length, 2);
  assert.deepEqual(sheet.rows[0], { date: "2026-12-06", time: "09:15", who: "Jane Wanjiru", email: "jane@kingdom.test", role: "Front desk", what: "Recorded a payment", area: "Money", record: "INV0012", changed: "", detail: "", code: "payment.record" });
  assert.deepEqual(sheet.rows[1], { date: "2026-12-05", time: "07:05", who: "SHA", email: "", role: "", what: "SHA sent a status update on a claim", area: "Money", record: "SHA claim 3", changed: "", detail: "", code: "hie.callback.claim" });
  assert.match(sheet.subtitle ?? "", /All entries from 5 to 6 December 2026\./);
  assert.match(sheet.subtitle ?? "", /Prepared 6 December 2026 at 11:30\./);
});

test("the workbook for an empty list is still a workbook", () => {
  const sheets = auditSheets([], { title: "Kingdom Faith Based Hospital", generated: "now", note: "" });
  assert.equal(sheets[0].rows.length, 0);
  assert.ok(buildXlsx(sheets).length > 100);
});

test("text that starts like a formula stays text in the workbook", () => {
  const [sheet] = auditSheets([entry({ actorName: "=HYPERLINK(\"http://x\")", recordId: "=1+1", collection: "mystery" })], { title: "t", generated: "now", note: "" });
  assert.equal(sheet.rows[0].who, "=HYPERLINK(\"http://x\")");
  const xml = new TextDecoder("latin1").decode(buildXlsx([sheet]));
  assert.ok(!xml.includes("<f>"), "a formula was written");
});

test("sign-ins, file opens and downloads are described in words and counted as staff and access, or as care", () => {
  for (const [action, words] of [["session.login", "Signed in"], ["session.logout", "Signed out"], ["session.failed", "Failed to sign in: wrong email or password"], ["patient.view", "Opened a patient's record"], ["data.export", "Downloaded a file"], ["data.read", "Opened the system and loaded its records"], ["user.change_password", "Changed their password"]] as const) {
    assert.equal(describeAudit({ action, collection: "session" }), words);
  }
  assert.equal(areaOf("session"), "access");
  assert.equal(areaOf("patients"), "care");
  assert.equal(recordRef({ action: "session.login", collection: "session", recordId: "4" }).text, "");
});

test("an update is shown field by field, old value and new", () => {
  const lines = changeLines({ collection: "patients", recordId: "5", op: "update", before: { phone: "0700", statusTone: null }, after: { phone: "0711", statusTone: "ok" } });
  assert.deepEqual(lines, [{ field: "Phone", before: "0700", after: "0711" }, { field: "Status tone", before: "empty", after: "ok" }]);
});

test("a new or deleted record lists what it holds, leaving out empty fields", () => {
  assert.deepEqual(changeLines({ collection: "expenses", recordId: "2", op: "create", before: null, after: { item: "Fuel", amount: 0, note: "", tag: null } }), [
    { field: "Item", before: null, after: "Fuel" }, { field: "Amount", before: null, after: "0" },
  ]);
  assert.deepEqual(changeLines({ collection: "expenses", recordId: "2", op: "delete", before: { item: "Fuel" }, after: null }), [{ field: "Item", before: "Fuel", after: null }]);
});

test("lists and very large values are shown without flooding the screen", () => {
  const [items, file] = changeLines({ collection: "invoices", recordId: "1", op: "create", before: null, after: { items: [{ qty: 2 }], file: { omitted: 50002, sha256: "ab" } } });
  assert.equal(items.after, '[{"qty":2}]');
  assert.equal(file.after, "large value, 50002 characters");
  const [long] = changeLines({ collection: "visits", recordId: "1", op: "create", before: null, after: { notes: "n".repeat(900) } });
  assert.equal(long.after!.length, 301);
});

test("the record a change belongs to is named the way the trail names records", () => {
  assert.equal(changeTitle({ collection: "patients", recordId: "5" }), "Patient 5");
  assert.equal(changeTitle({ collection: "app_users", recordId: "2" }), "Staff account 2");
});

test("the workbook says what changed", () => {
  const [sheet] = auditSheets([{ id: 1, at: "2026-12-23T10:00:00", actor: "a@kh.test", actorName: "A", actorRole: "admin", action: "update", collection: "patients", recordId: "5", detail: null,
    changes: [{ collection: "patients", recordId: "5", op: "update", before: { phone: "0700" }, after: { phone: "0711" } }] }], { title: "t", generated: "now", note: "" });
  assert.ok(sheet.columns.some((c) => c.header === "What changed"));
  assert.equal((sheet.rows[0] as any).changed, "Patient 5: Phone 0700 → 0711");
});

test("the answer to the integrity check is said plainly", () => {
  assert.deepEqual(integrityMessage({ entries: { checked: 1234, bad: null }, changes: { checked: 1, bad: null } }), { ok: true, text: "All 1,234 lines and 1 record change still match their seals." });
  const line = integrityMessage({ entries: { checked: 10, bad: 4 }, changes: { checked: 2, bad: null } });
  assert.equal(line.ok, false);
  assert.match(line.text, /line 4 of the trail/);
  assert.match(integrityMessage({ entries: { checked: 10, bad: null }, changes: { checked: 2, bad: 2 } }).text, /record change 2/);
  // a line with no place in the chain is reported as 0
  assert.match(integrityMessage({ entries: { checked: 10, bad: 0 }, changes: { checked: 0, bad: null } }).text, /added without a seal/);
});
