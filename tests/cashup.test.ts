import assert from "node:assert/strict";
import { test } from "node:test";
import { canApprove, cashupPayments, cashupSheets, methodTotals, openTakings, parseCounted, pendingByCashier, variance } from "../lib/cashup";
import { buildXlsx } from "../lib/xlsx";

let seq = 0;
/** A cash payment of KES 1,000 taken by cashier 7 on 3 December and not yet in a cash-up, with anything overridden. */
const pay = (o: Record<string, any> = {}) => ({
  id: ++seq, invoiceNo: `INV${String(seq).padStart(4, "0")}`, patientId: 1, date: "2026-12-03", amount: 1000, method: "Cash",
  reference: "Counter receipt", receivedById: 7, receivedBy: "Jane Wanjiru", ...o,
});

test("open takings are the cashier's own payments that are not in a cash-up yet", () => {
  const list = [
    pay(), pay({ amount: 250 }),
    pay({ receivedById: 8, receivedBy: "Peter Otieno" }), // someone else's till
    pay({ cashupId: 3 }), // already closed in an earlier cash-up
    pay({ receivedById: undefined, receivedBy: undefined }), // taken before cash-ups existed, so it belongs to nobody
  ];
  const t = openTakings(list, 7);
  assert.deepEqual(t.payments.map((p) => p.id), [list[0].id, list[1].id]);
  assert.equal(t.count, 2);
  assert.equal(t.total, 1250);
});

test("a closed cash-up's payments are added up by method the same way, cash first, whoever took them", () => {
  const list = [
    pay({ amount: 300, method: "M Pesa" }), pay({ amount: 1000, method: " cash " }), pay({ amount: 50, method: "" }),
    pay({ amount: 700, method: "CASH", receivedById: 8, cashupId: 4 }),
  ];
  assert.deepEqual(methodTotals(list), [
    { method: "Cash", count: 2, amount: 1700 },
    { method: "M Pesa", count: 1, amount: 300 },
    { method: "Other", count: 1, amount: 50 },
  ]);
  assert.deepEqual(methodTotals([]), []);
});

test("cash is what should be in the drawer, and every other method is its own line", () => {
  const t = openTakings([
    pay({ amount: 1000 }), pay({ amount: 500, method: "M Pesa" }), pay({ amount: 200 }), pay({ amount: 300, method: "SHA" }), pay({ amount: 100, method: "M Pesa" }),
  ], 7);
  assert.equal(t.cash, 1200);
  assert.equal(t.other, 900);
  assert.equal(t.total, 2100);
  assert.deepEqual(t.methods, [
    { method: "Cash", count: 2, amount: 1200 },
    { method: "M Pesa", count: 2, amount: 600 },
    { method: "SHA", count: 1, amount: 300 },
  ]);
});

test("cash is matched without regard to case or spaces, and a method with no name is Other", () => {
  const t = openTakings([pay({ amount: 100, method: " cash " }), pay({ amount: 50, method: "" }), pay({ amount: 70, method: undefined })], 7);
  assert.equal(t.cash, 100);
  assert.deepEqual(t.methods, [{ method: "Cash", count: 1, amount: 100 }, { method: "Other", count: 2, amount: 120 }]);
});

test("amounts are added in whole cents, so the drawer figure never drifts", () => {
  const t = openTakings([pay({ amount: 0.1 }), pay({ amount: 0.2 }), pay({ amount: 33.33 }), pay({ amount: 66.67 })], 7);
  assert.equal(t.cash, 100.3);
  assert.equal(t.total, 100.3);
});

test("the oldest open payment says how long the takings have been waiting", () => {
  const t = openTakings([pay({ date: "2026-12-04" }), pay({ date: "2026-12-01" }), pay({ date: "2026-12-03" })], 7);
  assert.equal(t.oldest, "2026-12-01");
  assert.equal(openTakings([], 7).oldest, "");
  assert.deepEqual(openTakings([], 7).methods, []);
  assert.equal(openTakings([], 7).count, 0);
});

test("the drawer balances when the count equals the cash expected, whatever the float error", () => {
  const ok = variance(0.1 + 0.2, 0.3);
  assert.deepEqual([ok.state, ok.amount, ok.label, ok.needsNote], ["balanced", 0, "Balanced", false]);
  assert.equal(variance(41500, 41500).state, "balanced");
});

test("a count below the cash expected is short, a count above is over, and both need a note", () => {
  const short = variance(41500, 41000);
  assert.deepEqual([short.state, short.amount, short.label, short.needsNote], ["short", -500, "Short by KES 500.00", true]);
  const over = variance(41500, 41700.5);
  assert.deepEqual([over.state, over.amount, over.label, over.needsNote], ["over", 200.5, "Over by KES 200.50", true]);
  assert.equal(variance(0, 0.01).needsNote, true); // a single cent still has to be explained
});

