import assert from "node:assert/strict";
import { test } from "node:test";
import { AGEING_BUCKETS, ageingReport, bucketFor } from "../lib/ageing";
import { invoiceTotals } from "../lib/billing";

const AS_OF = "2026-12-03";
const patients = [
  { id: 1, name: "Wanjiru Njeri", mrn: "KH100124", phone: "+254 721 435 121" },
  { id: 2, name: "Otieno Ouma", mrn: "KH100125", phone: "+254 722 000 111" },
];
let seq = 0;
/** An unpaid invoice of KES 1,000 due on the given day, with anything overridden. */
const inv = (o: Record<string, any> = {}) => ({
  id: ++seq, no: `INV${String(seq).padStart(4, "0")}`, patientId: 1, date: "2026-11-01", dueDate: "2026-11-15",
  items: [{ description: "Consultation", qty: 1, price: 1000 }], discountPct: 0, vatPct: 0, paid: 0, status: "Due", ...o,
});

test("a day past due falls in the right band, and due today is not late", () => {
  const band = (days: number) => bucketFor(days);
  assert.deepEqual([-5, 0].map(band), [0, 0]);
  assert.deepEqual([1, 30].map(band), [1, 1]);
  assert.deepEqual([31, 60].map(band), [2, 2]);
  assert.deepEqual([61, 90].map(band), [3, 3]);
  assert.deepEqual([91, 400].map(band), [4, 4]);
  assert.equal(AGEING_BUCKETS.length, 5);
});

test("each invoice is aged by the days since its due date", () => {
  const list = [
    inv({ dueDate: "2026-12-10" }), inv({ dueDate: "2026-12-03" }), inv({ dueDate: "2026-12-02" }),
    inv({ dueDate: "2026-11-02" }), inv({ dueDate: "2026-09-03" }),
  ];
  const r = ageingReport(list, patients, AS_OF);
  const byDue = Object.fromEntries(r.invoices.map((i) => [i.dueDate, [i.daysPastDue, i.bucket]]));
  assert.deepEqual(byDue, {
    "2026-12-10": [-7, 0], "2026-12-03": [0, 0], "2026-12-02": [1, 1], "2026-11-02": [31, 2], "2026-09-03": [91, 4],
  });
  assert.deepEqual(r.buckets, [2000, 1000, 1000, 0, 1000]);
  assert.deepEqual(r.counts, [2, 1, 1, 0, 1]);
});

test("only unpaid invoices that are not drafts are listed, and the balance includes discount and VAT", () => {
  const list = [
    inv({ no: "INV-PAID", status: "Paid", paid: 1000 }),
    inv({ no: "INV-DRAFT", status: "Draft" }),
    inv({ no: "INV-PART", status: "Partial", paid: 400 }),
    inv({ no: "INV-TAX", items: [{ description: "Theatre", qty: 1, price: 1000 }], discountPct: 10, vatPct: 16 }),
  ];
  const r = ageingReport(list, patients, AS_OF);
  assert.deepEqual(r.invoices.map((i) => i.no).sort(), ["INV-PART", "INV-TAX"]);
  const part = r.invoices.find((i) => i.no === "INV-PART")!;
  assert.deepEqual([part.total, part.paid, part.balance], [1000, 400, 600]);
  const tax = r.invoices.find((i) => i.no === "INV-TAX")!;
  assert.equal(tax.total, 1044, "1,000 less 10% is 900, plus 16% VAT is 1,044");
  assert.equal(tax.balance, 1044);
});

test("the total owed matches the dashboard figure, and past due matches the billing screen", () => {
  const list = [
    inv({ dueDate: "2026-12-20" }), inv({ dueDate: "2026-11-20", status: "Partial", paid: 250 }), inv({ dueDate: "2026-08-01" }),
    inv({ status: "Paid", paid: 1000 }), inv({ status: "Draft" }),
  ];
  const r = ageingReport(list, patients, AS_OF);
  // The dashboard: every invoice that is not a draft, total less paid.
  const outstanding = list.filter((i) => i.status !== "Draft").reduce((a, i) => a + invoiceTotals(i).total - i.paid, 0);
  assert.equal(r.total, outstanding);
  assert.equal(r.buckets.reduce((a, n) => a + n, 0), r.total, "the five bands add up to the total");
  // The billing screen: not Paid, not Draft, due date before today.
  const late = list.filter((i) => i.status !== "Paid" && i.status !== "Draft" && i.dueDate < AS_OF);
  assert.equal(r.overdueCount, late.length);
  assert.equal(r.overdue, late.reduce((a, i) => a + invoiceTotals(i).total - i.paid, 0));
  assert.equal(r.count, 3);
});

test("a patient with several invoices is one row, the biggest debt first, with the oldest age", () => {
  const list = [
    inv({ patientId: 1, dueDate: "2026-12-20" }), inv({ patientId: 1, dueDate: "2026-10-01" }),
    inv({ patientId: 2, items: [{ description: "Surgery", qty: 1, price: 5000 }], dueDate: "2026-11-25" }),
  ];
  const r = ageingReport(list, patients, AS_OF);
  assert.deepEqual(r.patients.map((p) => p.patient), ["Otieno Ouma", "Wanjiru Njeri"], "5,000 owed comes before 2,000");
  const wanjiru = r.patients[1];
  assert.deepEqual([wanjiru.invoices, wanjiru.balance, wanjiru.oldestDaysPastDue], [2, 2000, 63]);
  assert.deepEqual(wanjiru.buckets, [1000, 0, 0, 1000, 0]);
  assert.deepEqual([wanjiru.mrn, wanjiru.phone], ["KH100124", "+254 721 435 121"]);
  assert.equal(r.patients[0].oldestDaysPastDue, 8);
});

test("a patient who owes nothing yet shows no age, not a negative one", () => {
  const r = ageingReport([inv({ dueDate: "2026-12-20" })], patients, AS_OF);
  assert.equal(r.patients[0].oldestDaysPastDue, 0);
  assert.equal(r.overdue, 0);
});

test("the invoice list puts the oldest debt first", () => {
  const list = [inv({ dueDate: "2026-12-01" }), inv({ dueDate: "2026-09-01" }), inv({ dueDate: "2026-11-01" })];
  const r = ageingReport(list, patients, AS_OF);
  assert.deepEqual(r.invoices.map((i) => i.dueDate), ["2026-09-01", "2026-11-01", "2026-12-01"]);
});

test("money is never dropped: a missing patient or due date is still counted", () => {
  const r = ageingReport([inv({ patientId: 99, dueDate: undefined, date: "2026-10-04" })], patients, AS_OF);
  assert.equal(r.total, 1000);
  assert.equal(r.patients[0].patient, "Unknown patient");
  assert.equal(r.invoices[0].daysPastDue, 60, "no due date: the issue date is used");
});

test("amounts are rounded to cents so floating point noise never reaches a cell", () => {
  const r = ageingReport([inv({ items: [{ description: "Swab", qty: 3, price: 0.1 }] })], patients, AS_OF);
  assert.equal(r.invoices[0].balance, 0.3);
  assert.equal(r.total, 0.3);
});

test("nothing owed gives an empty report with zero totals", () => {
  const r = ageingReport([], patients, AS_OF);
  assert.deepEqual([r.total, r.count, r.overdue, r.overdueCount, r.invoices.length, r.patients.length], [0, 0, 0, 0, 0, 0]);
  assert.deepEqual(r.buckets, [0, 0, 0, 0, 0]);
  assert.equal(r.asOf, AS_OF);
});
