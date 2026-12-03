import { invoiceTotals } from "./billing";
import type { Row } from "./collections";
import { daysBetween } from "./format";

/**
 * Who owes the hospital money, and for how long.
 * An invoice is aged from its due date, the way an accountant reads an ageing report: "Not yet due" until the day after
 * the due date, then 1 to 30, 31 to 60, 61 to 90 and over 90 days past due.
 * The total is the dashboard's "Outstanding balances" (every invoice that is not a draft, total less paid), and "past due"
 * is the billing screen's rule (not paid, not a draft, due before today), so the three screens never disagree.
 */
export const AGEING_BUCKETS = ["Not yet due", "1 to 30 days", "31 to 60 days", "61 to 90 days", "Over 90 days"] as const;

export type AgeingInvoice = {
  no: string; patientId: number; patient: string; date: string; dueDate: string;
  total: number; paid: number; balance: number; daysPastDue: number; bucket: number;
};
export type AgeingPatient = {
  patientId: number; patient: string; mrn: string; phone: string; invoices: number;
  buckets: number[]; balance: number; oldestDaysPastDue: number;
};
export type AgeingReport = {
  asOf: string; invoices: AgeingInvoice[]; patients: AgeingPatient[];
  buckets: number[]; counts: number[]; total: number; count: number; overdue: number; overdueCount: number;
};

export function bucketFor(daysPastDue: number): number {
  if (daysPastDue <= 0) return 0;
  if (daysPastDue <= 30) return 1;
  if (daysPastDue <= 60) return 2;
  if (daysPastDue <= 90) return 3;
  return 4;
}

const cents = (n: number) => Math.round(n * 100) / 100;
const zeros = () => AGEING_BUCKETS.map(() => 0);

export function ageingReport(invoices: Row[], patients: Row[], asOf: string): AgeingReport {
  const who = new Map(patients.map((p) => [p.id, p]));
  const list: AgeingInvoice[] = [];
  for (const i of invoices) {
    if (i.status === "Draft") continue;
    const total = cents(invoiceTotals(i as any).total), paid = cents(Number(i.paid) || 0), balance = cents(total - paid);
    if (balance <= 0) continue;
    const dueDate = String(i.dueDate || i.date || asOf);
    const daysPastDue = daysBetween(dueDate, asOf);
    list.push({
      no: String(i.no), patientId: i.patientId, patient: who.get(i.patientId)?.name ?? "Unknown patient",
      date: String(i.date || ""), dueDate, total, paid, balance, daysPastDue, bucket: bucketFor(daysPastDue),
    });
  }
  list.sort((a, b) => b.daysPastDue - a.daysPastDue || b.balance - a.balance || a.no.localeCompare(b.no));

  const buckets = zeros(), counts = zeros();
  const byPatient = new Map<number, AgeingPatient>();
  let total = 0, overdue = 0, overdueCount = 0;
  for (const i of list) {
    buckets[i.bucket] = cents(buckets[i.bucket] + i.balance);
    counts[i.bucket]++;
    total = cents(total + i.balance);
    if (i.daysPastDue > 0) { overdue = cents(overdue + i.balance); overdueCount++; }
    let p = byPatient.get(i.patientId);
    if (!p) {
      const rec = who.get(i.patientId);
      p = { patientId: i.patientId, patient: i.patient, mrn: String(rec?.mrn ?? ""), phone: String(rec?.phone ?? ""), invoices: 0, buckets: zeros(), balance: 0, oldestDaysPastDue: 0 };
      byPatient.set(i.patientId, p);
    }
    p.invoices++;
    p.buckets[i.bucket] = cents(p.buckets[i.bucket] + i.balance);
    p.balance = cents(p.balance + i.balance);
    p.oldestDaysPastDue = Math.max(p.oldestDaysPastDue, i.daysPastDue);
  }
  const rows = [...byPatient.values()].sort((a, b) => b.balance - a.balance || a.patient.localeCompare(b.patient));
  return { asOf, invoices: list, patients: rows, buckets, counts, total, count: list.length, overdue, overdueCount };
}
