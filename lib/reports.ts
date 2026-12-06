import { AGEING_BUCKETS, ageingReport } from "./ageing";
import { invoiceTotals } from "./billing";
import type { DB, Row } from "./collections";
import { addDays, fmtDate, fmtShort } from "./format";
import type { CellValue, Sheet } from "./xlsx";

/**
 * The figures on the Reports page, worked out in one place so the screen and the spreadsheet cannot disagree.
 * The page shows these; the Excel file is these same numbers laid out as tables.
 */
export type ReportData = Pick<DB, "settings" | "patients" | "doctors" | "invoices" | "payments" | "expenses" | "visits" | "labOrders" | "admissions">;

const sum = <T,>(list: T[], f: (x: T) => number) => list.reduce((a, x) => a + f(x), 0);
const cents = (n: number) => Math.round(n * 100) / 100;

/** Counts or adds up a list by a key, in one pass. */
function tally<T>(list: T[], key: (x: T) => string, value: (x: T) => number = () => 1): Map<string, number> {
  const m = new Map<string, number>();
  for (const x of list) { const k = key(x); m.set(k, (m.get(k) ?? 0) + value(x)); }
  return m;
}

/** `maxDays` limits the daily lines (the charts on screen stop at 60 days after the start); the spreadsheet asks for them all. */
export function buildReport(d: ReportData, from: string, to: string, maxDays = 60) {
  const inRange = (dt: string) => dt.slice(0, 10) >= from && dt.slice(0, 10) <= to;
  const invs = d.invoices.filter((i) => i.status !== "Draft" && inRange(i.date)).map((i) => ({ ...i, t: invoiceTotals(i) }) as Row & { t: ReturnType<typeof invoiceTotals> });
  const pays = d.payments.filter((p) => inRange(p.date));
  const exps = d.expenses.filter((e) => inRange(e.date));
  const sources = [...new Set(invs.map((i) => i.source))].map((s) => {
    const x = invs.filter((i) => i.source === s);
    return { s, n: x.length, gross: sum(x, (i) => i.t.sub), disc: sum(x, (i) => i.t.discount), net: sum(x, (i) => i.t.total), paid: sum(x, (i) => i.paid) };
  });
  const cats = [...new Set(exps.map((e) => e.category))].map((c) => {
    const x = exps.filter((e) => e.category === c);
    return { c, n: x.length, amt: sum(x, (e) => e.amount) };
  }).sort((a, b) => b.amt - a.amt);
  const methods = [...new Set(pays.map((p) => p.method))].map((m) => {
    const x = pays.filter((p) => p.method === m);
    return { m, n: x.length, amt: sum(x, (p) => p.amount) };
  }).sort((a, b) => b.amt - a.amt);

  const span = Math.max(0, Math.min(maxDays, Math.round((Date.parse(to) - Date.parse(from)) / 864e5)));
  const collectedBy = tally(pays, (p) => p.date, (p) => p.amount), paysBy = tally(pays, (p) => p.date);
  const expenseBy = tally(exps, (e) => e.date, (e) => e.amount), invBy = tally(invs, (i) => i.date);
  const visitsBy = tally(d.visits, (v) => v.date.slice(0, 10)), labsBy = tally(d.labOrders, (o) => o.orderedAt.slice(0, 10)), admitsBy = tally(d.admissions, (a) => a.admittedAt.slice(0, 10));
  const days = Array.from({ length: span + 1 }, (_, i) => {
    const dt = addDays(from, i);
    return {
      dt, label: fmtShort(dt), collected: collectedBy.get(dt) ?? 0, expense: expenseBy.get(dt) ?? 0, inv: invBy.get(dt) ?? 0,
      visits: visitsBy.get(dt) ?? 0, labs: labsBy.get(dt) ?? 0, admits: admitsBy.get(dt) ?? 0, pays: paysBy.get(dt) ?? 0,
    };
  });
  const docs = d.doctors.map((x) => {
    const mine = invs.filter((i) => i.doctorId === x.id);
    return { x, n: mine.length, billed: sum(mine, (i) => i.t.total) };
  }).sort((a, b) => b.billed - a.billed);
  const billed = sum(invs, (i) => i.t.total), collected = sum(pays, (p) => p.amount), expense = sum(exps, (e) => e.amount);
  return { invs, pays, exps, sources, cats, methods, days, docs, billed, collected, expense, disc: sum(invs, (i) => i.t.discount), out: sum(invs, (i) => i.t.total - i.paid) };
}
export type Report = ReturnType<typeof buildReport>;

