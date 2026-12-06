import type { Row } from "./collections";
import { daysBetween, fmtDate, kes } from "./format";
import type { Sheet } from "./xlsx";

/**
 * The daily cash-up. A cashier counts the cash in the drawer and closes their takings, and the hospital can say what was
 * collected, by whom, and whether the drawer matched the books.
 * Only the method called Cash is physically in the drawer. M Pesa, card, SHA and insurance are shown on their own lines so
 * they can be checked against the M Pesa statement, the card slips and the SHA remittance.
 * A payment belongs to a cashier through receivedById, and to a cash-up through cashupId once that cashier has closed it.
 * Payments taken before cash-ups existed have no cashier, so they belong to nobody and are never part of one.
 */
export const CASH = "Cash";
/** The most one drawer can plausibly hold. It stops a typing slip from becoming a record. */
export const MAX_COUNTED = 100_000_000;

const toCents = (n: unknown) => { const v = Number(n); return Number.isFinite(v) ? Math.round(v * 100) : 0; };
const fromCents = (c: number) => c / 100;

/** The method as it is counted: cash in any case or spacing is Cash, and a payment with no method is Other. */
export const methodOf = (p: Row) => {
  const m = String(p.method ?? "").trim();
  return !m ? "Other" : m.toLowerCase() === "cash" ? CASH : m;
};
const isOpen = (p: Row) => p.receivedById != null && !p.cashupId;

export type MethodTotal = { method: string; count: number; amount: number };
export type Takings = {
  /** The payments, in the order they were taken. */
  payments: Row[]; count: number;
  /** Every method together. */
  total: number;
  /** What should be in the drawer. */
  cash: number;
  /** Everything that did not go into the drawer. */
  other: number;
  /** Cash first, then the biggest. */
  methods: MethodTotal[];
  /** The date of the oldest payment, or empty when there are none. */
  oldest: string;
};

function summarise(list: Row[]): Takings {
  const by = new Map<string, { count: number; cents: number }>();
  let all = 0, oldest = "";
  for (const p of list) {
    const c = toCents(p.amount), m = methodOf(p), e = by.get(m) ?? { count: 0, cents: 0 };
    e.count++; e.cents += c; by.set(m, e); all += c;
    const d = String(p.date || "");
    if (d && (!oldest || d < oldest)) oldest = d;
  }
  const methods = [...by].map(([method, e]) => ({ method, count: e.count, amount: fromCents(e.cents) }))
    .sort((a, b) => (a.method === CASH ? -1 : b.method === CASH ? 1 : b.amount - a.amount || a.method.localeCompare(b.method)));
  const cash = by.get(CASH)?.cents ?? 0;
  return { payments: list, count: list.length, total: fromCents(all), cash: fromCents(cash), other: fromCents(all - cash), methods, oldest };
}

/** Any set of payments added up by method, cash first. The sheet of a closed cash-up uses it for the payments that cash-up closed. */
export const methodTotals = (list: Row[]): MethodTotal[] => summarise(list).methods;

/** What one cashier has taken since their last cash-up. */
export function openTakings(payments: Row[], cashierId: number): Takings {
  return summarise(payments.filter((p) => isOpen(p) && Number(p.receivedById) === cashierId).sort((a, b) => a.id - b.id));
}

export type Variance = { amount: number; state: "balanced" | "short" | "over"; label: string; needsNote: boolean };

/** The count against the cash expected, in whole cents. Any difference, even one cent, has to be explained in a note. */
export function variance(expectedCash: number, counted: number): Variance {
  const c = toCents(counted) - toCents(expectedCash);
  if (c === 0) return { amount: 0, state: "balanced", label: "Balanced", needsNote: false };
  const amount = fromCents(c);
  return c < 0
    ? { amount, state: "short", label: `Short by ${kes(-amount)}`, needsNote: true }
    : { amount, state: "over", label: `Over by ${kes(amount)}`, needsNote: true };
}

/**
 * The cash counted, as typed or sent. A plain amount with at most two decimals and optional thousands commas, zero allowed
 * (an empty drawer is a real count). Anything else is null, so a slip is asked about and never saved.
 */
export function parseCounted(raw: unknown): number | null {
  const text = typeof raw === "number" ? (Number.isFinite(raw) ? String(raw) : "") : typeof raw === "string" ? raw.trim() : "";
  if (!/^(\d{1,3}(,\d{3})+|\d+)(\.\d{1,2})?$/.test(text)) return null;
  const n = Number(text.replace(/,/g, ""));
  return n > MAX_COUNTED ? null : fromCents(toCents(n));
}

export type PendingCashier = {
  cashierId: number; cashier: string; count: number; cash: number; other: number; total: number;
  /** The date of the oldest payment still waiting, and how many days ago that was. */
  oldest: string; daysOpen: number;
};

/** For the supervisor: who has takings that are not cashed up, the cashier who has waited longest first. */
export function pendingByCashier(payments: Row[], today: string): PendingCashier[] {
  const ids = new Set<number>();
  for (const p of payments) if (isOpen(p)) ids.add(Number(p.receivedById));
  return [...ids].map((cashierId) => {
    const t = openTakings(payments, cashierId);
    return {
      cashierId, cashier: String(t.payments[t.payments.length - 1]?.receivedBy || "Unknown"), count: t.count, cash: t.cash, other: t.other, total: t.total,
      oldest: t.oldest, daysOpen: t.oldest ? Math.max(0, daysBetween(t.oldest, today)) : 0,
    };
  }).sort((a, b) => b.daysOpen - a.daysOpen || a.cashier.localeCompare(b.cashier));
}

