"use client";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useMemo, useState } from "react";
import { Download } from "lucide-react";
import { Badge, DataTable, Dialog, Empty, Field, PageHeader, clsx, toast, type Col } from "@/components/ui";
import { useApprove } from "@/components/cashup-approve";
import { ACTION_ROLES } from "@/lib/access";
import { CASH, canApprove, cashupSheets, openTakings, parseCounted, pendingByCashier, variance, type Takings } from "@/lib/cashup";
import type { Row } from "@/lib/collections";
import { ANCHOR, download, fmtDate, fmtDateTime, kes, nowISO } from "@/lib/format";
import { db, loadAll, useDB, useUser } from "@/lib/store";
import { XLSX_MIME, buildXlsx } from "@/lib/xlsx";

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
const tone = (state: string) => (state === "balanced" ? "ok" : state === "short" ? "bad" : "warn");
const diffOf = (c: Row) => variance(Number(c.expectedCash) || 0, Number(c.countedCash) || 0);

export default function Page() {
  const d = useDB();
  const user = useUser();
  const role = user?.role;
  const canClose = !!role && ACTION_ROLES["cashup.close"].includes(role);
  const supervisor = !!role && ACTION_ROLES["cashup.approve"].includes(role);
  const approve = useApprove();

  const mine = useMemo(() => openTakings(d.payments, user?.id ?? -1), [d.payments, user?.id]);
  const pending = useMemo(() => pendingByCashier(d.payments, ANCHOR), [d.payments]);
  const all = useMemo(() => [...d.cashups].sort((a, b) => b.id - a.id), [d.cashups]);
  const waiting = all.filter((c) => c.status === "Closed");
  // A supervisor with no takings of their own sees the approvals first. Anyone with takings to close sees that first.
  const mineFirst = !supervisor || mine.count > 0;

  const exportExcel = () => {
    const sheets = cashupSheets(d, { title: d.settings[0]?.name || "Kingdom Faith Based Hospital", generated: fmtDateTime(nowISO()), today: ANCHOR });
    download(`kingdom-hospital-cash-ups-${ANCHOR}.xlsx`, buildXlsx(sheets), XLSX_MIME);
    toast("Excel file downloaded");
  };

  const cols: Col<Row>[] = [
    { key: "no", header: "Cash-up", render: (c) => <Link href={`/billing/cash-up/${c.no}`} className="font-medium text-brand hover:underline">{c.no}</Link> },
    { key: "date", header: "Date", render: (c) => fmtDate(c.date) },
    { key: "cashier", header: "Cashier" },
    { key: "count", header: "Payments", align: "right" },
    { key: "expectedCash", header: "Cash expected", align: "right", render: (c) => kes(Number(c.expectedCash) || 0), value: (c) => Number(c.expectedCash) || 0 },
    { key: "countedCash", header: "Cash counted", align: "right", render: (c) => kes(Number(c.countedCash) || 0), value: (c) => Number(c.countedCash) || 0 },
    { key: "variance", header: "Result", align: "right", value: (c) => Number(c.variance) || 0, render: (c) => { const v = diffOf(c); return <span className={v.state === "balanced" ? "text-muted" : v.state === "short" ? "text-bad" : "text-warn"}>{v.label}</span>; } },
    { key: "status", header: "Status", render: (c) => (c.status === "Approved" ? <Badge tone="ok">Approved</Badge> : <Badge tone="warn">Waiting for approval</Badge>), value: (c) => c.status },
  ];

  return (
    <div>
      <PageHeader title="Daily cash-up"
        description="At the end of a shift, count the cash in your drawer and close your takings. Each cash-up lists the payments it covers, so the hospital can say what was collected, by whom and for what."
        actions={supervisor && <button className="btn btn-secondary" onClick={exportExcel}><Download size={15} />Download Excel</button>} />

      {canClose && mineFirst && <CloseCard t={mine} />}

      {supervisor && (
        <section className="card mb-5">
          <div className="card-head flex-wrap">
            <h2 className="card-title">Waiting for approval</h2>
            <span className="text-xs text-muted">{waiting.length === 0 ? "Nothing to check" : plural(waiting.length, "cash-up", "cash-ups")}</span>
          </div>
          {waiting.length === 0 ? <p className="px-5 py-6 text-[13px] text-muted">Every closed cash-up has been approved.</p> : (
            <ul className="divide-y divide-line-2">
              {waiting.map((c) => {
                const v = diffOf(c), can = user ? canApprove(c, user.id) : { ok: false as const, why: "own" as const, reason: "" };
                return (
                  <li key={c.id} className="px-5 py-4">
                    <div className="flex flex-wrap items-center justify-between gap-x-8 gap-y-3">
                      <div className="min-w-0">
                        <Link href={`/billing/cash-up/${c.no}`} className="font-medium text-brand hover:underline">{c.no}</Link>
                        <span className="ml-2 text-xs text-muted">{fmtDate(c.date)}</span>
                        <div className="mt-0.5 text-[13px]">{c.cashier}</div>
                      </div>
                      <dl className="grid grid-cols-2 gap-x-8 text-[13px] tabular-nums">
                        <div><dt className="text-xs text-muted">Cash expected</dt><dd>{kes(Number(c.expectedCash) || 0)}</dd></div>
                        <div><dt className="text-xs text-muted">Cash counted</dt><dd>{kes(Number(c.countedCash) || 0)}</dd></div>
                      </dl>
                      <div className="flex flex-wrap items-center gap-3">
                        <Badge tone={tone(v.state)}>{v.label}</Badge>
                        {can.ok ? <button className="btn btn-primary btn-sm" onClick={() => approve.ask(c)}>Approve</button> : <span className="text-xs text-muted">{can.why === "own" ? "Your own. Another supervisor approves it." : ""}</span>}
                      </div>
                    </div>
                    {c.note && <p className="mt-2 text-xs text-muted">Note from the cashier: {c.note}</p>}
                  </li>
                );
              })}
            </ul>
          )}
        </section>
      )}

      {supervisor && (
        <section className="card mb-5">
          <div className="card-head flex-wrap">
            <h2 className="card-title">Not yet cashed up</h2>
            <span className="text-xs text-muted">Payments taken under a cashier&apos;s name that are not in any cash-up</span>
          </div>
          {pending.length === 0 ? <Empty title="Everyone is up to date" hint="Every payment taken under a cashier's name is in a cash-up." /> : (
            <div className="scroll-thin overflow-x-auto">
              <table className="tbl">
                <thead><tr><th>Cashier</th><th className="text-right">Payments</th><th className="text-right">Cash</th><th className="text-right">Other methods</th><th className="text-right">Total</th><th>Oldest payment</th><th>Waiting</th></tr></thead>
                <tbody>
                  {pending.map((p) => (
                    <tr key={p.cashierId}>
                      <td className="font-medium">{p.cashier}</td>
                      <td className="num">{p.count}</td>
                      <td className="num">{kes(p.cash)}</td>
                      <td className="num">{kes(p.other)}</td>
                      <td className="num font-medium">{kes(p.total)}</td>
                      <td className="whitespace-nowrap">{fmtDate(p.oldest)}</td>
                      <td className="whitespace-nowrap"><Badge tone={p.daysOpen >= 3 ? "bad" : p.daysOpen >= 1 ? "warn" : "mute"}>{p.daysOpen === 0 ? "Today" : plural(p.daysOpen, "day", "days")}</Badge></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          <p className="border-t border-line-2 px-5 py-3 text-xs text-muted">Payments recorded before cash-ups were introduced have no cashier on them, so they are not listed here.</p>
        </section>
      )}

      {canClose && !mineFirst && <CloseCard t={mine} />}

      <section className="card">
        <div className="card-head flex-wrap"><h2 className="card-title">{supervisor ? "All cash-ups" : "Your cash-ups"}</h2></div>
        <DataTable rows={all} cols={cols} searchPlaceholder="Search by number, cashier or date" exportName="cash-ups" pageSize={10}
          empty={<Empty title="No cash-ups yet" hint="A cash-up appears here once a cashier closes their takings." />} />
      </section>
      {approve.node}
    </div>
  );
}

/** The cashier's own takings, the count of the drawer and the button that closes them. */
function CloseCard({ t }: { t: Takings }) {
  const router = useRouter();
  const [raw, setRaw] = useState("");
  const [note, setNote] = useState("");
  const [ask, setAsk] = useState(false);
  const [busy, setBusy] = useState(false);

  if (t.count === 0) {
    return (
      <section className="card mb-5">
        <div className="card-head"><h2 className="card-title">Your takings</h2></div>
        <p className="px-5 py-6 text-[13px] text-muted">Nothing is waiting. Payments you record at the billing desk appear here until you close them in a cash-up.</p>
      </section>
    );
  }

  const counted = parseCounted(raw);
  const diff = counted === null ? null : variance(t.cash, counted);
  const needsNote = !!diff?.needsNote;
  const ready = counted !== null && (!needsNote || note.trim() !== "");

  const close = async () => {
    if (busy || counted === null) return;
    setBusy(true);
    const res = await db.action("cashup.close", { countedCash: raw.trim(), note: note.trim() });
    setBusy(false);
    setAsk(false);
    if (!res) { void loadAll(); return; } // the error is already on screen. Reload in case the takings changed under us.
    toast(`Cash-up ${res.no} closed`);
    router.push(`/billing/cash-up/${res.no}`);
  };

  return (
    <section className="card mb-5">
      <div className="card-head flex-wrap">
        <h2 className="card-title">Your takings since your last cash-up</h2>
        <span className="text-xs text-muted">{plural(t.count, "payment", "payments")}, the oldest from {fmtDate(t.oldest)}</span>
      </div>
      <div className="grid grid-cols-1 gap-x-8 gap-y-6 p-5 lg:grid-cols-2">
        <div className="min-w-0">
          <div className="text-xs font-medium text-muted">Cash that should be in your drawer</div>
          <div className="mt-1 text-[28px] font-semibold leading-tight tabular-nums text-text">{kes(t.cash)}</div>
          <div className="scroll-thin mt-4 overflow-x-auto">
            <table className="tbl">
              <thead><tr><th>Method</th><th className="text-right">Payments</th><th className="text-right">Amount</th></tr></thead>
              <tbody>
                {t.methods.map((m) => (
                  <tr key={m.method}><td className={clsx("whitespace-nowrap", m.method === CASH ? "font-semibold" : "font-medium")}>{m.method}</td><td className="num">{m.count}</td><td className="num">{kes(m.amount)}</td></tr>
                ))}
              </tbody>
              <tfoot><tr className="font-semibold"><td className="whitespace-nowrap border-t border-line px-4 py-3">All payments</td><td className="num border-t border-line px-4 py-3">{t.count}</td><td className="num border-t border-line px-4 py-3">{kes(t.total)}</td></tr></tfoot>
            </table>
          </div>
          <p className="mt-3 text-xs text-muted">Only cash goes in the drawer. M Pesa, card, SHA and the other methods are listed so the record is complete, but you do not count them.</p>
        </div>

        <form className="min-w-0 space-y-4" onSubmit={(e) => { e.preventDefault(); if (ready) setAsk(true); }}>
          <Field label="Cash you counted (KES)" required hint="Count the notes and coins in your drawer and type the total. Type 0 if the drawer is empty.">
            <input className="input tabular-nums" inputMode="decimal" autoComplete="off" placeholder="For example 41,500" value={raw} onChange={(e) => setRaw(e.target.value)} />
          </Field>
          <div aria-live="polite" className="min-h-[26px]">
            {raw.trim() !== "" && counted === null && <p className="text-xs text-bad">Type an amount such as 41,500 or 41,500.50.</p>}
            {diff && <Badge tone={tone(diff.state)}>{diff.label}</Badge>}
          </div>
          <Field label={needsNote ? "Why does the cash not match?" : "Note"} required={needsNote} hint={needsNote ? "A cash-up that does not balance needs a reason before it can be closed." : "Optional."}>
            <textarea className="input" rows={3} maxLength={300} value={note} onChange={(e) => setNote(e.target.value)} />
          </Field>
          <button type="submit" className="btn btn-primary" disabled={!ready}>Close my cash-up</button>
        </form>
      </div>

      <Dialog open={ask} onClose={() => { if (!busy) setAsk(false); }} title="Close this cash-up?"
        footer={<><button className="btn btn-secondary" disabled={busy} onClick={() => setAsk(false)}>Go back</button><button className="btn btn-primary" disabled={busy} onClick={close}>{busy ? "Closing" : "Close cash-up"}</button></>}>
        {counted !== null && diff && (
          <div className="space-y-3 text-text">
            <p>You are closing <strong>{plural(t.count, "payment", "payments")}</strong> worth <strong>{kes(t.total)}</strong>.</p>
            <dl className="grid grid-cols-[1fr_auto] gap-y-1 tabular-nums">
              <dt className="text-muted">Cash expected</dt><dd className="text-right">{kes(t.cash)}</dd>
              <dt className="text-muted">Cash you counted</dt><dd className="text-right">{kes(counted)}</dd>
              <dt className="font-medium">Result</dt><dd className="text-right font-medium">{diff.label}</dd>
            </dl>
            <p className="text-muted">These payments are then locked into this cash-up and cannot be added to another one.</p>
          </div>
        )}
      </Dialog>
    </section>
  );
}
