"use client";
import { useMemo, useState } from "react";
import Link from "next/link";
import clsx from "clsx";
import { Bar, BarChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { AlertTriangle, Banknote, Clock, Download, Hourglass, Receipt, TrendingUp, Wallet, Percent } from "lucide-react";
import { Badge, Empty, Field, PageHeader, Stat, Tabs, toast } from "@/components/ui";
import { useDB, useUser } from "@/lib/store";
import { canRead } from "@/lib/access";
import { AGEING_BUCKETS, ageingReport, bucketFor, type AgeingReport } from "@/lib/ageing";
import { ageingSheets, buildReport, reportSheets } from "@/lib/reports";
import { XLSX_MIME, buildXlsx } from "@/lib/xlsx";
import { ANCHOR, addDays, download, fmtDate, fmtDateTime, group, kes, nowISO } from "@/lib/format";

export default function Reports() {
  const d = useDB();
  const role = useUser()?.role;
  const [tab, setTab] = useState("financial");
  const [from, setFrom] = useState(addDays(ANCHOR, -29));
  const [to, setTo] = useState(ANCHOR);
  const [rate, setRate] = useState("20");

  // A desk that cannot read consultations or lab requests would only see zeros in those columns, so they are left out.
  const clinical = { visits: canRead(role, "visits"), labs: canRead(role, "labOrders"), admissions: canRead(role, "admissions") };
  const r = useMemo(() => buildReport(d, from, to), [d, from, to]);
  const owed = useMemo(() => ageingReport(d.invoices, d.patients, ANCHOR), [d.invoices, d.patients]);

  function exportExcel() {
    const ageingOnly = tab === "ageing";
    const file = ageingOnly ? `kingdom-hospital-ageing-${ANCHOR}.xlsx` : `kingdom-hospital-report-${from}-to-${to}.xlsx`;
    try {
      const o = { from, to, rate: Number(rate) || 0, asOf: ANCHOR, generated: fmtDateTime(nowISO()), clinical };
      download(file, buildXlsx(ageingOnly ? ageingSheets(d, o) : reportSheets(d, o)), XLSX_MIME);
      toast(`Downloaded ${file}`);
    } catch {
      toast("The Excel file could not be made. Print the report instead, and tell the administrator.");
    }
  }

  const Th = ({ children, right }: { children?: React.ReactNode; right?: boolean }) => <th className={right ? "text-right" : ""}>{children}</th>;
  return (
    <div>
      <PageHeader title="Reports" description="Financial position and activity for any date range, and who owes the hospital money." />
      <div className="no-print mb-5 flex flex-wrap items-end gap-3">
        {tab !== "ageing" && <><Field label="From"><input type="date" className="input" value={from} onChange={(e) => setFrom(e.target.value)} /></Field><Field label="To"><input type="date" className="input" value={to} onChange={(e) => setTo(e.target.value)} /></Field></>}
        <button className="btn btn-secondary" onClick={() => window.print()}>Print report</button>
        <button className="btn btn-secondary" onClick={exportExcel}><Download size={15} />{tab === "ageing" ? "Download ageing (Excel)" : "Download Excel"}</button>
      </div>
      {tab !== "ageing" && (
        <div className="mb-5 grid grid-cols-2 gap-3 lg:grid-cols-4">
          <Stat label="Billed" value={kes(r.billed, 0)} hint={`${r.invs.length} invoices, ${kes(r.disc, 0)} discounts`} icon={Receipt} tone="brand" />
          <Stat label="Collected" value={kes(r.collected, 0)} icon={Wallet} tone="ok" />
          <Stat label="Outstanding" value={kes(r.out, 0)} icon={Banknote} tone="warn" />
          <Stat label="Net cash" value={kes(r.collected - r.expense, 0)} hint={`After ${kes(r.expense, 0)} expenses`} icon={TrendingUp} tone={r.collected - r.expense >= 0 ? "steel" : "bad"} />
        </div>
      )}
      <Tabs value={tab} onChange={setTab} tabs={[{ value: "financial", label: "Financial summary" }, { value: "ageing", label: "Ageing", count: owed.overdueCount || undefined }, { value: "sales", label: "Collections" }, { value: "expenses", label: "Expenses" }, { value: "doctors", label: "Doctor revenue" }, { value: "activity", label: "Daily activity" }]} />
      <div className="mt-5">
        {tab === "financial" && (
          <div className="grid gap-5 lg:grid-cols-2">
            <section className="card overflow-x-auto"><div className="card-head"><h2 className="card-title">Income by service area</h2></div><table className="tbl"><thead><tr><Th>Service area</Th><Th right>Invoices</Th><Th right>Gross</Th><Th right>Discount</Th><Th right>Paid so far</Th></tr></thead><tbody>{r.sources.map((s) => <tr key={s.s}><td className="font-medium">{s.s}</td><td className="num">{s.n}</td><td className="num">{kes(s.gross, 0)}</td><td className="num">{kes(-s.disc, 0)}</td><td className="num">{kes(s.paid, 0)}</td></tr>)}<tr className="font-semibold"><td>Total</td><td className="num">{r.invs.length}</td><td className="num">{kes(r.sources.reduce((a, s) => a + s.gross, 0), 0)}</td><td className="num">{kes(-r.disc, 0)}</td><td className="num">{kes(r.sources.reduce((a, s) => a + s.paid, 0), 0)}</td></tr></tbody></table></section>
            <section className="card overflow-x-auto"><div className="card-head"><h2 className="card-title">Expenses by category</h2></div><table className="tbl"><thead><tr><Th>Category</Th><Th right>Entries</Th><Th right>Amount</Th></tr></thead><tbody>{r.cats.map((c) => <tr key={c.c}><td className="font-medium">{c.c}</td><td className="num">{c.n}</td><td className="num">{kes(c.amt, 0)}</td></tr>)}<tr className="font-semibold"><td>Total</td><td className="num">{r.cats.reduce((a, c) => a + c.n, 0)}</td><td className="num">{kes(r.expense, 0)}</td></tr></tbody></table></section>
          </div>
        )}
        {tab === "ageing" && <Ageing a={owed} />}
        {tab === "sales" && (
          <div className="grid gap-5 xl:grid-cols-3">
            <section className="card xl:col-span-2"><div className="card-head"><h2 className="card-title">Collected per day</h2></div><div className="h-[280px] px-3 pb-3 pt-5"><ResponsiveContainer width="100%" height="100%"><BarChart data={r.days} margin={{ top: 4, right: 8, left: 0, bottom: 0 }}><CartesianGrid vertical={false} stroke="#e6e9ed" /><XAxis dataKey="label" tickLine={false} axisLine={false} tick={{ fontSize: 11, fill: "#59646e" }} interval="preserveStartEnd" /><YAxis tickLine={false} axisLine={false} tick={{ fontSize: 11, fill: "#59646e" }} width={48} tickFormatter={(v) => (v >= 1000 ? `${v / 1000}K` : String(v))} /><Tooltip cursor={{ fill: "#f4f5f7" }} contentStyle={{ borderRadius: 8, border: "1px solid #dde1e6", fontSize: 12 }} formatter={(v) => [kes(Number(v), 0), "Collected"]} /><Bar dataKey="collected" fill="#2a6fae" radius={[3, 3, 0, 0]} maxBarSize={22} /></BarChart></ResponsiveContainer></div></section>
            <section className="card"><div className="card-head"><h2 className="card-title">By payment method</h2></div><div className="space-y-4 p-5">{r.methods.map((m) => <div key={m.m}><div className="mb-1.5 flex justify-between text-[13px]"><span>{m.m}</span><span className="tabular-nums text-muted">{kes(m.amt, 0)}</span></div><div className="h-2 overflow-hidden rounded-full bg-surface"><div className="h-full rounded-full bg-brand" style={{ width: `${(m.amt / (r.methods[0]?.amt || 1)) * 100}%` }} /></div></div>)}</div></section>
          </div>
        )}
        {tab === "expenses" && <section className="card overflow-x-auto"><table className="tbl"><thead><tr><Th>Date</Th><Th>Description</Th><Th>Category</Th><Th>Paid by</Th><Th right>Amount</Th></tr></thead><tbody>{r.exps.map((e) => <tr key={e.id}><td>{fmtDate(e.date)}</td><td className="font-medium">{e.description}</td><td>{e.category}</td><td>{e.method}</td><td className="num">{kes(e.amount)}</td></tr>)}</tbody></table></section>}
        {tab === "doctors" && (
          <section className="card overflow-x-auto"><div className="card-head"><h2 className="card-title">Revenue by doctor</h2><label className="flex items-center gap-2 text-[13px]"><Percent size={14} className="text-faint" />Commission rate<input className="input w-20" type="number" min={0} max={100} value={rate} onChange={(e) => setRate(e.target.value)} aria-label="Commission rate" /></label></div><table className="tbl"><thead><tr><Th>Doctor</Th><Th right>Invoices</Th><Th right>Billed</Th><Th right>Commission</Th></tr></thead><tbody>{r.docs.map((x) => <tr key={x.x.id}><td className="font-medium">{x.x.name}<div className="text-xs font-normal text-muted">{x.x.specialty}</div></td><td className="num">{x.n}</td><td className="num">{kes(x.billed, 0)}</td><td className="num font-semibold">{kes(x.billed * (Number(rate) / 100), 0)}</td></tr>)}</tbody></table></section>
        )}
        {tab === "activity" && <section className="card overflow-x-auto"><table className="tbl"><thead><tr><Th>Date</Th><Th right>Invoices</Th><Th right>Payments</Th><Th right>Collected</Th>{clinical.visits && <Th right>Consultations</Th>}{clinical.labs && <Th right>Lab requests</Th>}{clinical.admissions && <Th right>Admissions</Th>}</tr></thead><tbody>{[...r.days].reverse().map((x) => <tr key={x.dt}><td>{fmtDate(x.dt)}</td><td className="num">{x.inv}</td><td className="num">{x.pays}</td><td className="num">{kes(x.collected, 0)}</td>{clinical.visits && <td className="num">{x.visits}</td>}{clinical.labs && <td className="num">{x.labs}</td>}{clinical.admissions && <td className="num">{x.admits}</td>}</tr>)}</tbody></table></section>}
      </div>
    </div>
  );
}

// Greener while the money is not yet late, then amber, then red as the debt gets old.
const BAR = ["bg-ok", "bg-warn/45", "bg-warn", "bg-bad/70", "bg-bad"];
const AMOUNT_TONE = ["", "", "text-warn", "text-bad", "text-bad"];
const BADGE_TONE = ["ok", "warn", "warn", "bad", "bad"];
const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
const pct = (n: number, whole: number) => (whole > 0 ? `${Math.round((n / whole) * 100)}%` : "0%");
const age = (days: number) => (days > 0 ? `${plural(days, "day", "days")} past due` : "Not yet due");

/** Who owes the hospital money, and for how long. As at today, whatever dates are set on the other tabs. */
function Ageing({ a }: { a: AgeingReport }) {
  if (a.count === 0) return <Empty title="Nothing is owed" hint="Every invoice that is not a draft has been paid in full." />;
  const oldest = a.invoices[0];
  return (
    <div>
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Stat label="Owed today" value={kes(a.total, 0)} hint={`${plural(a.count, "unpaid invoice", "unpaid invoices")}, ${plural(a.patients.length, "patient", "patients")}`} icon={Banknote} tone="brand" />
        <Stat label="Past due" value={kes(a.overdue, 0)} hint={`${plural(a.overdueCount, "invoice", "invoices")}, ${pct(a.overdue, a.total)} of what is owed`} icon={AlertTriangle} tone={a.overdue > 0 ? "bad" : "ok"} />
        <Stat label="Over 90 days" value={kes(a.buckets[4], 0)} hint={plural(a.counts[4], "invoice", "invoices")} icon={Clock} tone={a.buckets[4] > 0 ? "bad" : "ok"} />
        <Stat label="Oldest debt" value={oldest.daysPastDue > 0 ? plural(oldest.daysPastDue, "day", "days") : "Not yet due"} hint={`${oldest.patient}, ${oldest.no}`} icon={Hourglass} tone={oldest.daysPastDue > 0 ? "warn" : "ok"} />
      </div>

      <section className="card mt-5">
        <div className="card-head flex-wrap"><h2 className="card-title">How old is what is owed</h2><span className="text-xs text-muted">As at {fmtDate(a.asOf)}, counted from the due date</span></div>
        <div className="p-5">
          <div className="flex h-3 overflow-hidden rounded-full bg-surface" role="img" aria-label={`${kes(a.total, 0)} owed. ${AGEING_BUCKETS.map((b, i) => `${b}: ${kes(a.buckets[i], 0)}`).join(". ")}.`}>
            {a.buckets.map((n, i) => n > 0 && <div key={i} className={BAR[i]} style={{ width: `${(n / a.total) * 100}%` }} />)}
          </div>
          <dl className="mt-4 grid grid-cols-2 gap-x-4 gap-y-4 sm:grid-cols-5">
            {AGEING_BUCKETS.map((label, i) => (
              <div key={label}>
                <dt className="flex items-center gap-2 text-xs text-muted"><span className={clsx("h-2.5 w-2.5 rounded-sm", BAR[i])} aria-hidden />{label}</dt>
                <dd className={clsx("mt-1 text-[15px] font-semibold tabular-nums", a.buckets[i] > 0 ? AMOUNT_TONE[i] : "text-faint")}>{kes(a.buckets[i], 0)}</dd>
                <dd className="text-xs text-muted">{plural(a.counts[i], "invoice", "invoices")}, {pct(a.buckets[i], a.total)}</dd>
              </div>
            ))}
          </dl>
        </div>
      </section>

      <section className="card mt-5 overflow-x-auto">
        <div className="card-head flex-wrap"><h2 className="card-title">Who owes what</h2><span className="text-xs text-muted">Amounts in KES, biggest debt first</span></div>
        <table className="tbl">
          <thead><tr><th>Patient</th><th className="text-right">Invoices</th>{AGEING_BUCKETS.map((b) => <th key={b} className="text-right">{b}</th>)}<th className="text-right">Total owed</th><th className="text-right">Oldest</th></tr></thead>
          <tbody>
            {a.patients.map((p) => (
              <tr key={p.patientId} className="whitespace-nowrap">
                <td><div className="font-medium">{p.patient}</div><div className="text-xs text-muted">{p.mrn}{p.mrn && p.phone ? ", " : ""}{p.phone && <a href={`tel:${p.phone.replace(/[^+\d]/g, "")}`} className="text-brand hover:underline">{p.phone}</a>}</div></td>
                <td className="num">{p.invoices}</td>
                {p.buckets.map((n, i) => <td key={i} className={clsx("num", n === 0 ? "text-faint" : AMOUNT_TONE[i])}>{group(n, 0)}</td>)}
                <td className="num font-semibold">{group(p.balance, 0)}</td>
                <td className={clsx("num", AMOUNT_TONE[bucketFor(p.oldestDaysPastDue)])}>{age(p.oldestDaysPastDue)}</td>
              </tr>
            ))}
            <tr className="font-semibold">
              <td>Total</td><td className="num">{a.count}</td>
              {a.buckets.map((n, i) => <td key={i} className="num">{group(n, 0)}</td>)}
              <td className="num">{group(a.total, 0)}</td><td />
            </tr>
          </tbody>
        </table>
      </section>

      <section className="card mt-5 overflow-x-auto">
        <div className="card-head flex-wrap"><h2 className="card-title">Unpaid invoices, oldest first</h2><span className="text-xs text-muted">Amounts in KES</span></div>
        <table className="tbl">
          <thead><tr><th>Invoice</th><th>Patient</th><th>Issued</th><th>Due</th><th>Age</th><th className="text-right">Total</th><th className="text-right">Paid</th><th className="text-right">Balance</th></tr></thead>
          <tbody>
            {a.invoices.map((i) => (
              <tr key={i.no} className="whitespace-nowrap">
                <td><Link href={`/billing/${i.no}`} className="font-semibold text-brand hover:underline">{i.no}</Link></td>
                <td className="font-medium">{i.patient}</td>
                <td>{fmtDate(i.date)}</td>
                <td>{fmtDate(i.dueDate)}</td>
                <td><Badge tone={BADGE_TONE[i.bucket]}>{age(i.daysPastDue)}</Badge></td>
                <td className="num">{group(i.total, 0)}</td>
                <td className={clsx("num", i.paid <= 0 && "text-faint")}>{group(i.paid, 0)}</td>
                <td className="num font-semibold">{group(i.balance, 0)}</td>
              </tr>
            ))}
            <tr className="font-semibold"><td>Total</td><td colSpan={4} /><td className="num">{group(a.invoices.reduce((s, i) => s + i.total, 0), 0)}</td><td className="num">{group(a.invoices.reduce((s, i) => s + i.paid, 0), 0)}</td><td className="num">{group(a.total, 0)}</td></tr>
          </tbody>
        </table>
      </section>
    </div>
  );
}
