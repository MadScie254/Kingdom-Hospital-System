import assert from "node:assert/strict";
import { test } from "node:test";
import { ageingReport } from "../lib/ageing";
import { ageingSheets, buildReport, reportSheets } from "../lib/reports";
import { buildXlsx, type Sheet } from "../lib/xlsx";

const line = (price: number, qty = 1) => [{ description: "Item", qty, price }];
const d = {
  settings: [{ id: 1, name: "Kingdom Faith Based Hospital" }],
  patients: [
    { id: 1, name: "Wanjiru Njeri", mrn: "KH100124", phone: "+254 721 435 121" },
    { id: 2, name: "Otieno Ouma", mrn: "KH100125", phone: "" },
  ],
  doctors: [{ id: 1, name: "Dr. Amos Kiplagat", specialty: "Internal Medicine" }, { id: 2, name: "Dr. Sarah Mutheu", specialty: "Paediatrics" }],
  invoices: [
    { id: 1, no: "INV0001", patientId: 1, doctorId: 1, date: "2026-11-20", dueDate: "2026-12-04", items: line(2500), discountPct: 10, vatPct: 0, paid: 2250, status: "Paid", source: "OPD" },
    { id: 2, no: "INV0002", patientId: 2, doctorId: 1, date: "2026-11-25", dueDate: "2026-12-09", items: line(1500, 2), discountPct: 0, vatPct: 0, paid: 1000, status: "Partial", source: "Lab" },
    { id: 3, no: "INV0003", patientId: 1, doctorId: 2, date: "2026-10-01", dueDate: "2026-10-15", items: line(8000), discountPct: 0, vatPct: 16, paid: 500, status: "Partial", source: "Inpatient" },
    { id: 4, no: "INV0004", patientId: 2, doctorId: 2, date: "2026-11-28", dueDate: "2026-12-12", items: line(900), discountPct: 0, vatPct: 0, paid: 0, status: "Draft", source: "OPD" },
  ],
  payments: [
    { id: 1, invoiceNo: "INV0001", patientId: 1, date: "2026-11-20", amount: 2250, method: "M Pesa", reference: "SLK1A2B3C4" },
    { id: 2, invoiceNo: "INV0002", patientId: 2, date: "2026-11-26", amount: 1000, method: "Cash", reference: "Counter receipt", receivedById: 7, receivedBy: "Jane Wanjiru" },
    { id: 3, invoiceNo: "INV0003", patientId: 1, date: "2026-10-02", amount: 500, method: "Cash", reference: "Counter receipt" },
  ],
  expenses: [
    { id: 1, date: "2026-11-22", description: "Electricity", category: "Utilities", amount: 18400, method: "Bank transfer" },
    { id: 2, date: "2026-11-30", description: "Lab reagents", category: "Supplies", amount: 21000, method: "Cash" },
    { id: 3, date: "2026-09-01", description: "Old bill", category: "Utilities", amount: 999, method: "Cash" },
  ],
  visits: [{ id: 1, date: "2026-11-20T09:00" }, { id: 2, date: "2026-11-26T10:00" }, { id: 3, date: "2026-10-05T10:00" }],
  labOrders: [{ id: 1, orderedAt: "2026-11-25T09:30" }],
  admissions: [{ id: 1, admittedAt: "2026-11-27T14:00" }],
};
const FROM = "2026-11-15", TO = "2026-11-30";
const opts = { from: FROM, to: TO, rate: 20, asOf: "2026-12-03", generated: "3 Dec 2026 at 14:05" };
const sheet = (list: Sheet[], name: string) => list.find((s) => s.name === name)!;
const money = (rows: Sheet["rows"], key: string) => rows.reduce((a, r) => a + Number(r[key] || 0), 0);

test("the report counts invoices, payments and expenses dated inside the range, and leaves drafts out", () => {
  const r = buildReport(d, FROM, TO);
  assert.deepEqual(r.invs.map((i) => i.no), ["INV0001", "INV0002"]);
  assert.deepEqual([r.billed, r.disc, r.collected, r.expense, r.out], [5250, 250, 3250, 39400, 2000]);
});

test("income by service area, expense categories and payment methods add up to the same totals", () => {
  const r = buildReport(d, FROM, TO);
  assert.deepEqual(r.sources.map((s) => [s.s, s.n, s.gross, s.disc, s.net, s.paid]), [["OPD", 1, 2500, 250, 2250, 2250], ["Lab", 1, 3000, 0, 3000, 1000]]);
  assert.deepEqual(r.cats.map((c) => [c.c, c.n, c.amt]), [["Supplies", 1, 21000], ["Utilities", 1, 18400]], "biggest first");
  assert.deepEqual(r.methods.map((m) => [m.m, m.n, m.amt]), [["M Pesa", 1, 2250], ["Cash", 1, 1000]], "biggest first");
  assert.equal(r.methods.reduce((a, m) => a + m.amt, 0), r.collected);
  assert.deepEqual(r.docs.map((x) => [x.x.name, x.n, x.billed]), [["Dr. Amos Kiplagat", 2, 5250], ["Dr. Sarah Mutheu", 0, 0]], "most billed first");
});