test("the cash counted must be a plain amount of money, zero allowed", () => {
  for (const [raw, want] of [["41500", 41500], ["41,500.50", 41500.5], ["1,234,567.89", 1234567.89], [" 0 ", 0], [250, 250], ["0.5", 0.5], ["12.30", 12.3], ["100000000", 100000000]] as const) {
    assert.equal(parseCounted(raw), want, String(raw));
  }
  for (const raw of ["", "  ", "abc", "-5", "1e3", "12.345", "1,2,3x", "4,15,00", "1,23", ",500", "500,", "5.", ".5", "100000000.01", "9".repeat(30), null, undefined, NaN, Infinity, -1, {}, [] as unknown]) {
    assert.equal(parseCounted(raw), null, String(raw));
  }
});

test("the supervisor sees each cashier's open takings, the one waiting longest first", () => {
  const list = [
    pay({ date: "2026-12-03", amount: 1000 }),
    pay({ date: "2026-12-04", amount: 500, method: "M Pesa" }),
    pay({ receivedById: 8, receivedBy: "Peter Otieno", date: "2026-12-01", amount: 700 }),
    pay({ receivedById: 9, receivedBy: "Mary Achieng", date: "2026-12-04", amount: 900, cashupId: 1 }), // closed, so nothing waiting
    pay({ receivedById: undefined, receivedBy: undefined, date: "2026-11-01" }), // belongs to nobody
  ];
  const r = pendingByCashier(list, "2026-12-04");
  assert.deepEqual(r.map((c) => [c.cashierId, c.cashier, c.count, c.cash, c.other, c.total, c.oldest, c.daysOpen]), [
    [8, "Peter Otieno", 1, 700, 0, 700, "2026-12-01", 3],
    [7, "Jane Wanjiru", 2, 1000, 500, 1500, "2026-12-03", 1],
  ]);
  assert.deepEqual(pendingByCashier([], "2026-12-04"), []);
});

test("takings from today count zero days, and a clock set before the payment never goes negative", () => {
  assert.equal(pendingByCashier([pay({ date: "2026-12-04" })], "2026-12-04")[0].daysOpen, 0);
  assert.equal(pendingByCashier([pay({ date: "2026-12-09" })], "2026-12-04")[0].daysOpen, 0);
});

test("a cash-up is approved by someone other than its cashier, and only once", () => {
  const c = { id: 1, cashierId: 7, status: "Closed" };
  assert.deepEqual(canApprove(c, 8), { ok: true });
  const own = canApprove(c, 7);
  assert.equal(own.ok, false);
  assert.match(String((own as { reason: string }).reason), /your own/);
  assert.equal((own as { why: string }).why, "own");
  const done = canApprove({ ...c, status: "Approved" }, 8);
  assert.equal(done.ok, false);
  assert.match(String((done as { reason: string }).reason), /already approved/i);
  assert.equal((done as { why: string }).why, "approved");
  assert.equal((canApprove({ ...c, status: "Approved" }, 7) as { why: string }).why, "approved", "an approved cash-up is reported as approved, whoever asks");
});

test("a cash-up lists exactly the payments it closed, in the order they were taken", () => {
  const a = pay({ cashupId: 5 }), b = pay({ cashupId: 6 }), c = pay({ cashupId: 5 }), d = pay();
  assert.deepEqual(cashupPayments({ id: 5 }, [c, d, b, a]).map((p) => p.id), [a.id, c.id]);
  assert.deepEqual(cashupPayments({ id: 9 }, [a, b, c]), []);
});

const patients = [{ id: 1, name: "Wanjiru Njeri" }];
const invoices = [{ id: 1, no: "INV0001", source: "OPD" }, { id: 2, no: "INV0002", source: "Lab" }];
const closed = {
  id: 1, no: "CU0001", cashierId: 7, cashier: "Jane Wanjiru", date: "2026-12-04", closedAt: "2026-12-04T17:30", count: 2,
  expected: 1500, expectedCash: 1000, countedCash: 950, variance: -50, status: "Approved", approvedBy: "Peter Otieno", note: "Two torn 50 shilling notes",
};
const book = () => {
  const a = pay({ invoiceNo: "INV0001", amount: 1000, cashupId: 1 });
  const b = pay({ invoiceNo: "INV0002", amount: 500, method: "M Pesa", cashupId: 1 });
  const open = pay({ amount: 300, date: "2026-12-04" });
  const openMpesa = pay({ amount: 200, method: "M Pesa", date: "2026-12-04" });
  return { data: { cashups: [closed], payments: [open, openMpesa, b, a], invoices, patients }, a, b, open };
};
const opts = { title: "Kingdom Faith Based Hospital", generated: "4 Dec 2026 at 18:00", today: "2026-12-04" };