export type SheetOptions = {
  from: string; to: string;
  /** Commission rate on the Doctor revenue tab, in percent. */
  rate: number;
  /** The day the ageing is worked out for (today). */
  asOf: string;
  /** When it was prepared, as text, for the line under each title. */
  generated: string;
  /** Which clinical columns the person may see on the daily sheet. A desk that cannot read them would only see zeros. Everything by default. */
  clinical?: { visits: boolean; labs: boolean; admissions: boolean };
};

const hospitalName = (d: Pick<ReportData, "settings">) => String(d.settings[0]?.name || "Hospital");
/** An empty band is left empty so a column of zeros does not hide the amounts that matter. */
const blankZero = (n: number) => (n === 0 ? undefined : n);
const totalOf = (rows: Sheet["rows"], key: string) => cents(rows.reduce((a, r) => a + (Number(r[key]) || 0), 0));

/** The two tables that say who owes the hospital money and for how long, as at one day. */
export function ageingSheets(d: ReportData, o: Pick<SheetOptions, "asOf" | "generated">): Sheet[] {
  const a = ageingReport(d.invoices, d.patients, o.asOf);
  const base = { title: hospitalName(d) };
  const sub = (what: string) => `${what}, as at ${fmtDate(o.asOf)}. Counted from the due date. Prepared ${o.generated}.`;
  const bands = AGEING_BUCKETS.map((header, i) => ({ header, key: `b${i}`, type: "money" as const }));
  const bandsOf = (list: number[]) => Object.fromEntries(list.map((n, i) => [`b${i}`, n]));
  return [
    {
      ...base, name: "Ageing by patient", subtitle: sub("Unpaid invoices by patient"),
      columns: [
        { header: "Patient", key: "patient", width: 28 }, { header: "Hospital no.", key: "mrn" }, { header: "Phone", key: "phone", width: 18 },
        { header: "Invoices", key: "invoices", type: "int" }, ...bands,
        { header: "Total owed", key: "total", type: "money" }, { header: "Oldest, days past due", key: "oldest", type: "int", width: 22 },
      ],
      rows: a.patients.map((p) => ({
        patient: p.patient, mrn: p.mrn, phone: p.phone, invoices: p.invoices,
        ...Object.fromEntries(p.buckets.map((n, i) => [`b${i}`, blankZero(n)])), total: p.balance, oldest: p.oldestDaysPastDue,
      })),
      totals: { patient: "Total", invoices: a.count, ...bandsOf(a.buckets), total: a.total },
    },
    {
      ...base, name: "Ageing by invoice", subtitle: sub("Unpaid invoices, oldest first"),
      columns: [
        { header: "Invoice", key: "no" }, { header: "Patient", key: "patient", width: 28 }, { header: "Issued", key: "issued", type: "date" }, { header: "Due", key: "due", type: "date" },
        { header: "Days past due", key: "days", type: "int" }, { header: "Age band", key: "band", width: 16 },
        { header: "Invoice total", key: "total", type: "money" }, { header: "Paid", key: "paid", type: "money" }, { header: "Balance", key: "balance", type: "money" },
      ],
      rows: a.invoices.map((i) => ({
        no: i.no, patient: i.patient, issued: i.date, due: i.dueDate, days: Math.max(0, i.daysPastDue), band: AGEING_BUCKETS[i.bucket],
        total: i.total, paid: i.paid, balance: i.balance,
      })),
      totals: { no: "Total", total: cents(sum(a.invoices, (i) => i.total)), paid: cents(sum(a.invoices, (i) => i.paid)), balance: a.total },
    },
  ];
}