test("each day of the range gets its own line of activity", () => {
  const r = buildReport(d, FROM, TO);
  assert.equal(r.days.length, 16);
  const day = (dt: string) => r.days.find((x) => x.dt === dt)!;
  assert.deepEqual([day("2026-11-20").collected, day("2026-11-20").inv, day("2026-11-20").visits, day("2026-11-20").pays], [2250, 1, 1, 1]);
  assert.deepEqual([day("2026-11-26").collected, day("2026-11-26").visits], [1000, 1]);
  assert.deepEqual([day("2026-11-22").expense, day("2026-11-25").labs, day("2026-11-27").admits], [18400, 1, 1]);
  assert.equal(r.days.reduce((a, x) => a + x.collected, 0), r.collected, "the days add up to the total");
});

test("the screen shows at most 61 days, but a spreadsheet can carry the whole year", () => {
  assert.equal(buildReport(d, "2026-01-01", "2026-12-31").days.length, 61);
  assert.equal(buildReport(d, "2026-01-01", "2026-12-31", 800).days.length, 365);
});

test("the spreadsheet starts with a summary that ties to the report and to the ageing figures", () => {
  const sheets = reportSheets(d, opts);
  assert.deepEqual(sheets.map((s) => s.name), [
    "Summary", "Income by service area", "Expenses by category", "Expenses", "Collections by method", "Payments", "Doctor revenue", "Daily activity", "Ageing by patient", "Ageing by invoice",
  ]);
  const row = (measure: string) => sheet(sheets, "Summary").rows.find((r) => r.measure === measure)!;
  assert.deepEqual([row("Billed").amount, row("Billed").count], [5250, 2]);
  assert.deepEqual([row("Discounts given").amount], [250]);
  assert.deepEqual([row("Collected").amount, row("Collected").count], [3250, 2]);
  assert.deepEqual([row("Expenses").amount, row("Expenses").count], [39400, 2]);
  assert.equal(row("Net cash (collected less expenses)").amount, -36150);
  assert.deepEqual([row("Still unpaid on these invoices").amount, row("Still unpaid on these invoices").count], [2000, 1]);
  const ageing = ageingReport(d.invoices, d.patients, opts.asOf);
  assert.deepEqual([row("Owed today, all invoices").amount, row("Owed today, all invoices").count], [ageing.total, ageing.count]);
  assert.deepEqual([row("Of which past due").amount, row("Of which past due").count], [ageing.overdue, ageing.overdueCount]);
  assert.deepEqual([ageing.total, ageing.overdue], [10780, 8780]);
});

test("every sheet says which hospital and which dates it covers", () => {
  const sheets = reportSheets(d, opts);
  for (const s of sheets) assert.equal(s.title, "Kingdom Faith Based Hospital", s.name);
  assert.equal(sheet(sheets, "Income by service area").subtitle, "Income by service area, 15 Nov 2026 to 30 Nov 2026. Prepared 3 Dec 2026 at 14:05.");
  assert.equal(sheet(sheets, "Ageing by patient").subtitle, "Unpaid invoices by patient, as at 3 Dec 2026. Counted from the due date. Prepared 3 Dec 2026 at 14:05.");
});

test("each table's totals row equals the sum of its rows", () => {
  const sheets = reportSheets(d, opts);
  const checks: [string, string[]][] = [
    ["Income by service area", ["invoices", "gross", "discount", "billed", "paid"]],
    ["Expenses by category", ["entries", "amount"]],
    ["Expenses", ["amount"]],
    ["Collections by method", ["payments", "amount"]],
    ["Payments", ["amount"]],
    ["Doctor revenue", ["invoices", "billed", "commission"]],
    ["Daily activity", ["invoices", "payments", "collected", "expenses", "visits", "labs", "admissions"]],
    ["Ageing by patient", ["invoices", "b0", "b1", "b2", "b3", "b4", "total"]],
    ["Ageing by invoice", ["total", "paid", "balance"]],
  ];
  for (const [name, keys] of checks) {
    const s = sheet(sheets, name);
    assert.ok(s.totals, `${name} has a totals row`);
    for (const k of keys) assert.equal(Math.round(Number(s.totals![k]) * 100), Math.round(money(s.rows, k) * 100), `${name}: ${k}`);
  }
});