test("the workbook has the cash-ups, the payments they closed, and the takings nobody has counted", () => {
  const sheets = cashupSheets(book().data, opts);
  assert.deepEqual(sheets.map((s) => s.name), ["Cash-ups", "Payments cashed up", "Not cashed up"]);
  for (const s of sheets) {
    assert.equal(s.title, "Kingdom Faith Based Hospital");
    assert.match(String(s.subtitle), /Prepared 4 Dec 2026 at 18:00/);
  }
});

test("each cash-up is one row with the count against the cash expected", () => {
  const [sheet] = cashupSheets(book().data, opts);
  assert.deepEqual(sheet.rows, [{
    no: "CU0001", date: "2026-12-04", cashier: "Jane Wanjiru", payments: 2, cash: 1000, counted: 950, variance: -50,
    other: 500, total: 1500, status: "Approved", approvedBy: "Peter Otieno", note: "Two torn 50 shilling notes",
  }]);
  assert.deepEqual(sheet.totals, { no: "Total", payments: 2, cash: 1000, counted: 950, variance: -50, other: 500, total: 1500 });
});

test("the newest cash-up comes first, and one still waiting for approval has no approver", () => {
  const second = { ...closed, id: 2, no: "CU0002", status: "Closed", approvedBy: undefined, note: undefined, variance: 0, countedCash: 1000, expectedCash: 1000, expected: 1000, count: 1 };
  const [sheet] = cashupSheets({ ...book().data, cashups: [closed, second] }, opts);
  assert.deepEqual(sheet.rows.map((r) => r.no), ["CU0002", "CU0001"]);
  assert.deepEqual([sheet.rows[0].approvedBy, sheet.rows[0].note], ["", ""]);
  assert.equal(sheet.totals?.total, 2500);
});

test("each payment a cash-up closed is a row, with who it was for and what it paid", () => {
  const [, sheet] = cashupSheets(book().data, opts);
  assert.deepEqual(sheet.rows, [
    { cashup: "CU0001", cashier: "Jane Wanjiru", date: "2026-12-03", invoice: "INV0001", patient: "Wanjiru Njeri", for: "OPD", method: "Cash", reference: "Counter receipt", amount: 1000 },
    { cashup: "CU0001", cashier: "Jane Wanjiru", date: "2026-12-03", invoice: "INV0002", patient: "Wanjiru Njeri", for: "Lab", method: "M Pesa", reference: "Counter receipt", amount: 500 },
  ]);
  assert.deepEqual(sheet.totals, { cashup: "Total", amount: 1500 });
});

test("a payment whose patient or invoice is gone still shows, and one in no cash-up does not", () => {
  const stray = pay({ patientId: 99, invoiceNo: "INV0099", cashupId: 1 });
  const { data } = book();
  const [, sheet] = cashupSheets({ ...data, payments: [...data.payments, stray] }, opts);
  assert.equal(sheet.rows.length, 3);
  const row = sheet.rows.find((r) => r.invoice === "INV0099");
  assert.deepEqual([row?.patient, row?.for], ["Unknown patient", ""]);
});

test("the takings nobody has counted are listed by cashier, the longest waiting first", () => {
  const [, , sheet] = cashupSheets(book().data, opts);
  assert.deepEqual(sheet.rows, [{ cashier: "Jane Wanjiru", payments: 2, cash: 300, other: 200, total: 500, oldest: "2026-12-04", days: 0 }]);
  assert.deepEqual(sheet.totals, { cashier: "Total", payments: 2, cash: 300, other: 200, total: 500 });
});

test("with nothing recorded the workbook still builds, and no row has a value without a column", () => {
  const none = cashupSheets({ cashups: [], payments: [], invoices: [], patients: [] }, opts);
  assert.deepEqual(none.map((s) => s.rows.length), [0, 0, 0]);
  for (const s of [...none, ...cashupSheets(book().data, opts)]) {
    const keys = new Set(s.columns.map((c) => c.key));
    for (const r of [...s.rows, ...(s.totals ? [s.totals] : [])]) for (const k of Object.keys(r)) assert.ok(keys.has(k), `${s.name}: no column for ${k}`);
  }
  assert.ok(buildXlsx(cashupSheets(book().data, opts)).length > 1000);
});