/** A cash-up is approved by someone other than its cashier, and only once. The server checks the same rule. */
export function canApprove(c: Row, uid: number): { ok: true } | { ok: false; why: "approved" | "own"; reason: string } {
  if (c.status === "Approved") return { ok: false, why: "approved", reason: "This cash-up is already approved." };
  if (Number(c.cashierId) === uid) return { ok: false, why: "own", reason: "You cannot approve your own cash-up. Ask another administrator or accountant." };
  return { ok: true };
}

/** The payments a cash-up closed, in the order they were taken. */
export const cashupPayments = (c: Row, payments: Row[]): Row[] => payments.filter((p) => p.cashupId === c.id).sort((a, b) => a.id - b.id);

export type CashupSheetData = { cashups: Row[]; payments: Row[]; invoices: Row[]; patients: Row[] };

/** The workbook for the accountant: every cash-up, the payments each one closed, and the takings nobody has counted yet. */
export function cashupSheets(d: CashupSheetData, o: { title: string; generated: string; today: string }): Sheet[] {
  const sum = <T,>(list: T[], f: (r: T) => unknown) => fromCents(list.reduce((a, r) => a + toCents(f(r)), 0));
  const sub = (what: string) => `${what} Prepared ${o.generated}.`;
  const newest = [...d.cashups].sort((a, b) => b.id - a.id);
  const who = new Map(d.patients.map((p) => [p.id, String(p.name || "")]));
  const what = new Map(d.invoices.map((i) => [i.no, String(i.source || "")]));
  const closed = newest.flatMap((c) => cashupPayments(c, d.payments).map((p) => ({ c, p })));
  const waiting = pendingByCashier(d.payments, o.today);
  const other = (c: Row) => fromCents(toCents(c.expected) - toCents(c.expectedCash));
  return [
    {
      title: o.title, name: "Cash-ups",
      subtitle: sub("Cash-ups, newest first. Over or short is the cash counted less the cash expected, so a negative figure means the drawer was short."),
      columns: [
        { header: "Cash-up", key: "no" }, { header: "Closed", key: "date", type: "date" }, { header: "Cashier", key: "cashier", width: 24 },
        { header: "Payments", key: "payments", type: "int" }, { header: "Cash expected", key: "cash", type: "money" }, { header: "Cash counted", key: "counted", type: "money" },
        { header: "Over (+) or short (-)", key: "variance", type: "money", width: 22 }, { header: "Other methods", key: "other", type: "money" }, { header: "All takings", key: "total", type: "money" },
        { header: "Status", key: "status" }, { header: "Approved by", key: "approvedBy", width: 22 }, { header: "Note", key: "note", width: 44 },
      ],
      rows: newest.map((c) => ({
        no: c.no, date: c.date, cashier: c.cashier, payments: c.count, cash: c.expectedCash, counted: c.countedCash, variance: c.variance,
        other: other(c), total: c.expected, status: c.status, approvedBy: c.approvedBy || "", note: c.note || "",
      })),
      totals: {
        no: "Total", payments: newest.reduce((a, c) => a + (Number(c.count) || 0), 0), cash: sum(newest, (c) => c.expectedCash), counted: sum(newest, (c) => c.countedCash),
        variance: sum(newest, (c) => c.variance), other: sum(newest, other), total: sum(newest, (c) => c.expected),
      },
    },
    {
      title: o.title, name: "Payments cashed up",
      subtitle: sub("Every payment closed in these cash-ups, with the patient and what it was for."),
      columns: [
        { header: "Cash-up", key: "cashup" }, { header: "Cashier", key: "cashier", width: 24 }, { header: "Paid on", key: "date", type: "date" }, { header: "Invoice", key: "invoice" },
        { header: "Patient", key: "patient", width: 28 }, { header: "For", key: "for", width: 14 }, { header: "Method", key: "method" }, { header: "Reference", key: "reference", width: 22 },
        { header: "Amount", key: "amount", type: "money" },
      ],
      rows: closed.map(({ c, p }) => ({
        cashup: c.no, cashier: c.cashier, date: p.date, invoice: p.invoiceNo, patient: who.get(p.patientId) || "Unknown patient", for: what.get(p.invoiceNo) || "",
        method: methodOf(p), reference: p.reference || "", amount: p.amount,
      })),
      totals: { cashup: "Total", amount: sum(closed.map((x) => x.p), (p) => p.amount) },
    },
    {
      title: o.title, name: "Not cashed up",
      subtitle: sub(`Payments taken since each cashier's last cash-up, as at ${fmtDate(o.today)}, the cashier who has waited longest first.`),
      columns: [
        { header: "Cashier", key: "cashier", width: 24 }, { header: "Payments", key: "payments", type: "int" }, { header: "Cash", key: "cash", type: "money" },
        { header: "Other methods", key: "other", type: "money" }, { header: "All takings", key: "total", type: "money" }, { header: "Oldest payment", key: "oldest", type: "date" },
        { header: "Days waiting", key: "days", type: "int" },
      ],
      rows: waiting.map((w) => ({ cashier: w.cashier, payments: w.count, cash: w.cash, other: w.other, total: w.total, oldest: w.oldest, days: w.daysOpen })),
      totals: { cashier: "Total", payments: waiting.reduce((a, w) => a + w.count, 0), cash: sum(waiting, (w) => w.cash), other: sum(waiting, (w) => w.other), total: sum(waiting, (w) => w.total) },
    },
  ];
}
