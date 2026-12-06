"use client";
import Link from "next/link";
import { useParams } from "next/navigation";
import { ArrowLeft, Printer } from "lucide-react";
import { Badge, Empty } from "@/components/ui";
import { useApprove } from "@/components/cashup-approve";
import { DocFooter, DocHeader } from "@/components/documents";
import { ACTION_ROLES } from "@/lib/access";
import { CASH, canApprove, cashupPayments, methodOf, methodTotals, variance } from "@/lib/cashup";
import { fmtDate, fmtDateTime, kes } from "@/lib/format";
import { useDB, useStatus, useUser } from "@/lib/store";

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
const RESULT: Record<string, string> = { balanced: "bg-ok-50 text-ok", short: "bg-bad-50 text-bad", over: "bg-warn-50 text-warn" };

export default function Page() {
  const { no } = useParams<{ no: string }>();
  const d = useDB();
  const user = useUser();
  const status = useStatus();
  const approve = useApprove();

  const c = d.cashups.find((x) => x.no === no);
  if (!c) {
    if (status !== "ready") return null;
    return <Empty title="Cash-up not found" hint="There is no cash-up with this number that you can open." action={<Link href="/billing/cash-up" className="btn btn-secondary"><ArrowLeft size={15} />Back to cash-ups</Link>} />;
  }

  const list = cashupPayments(c, d.payments);
  const methods = methodTotals(list);
  const invoice = new Map(d.invoices.map((i) => [i.no, i]));
  const patient = new Map(d.patients.map((p) => [p.id, p]));
  const expected = Number(c.expectedCash) || 0, counted = Number(c.countedCash) || 0, all = Number(c.expected) || 0;
  const v = variance(expected, counted);
  const approved = c.status === "Approved";
  const mayApprove = !!user && ACTION_ROLES["cashup.approve"].includes(user.role) && canApprove(c, user.id).ok;
  const listed = Math.round(methods.reduce((a, m) => a + Math.round(m.amount * 100), 0));
  // The payments listed should add up to what the cash-up recorded. If they do not, say so rather than print a sheet that disagrees with itself.
  const mismatch = list.length !== Number(c.count) || listed !== Math.round(all * 100);
  const period = !c.from ? "" : c.from === c.to ? `Payments taken on ${fmtDate(c.from)}` : `Payments taken from ${fmtDate(c.from)} to ${fmtDate(c.to)}`;

  return (
    <div>
      <div className="no-print mb-5 flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <Link href="/billing/cash-up" className="btn btn-secondary btn-icon" aria-label="Back to cash-ups"><ArrowLeft size={16} /></Link>
          <div>
            <h1 className="text-xl font-semibold">Cash-up {c.no}</h1>
            <div className="mt-0.5 flex flex-wrap items-center gap-2">{approved ? <Badge tone="ok">Approved</Badge> : <Badge tone="warn">Waiting for approval</Badge>}<span className="text-xs text-muted">Closed {fmtDateTime(c.closedAt)}</span></div>
          </div>
        </div>
        <div className="flex flex-wrap gap-2">
          {mayApprove && <button className="btn btn-primary" onClick={() => approve.ask(c)}>Approve</button>}
          <button className="btn btn-secondary" onClick={() => window.print()}><Printer size={15} />Print or save PDF</button>
        </div>
      </div>

      {mismatch && (
        <p role="alert" className="no-print mx-auto mb-4 max-w-[880px] rounded-lg bg-bad-50 px-4 py-3 text-[13px] text-bad">
          The payments listed below ({plural(list.length, "payment", "payments")}, {kes(listed / 100)}) do not match what this cash-up recorded ({plural(Number(c.count) || 0, "payment", "payments")}, {kes(all)}). Tell an administrator before you rely on this sheet.
        </p>
      )}

      <article className="print-sheet mx-auto max-w-[880px] rounded-[10px] border border-line bg-white p-5 shadow-[0_2px_18px_rgba(11,43,38,0.07)] sm:p-12 print:p-0">
        <DocHeader title="Cash-up sheet" lines={[{ k: "Cash-up number", v: c.no }, { k: "Closed", v: fmtDateTime(c.closedAt) }]} />

        <section className="mt-7 grid grid-cols-1 gap-6 text-[13px] sm:grid-cols-2 sm:gap-8">
          <div>
            <h2 className="mb-1.5 text-xs font-semibold text-muted">Cashier</h2>
            <div className="text-[15px] font-semibold">{c.cashier}</div>
            {period && <div className="mt-0.5 text-muted">{period}</div>}
          </div>
          <div>
            <h2 className="mb-1.5 text-xs font-semibold text-muted">Approval</h2>
            {approved
              ? <div className="leading-relaxed"><div className="text-[15px] font-semibold">Approved by {c.approvedBy}</div><div className="mt-0.5 text-muted">{fmtDateTime(c.approvedAt)}</div></div>
              : <div className="text-muted">Not yet approved by a supervisor.</div>}
          </div>
        </section>

        <section className="mt-8">
          <h2 className="mb-2 text-xs font-semibold text-muted">What was taken</h2>
          <div className="overflow-x-auto">
            <table className="w-full min-w-[420px] text-[13px] print:min-w-0">
              <thead><tr className="border-b-2 border-brand text-left text-xs font-semibold text-muted"><th className="pb-2">Method</th><th className="w-24 pb-2 text-right">Payments</th><th className="w-36 pb-2 text-right">Amount</th><th className="w-32 pb-2 pl-6">In the drawer</th></tr></thead>
              <tbody>
                {methods.map((m) => (
                  <tr key={m.method} className="border-b border-line-2"><td className="py-2.5 font-medium">{m.method}</td><td className="py-2.5 text-right tabular-nums">{m.count}</td><td className="py-2.5 text-right tabular-nums">{kes(m.amount)}</td><td className="py-2.5 pl-6 text-muted">{m.method === CASH ? "Yes" : "No"}</td></tr>
                ))}
              </tbody>
              <tfoot><tr className="font-semibold"><td className="pt-3">All payments</td><td className="pt-3 text-right tabular-nums">{Number(c.count) || 0}</td><td className="pt-3 text-right tabular-nums">{kes(all)}</td><td /></tr></tfoot>
            </table>
          </div>
        </section>

        <section className="mt-7 grid grid-cols-1 gap-6 sm:grid-cols-[1fr_320px] sm:gap-10">
          <div className="text-[13px] leading-relaxed">
            {c.note ? (<><h2 className="mb-1.5 text-xs font-semibold text-muted">Note from the cashier</h2><p>{c.note}</p></>) : <p className="text-muted">No note.</p>}
          </div>
          <dl className="space-y-2 text-[13px]">
            <div className="flex justify-between"><dt className="text-muted">Cash expected</dt><dd className="tabular-nums">{kes(expected)}</dd></div>
            <div className="flex justify-between"><dt className="text-muted">Cash counted</dt><dd className="tabular-nums">{kes(counted)}</dd></div>
            <div className={`flex items-center justify-between rounded-lg px-4 py-3.5 ${RESULT[v.state]}`}><dt className="font-semibold">Result</dt><dd className="text-lg font-semibold tabular-nums">{v.label}</dd></div>
          </dl>
        </section>

        <section className="mt-9">
          <h2 className="mb-2 text-xs font-semibold text-muted">Payments in this cash-up ({list.length})</h2>
          <div className="overflow-x-auto">
            <table className="w-full min-w-[640px] text-[13px] print:min-w-0">
              <thead><tr className="border-b-2 border-brand text-left text-xs font-semibold text-muted"><th className="pb-2">Paid on</th><th className="pb-2">Invoice</th><th className="pb-2">Patient</th><th className="pb-2">For</th><th className="pb-2">Method</th><th className="pb-2">Reference</th><th className="pb-2 text-right">Amount</th></tr></thead>
              <tbody>
                {list.map((p) => {
                  const inv = invoice.get(p.invoiceNo);
                  const who = patient.get(p.patientId) ?? (inv ? patient.get(inv.patientId) : undefined);
                  return (
                    <tr key={p.id} className="border-b border-line-2">
                      <td className="whitespace-nowrap py-2">{fmtDate(p.date)}</td>
                      <td className="whitespace-nowrap py-2">{p.invoiceNo}</td>
                      <td className="py-2">{who?.name ?? "Unknown patient"}</td>
                      <td className="py-2 text-muted">{inv?.source || ""}</td>
                      <td className="py-2">{methodOf(p)}</td>
                      <td className="py-2 text-muted [overflow-wrap:anywhere]">{p.reference}</td>
                      <td className="whitespace-nowrap py-2 text-right tabular-nums">{kes(Number(p.amount) || 0)}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          {list.length === 0 && <p className="mt-3 text-[13px] text-muted">No payments are linked to this cash-up.</p>}
        </section>

        <section className="mt-14 grid grid-cols-1 gap-10 text-[13px] sm:grid-cols-2">
          <div><div className="h-10 border-b border-ink/50" /><div className="mt-1.5 font-medium">{c.cashier}</div><div className="text-xs text-muted">Cashier, signature and date</div></div>
          <div><div className="h-10 border-b border-ink/50" /><div className="mt-1.5 font-medium">{approved ? c.approvedBy : "Supervisor"}</div><div className="text-xs text-muted">{approved ? `Approved ${fmtDateTime(c.approvedAt)}. Signature and date` : "Supervisor, signature and date"}</div></div>
        </section>

        <DocFooter />
      </article>
      {approve.node}
    </div>
  );
}