/** Every table on the Reports page for a date range, then the two ageing tables. */
export function reportSheets(d: ReportData, o: SheetOptions): Sheet[] {
  const r = buildReport(d, o.from, o.to, 3660);
  const a = ageingReport(d.invoices, d.patients, o.asOf);
  const who = new Map(d.patients.map((p) => [p.id, p.name as string]));
  const base = { title: hospitalName(d) };
  const sub = (what: string) => `${what}, ${fmtDate(o.from)} to ${fmtDate(o.to)}. Prepared ${o.generated}.`;
  const rate = Number.isFinite(o.rate) ? o.rate : 0;
  const unpaid = r.invs.filter((i) => i.t.total - i.paid > 0);

  const income: Sheet["rows"] = r.sources.map((s) => ({ area: s.s, invoices: s.n, gross: cents(s.gross), discount: cents(s.disc), billed: cents(s.net), paid: cents(s.paid) }));
  const categories: Sheet["rows"] = r.cats.map((c) => ({ category: c.c, entries: c.n, amount: cents(c.amt) }));
  const expenseRows: Sheet["rows"] = [...r.exps].sort((x, y) => x.date.localeCompare(y.date) || x.id - y.id)
    .map((e) => ({ date: e.date, description: e.description, category: e.category, method: e.method, amount: cents(e.amount) }));
  const methodRows: Sheet["rows"] = r.methods.map((m) => ({ method: m.m, payments: m.n, amount: cents(m.amt) }));
  const paymentRows: Sheet["rows"] = [...r.pays].sort((x, y) => x.date.localeCompare(y.date) || x.id - y.id)
    .map((p) => ({ date: p.date, invoice: p.invoiceNo, patient: who.get(p.patientId) ?? "Unknown patient", method: p.method, reference: p.reference, receivedBy: p.receivedBy || "", amount: cents(p.amount) }));
  const doctorRows: Sheet["rows"] = r.docs.map((x) => ({ doctor: x.x.name, specialty: x.x.specialty, invoices: x.n, billed: cents(x.billed), commission: cents(x.billed * (rate / 100)) }));
  const dayRows: Sheet["rows"] = r.days.map((x) => ({ date: x.dt, invoices: x.inv, payments: x.pays, collected: cents(x.collected), expenses: cents(x.expense), visits: x.visits, labs: x.labs, admissions: x.admits }));
  const show = o.clinical ?? { visits: true, labs: true, admissions: true };
  const dayColumns = [
    { header: "Date", key: "date", type: "date" as const }, { header: "Invoices", key: "invoices", type: "int" as const }, { header: "Payments", key: "payments", type: "int" as const },
    { header: "Collected", key: "collected", type: "money" as const }, { header: "Expenses", key: "expenses", type: "money" as const },
    ...(show.visits ? [{ header: "Consultations", key: "visits", type: "int" as const }] : []),
    ...(show.labs ? [{ header: "Lab requests", key: "labs", type: "int" as const }] : []),
    ...(show.admissions ? [{ header: "Admissions", key: "admissions", type: "int" as const }] : []),
  ];
  const dayKeys = new Set(dayColumns.map((c) => c.key));
  const keepDay = (row: Record<string, CellValue>) => Object.fromEntries(Object.entries(row).filter(([k]) => dayKeys.has(k)));

  const summary: Sheet = {
    ...base, name: "Summary", subtitle: sub("Summary"),
    columns: [{ header: "Measure", key: "measure", width: 38 }, { header: "Amount (KES)", key: "amount", type: "money", width: 18 }, { header: "Entries", key: "count", type: "int" }],
    rows: [
      { measure: "Billed", amount: cents(r.billed), count: r.invs.length },
      { measure: "Discounts given", amount: cents(r.disc) },
      { measure: "Collected", amount: cents(r.collected), count: r.pays.length },
      { measure: "Expenses", amount: cents(r.expense), count: r.exps.length },
      { measure: "Net cash (collected less expenses)", amount: cents(r.collected - r.expense) },
      { measure: "Still unpaid on these invoices", amount: cents(r.out), count: unpaid.length },
      {},
      { measure: "Owed today, all invoices", amount: a.total, count: a.count },
      { measure: "Of which past due", amount: a.overdue, count: a.overdueCount },
    ],
  };
  return [
    summary,
    {
      ...base, name: "Income by service area", subtitle: sub("Income by service area"),
      columns: [
        { header: "Service area", key: "area", width: 24 }, { header: "Invoices", key: "invoices", type: "int" }, { header: "Gross", key: "gross", type: "money" },
        { header: "Discount", key: "discount", type: "money" }, { header: "Billed", key: "billed", type: "money" }, { header: "Paid so far", key: "paid", type: "money" },
      ],
      rows: income,
      totals: { area: "Total", invoices: totalOf(income, "invoices"), gross: totalOf(income, "gross"), discount: totalOf(income, "discount"), billed: totalOf(income, "billed"), paid: totalOf(income, "paid") },
    },
    {
      ...base, name: "Expenses by category", subtitle: sub("Expenses by category"),
      columns: [{ header: "Category", key: "category", width: 24 }, { header: "Entries", key: "entries", type: "int" }, { header: "Amount", key: "amount", type: "money" }],
      rows: categories, totals: { category: "Total", entries: totalOf(categories, "entries"), amount: totalOf(categories, "amount") },
    },
    {
      ...base, name: "Expenses", subtitle: sub("Expenses, one by one"),
      columns: [
        { header: "Date", key: "date", type: "date" }, { header: "Description", key: "description", width: 36 }, { header: "Category", key: "category", width: 18 },
        { header: "Paid by", key: "method", width: 16 }, { header: "Amount", key: "amount", type: "money" },
      ],
      rows: expenseRows, totals: { date: "Total", amount: totalOf(expenseRows, "amount") },
    },
    {
      ...base, name: "Collections by method", subtitle: sub("Money received by payment method"),
      columns: [{ header: "Method", key: "method", width: 20 }, { header: "Payments", key: "payments", type: "int" }, { header: "Amount", key: "amount", type: "money" }],
      rows: methodRows, totals: { method: "Total", payments: totalOf(methodRows, "payments"), amount: totalOf(methodRows, "amount") },
    },
    {
      ...base, name: "Payments", subtitle: sub("Every payment received, to check against M-Pesa and bank statements"),
      columns: [
        { header: "Date", key: "date", type: "date" }, { header: "Invoice", key: "invoice" }, { header: "Patient", key: "patient", width: 28 },
        { header: "Method", key: "method", width: 14 }, { header: "Reference", key: "reference", width: 22 }, { header: "Received by", key: "receivedBy", width: 24 }, { header: "Amount", key: "amount", type: "money" },
      ],
      rows: paymentRows, totals: { date: "Total", amount: totalOf(paymentRows, "amount") },
    },
    {
      ...base, name: "Doctor revenue", subtitle: sub("Billed by each doctor"),
      columns: [
        { header: "Doctor", key: "doctor", width: 26 }, { header: "Specialty", key: "specialty", width: 26 }, { header: "Invoices", key: "invoices", type: "int" },
        { header: "Billed", key: "billed", type: "money" }, { header: `Commission at ${rate}%`, key: "commission", type: "money", width: 22 },
      ],
      rows: doctorRows, totals: { doctor: "Total", invoices: totalOf(doctorRows, "invoices"), billed: totalOf(doctorRows, "billed"), commission: totalOf(doctorRows, "commission") },
    },
    {
      ...base, name: "Daily activity", subtitle: sub("Activity day by day"),
      columns: dayColumns,
      rows: dayRows.map(keepDay),
      totals: keepDay({
        date: "Total", invoices: totalOf(dayRows, "invoices"), payments: totalOf(dayRows, "payments"), collected: totalOf(dayRows, "collected"),
        expenses: totalOf(dayRows, "expenses"), visits: totalOf(dayRows, "visits"), labs: totalOf(dayRows, "labs"), admissions: totalOf(dayRows, "admissions"),
      }),
    },
    ...ageingSheets(d, o),
  ];
}