test("the spreadsheet's totals match the report the screen shows", () => {
  const r = buildReport(d, FROM, TO);
  const sheets = reportSheets(d, opts);
  assert.equal(sheet(sheets, "Income by service area").totals!.billed, r.billed);
  assert.equal(sheet(sheets, "Income by service area").totals!.paid, r.sources.reduce((a, s) => a + s.paid, 0));
  assert.equal(sheet(sheets, "Income by service area").columns.find((c) => c.key === "paid")!.header, "Paid so far", "it is what has been paid on these invoices, not the cash received in the period");
  assert.equal(sheet(sheets, "Payments").totals!.amount, r.collected, "every payment in the range is listed");
  assert.equal(sheet(sheets, "Expenses").totals!.amount, r.expense);
  assert.equal(sheet(sheets, "Collections by method").totals!.amount, r.collected);
});

test("payments are listed one by one, oldest first, with the patient and the reference to check against a statement", () => {
  const rows = sheet(reportSheets(d, opts), "Payments").rows;
  assert.deepEqual(rows.map((r) => r.date), ["2026-11-20", "2026-11-26"]);
  assert.deepEqual(rows[0], { date: "2026-11-20", invoice: "INV0001", patient: "Wanjiru Njeri", method: "M Pesa", reference: "SLK1A2B3C4", receivedBy: "", amount: 2250 });
});

test("a payment taken at the desk names the cashier who took it, and one from before cash-ups names nobody", () => {
  const payments = sheet(reportSheets(d, opts), "Payments");
  assert.deepEqual(payments.columns.map((c) => c.key), ["date", "invoice", "patient", "method", "reference", "receivedBy", "amount"]);
  assert.equal(payments.columns.find((c) => c.key === "receivedBy")!.header, "Received by");
  assert.deepEqual(payments.rows.map((r) => r.receivedBy), ["", "Jane Wanjiru"]);
});

test("commission is worked out at the rate on the screen", () => {
  const rows = sheet(reportSheets(d, { ...opts, rate: 20 }), "Doctor revenue").rows;
  assert.deepEqual([rows[0].doctor, rows[0].billed, rows[0].commission], ["Dr. Amos Kiplagat", 5250, 1050]);
  assert.match(sheet(reportSheets(d, { ...opts, rate: 12.5 }), "Doctor revenue").columns.find((c) => c.key === "commission")!.header, /12\.5%/);
});

test("the daily sheet carries every day of a long range, not the screen's first 61", () => {
  const sheets = reportSheets(d, { ...opts, from: "2026-01-01", to: "2026-12-31" });
  assert.equal(sheet(sheets, "Daily activity").rows.length, 365);
});

test("columns a role is not allowed to read are left out of the daily sheet, not shown as zeros", () => {
  const s = sheet(reportSheets(d, { ...opts, clinical: { visits: false, labs: false, admissions: true } }), "Daily activity");
  assert.deepEqual(s.columns.map((c) => c.key), ["date", "invoices", "payments", "collected", "expenses", "admissions"]);
  assert.equal(s.totals!.visits, undefined);
  assert.equal(s.totals!.admissions, 1);
  const all = sheet(reportSheets(d, opts), "Daily activity");
  assert.deepEqual(all.columns.map((c) => c.key), ["date", "invoices", "payments", "collected", "expenses", "visits", "labs", "admissions"], "everything by default");
});

test("the ageing sheets match the ageing report, oldest debt first", () => {
  const a = ageingReport(d.invoices, d.patients, opts.asOf);
  const sheets = ageingSheets(d, opts);
  assert.deepEqual(sheets.map((s) => s.name), ["Ageing by patient", "Ageing by invoice"]);
  const byPatient = sheet(sheets, "Ageing by patient");
  assert.deepEqual(byPatient.rows.map((r) => [r.patient, r.total]), a.patients.map((p) => [p.patient, p.balance]));
  assert.deepEqual(byPatient.rows[0].b3, undefined, "an empty band is left empty, not zero");
  assert.deepEqual(byPatient.columns.map((c) => c.header).slice(4, 9), ["Not yet due", "1 to 30 days", "31 to 60 days", "61 to 90 days", "Over 90 days"]);
  const byInvoice = sheet(sheets, "Ageing by invoice");
  assert.deepEqual(byInvoice.rows.map((r) => r.no), ["INV0003", "INV0002"]);
  assert.deepEqual([byInvoice.rows[0].days, byInvoice.rows[0].band, byInvoice.rows[0].balance], [49, "31 to 60 days", 8780]);
  assert.equal(byInvoice.rows[1].days, 0, "not yet due shows 0, not a negative number");
  assert.equal(byInvoice.rows[1].band, "Not yet due");
});

test("the whole workbook builds into a file", () => {
  const bytes = buildXlsx(reportSheets(d, opts));
  assert.ok(bytes.length > 3000);
  assert.deepEqual([...bytes.subarray(0, 2)], [0x50, 0x4b]);
});

test("a patient record that is missing does not drop the payment", () => {
  const rows = sheet(reportSheets({ ...d, patients: [] }, opts), "Payments").rows;
  assert.equal(rows.length, 2);
  assert.equal(rows[0].patient, "Unknown patient");
});
