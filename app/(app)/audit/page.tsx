"use client";
import Link from "next/link";
import { useEffect, useMemo, useRef, useState } from "react";
import { Download, Search, ShieldCheck, X } from "lucide-react";
import { Badge, Empty, Field, PageHeader, clsx, toast } from "@/components/ui";
import { ApiError, api } from "@/lib/api";
import { AREA_KEYS, AREA_LABEL, actorLabel, areaOf, auditScope, auditSheets, changeLines, changeTitle, describeAudit, groupByDay, integrityMessage, recordRef, type AreaKey, type AuditChange, type AuditEntry, type Integrity } from "@/lib/audit-trail";
import { EXPORT_MAX, EXPORT_PAGE, RANGES, auditQueryString, collectAudit, dayHeading, defaultFilters, filtersNote, rangeDates, rangeOf, summaryLine, type AuditFilters, type AuditPage } from "@/lib/audit-filters";
import { ANCHOR, download, fmtDateTime, fmtTime, group, nowISO } from "@/lib/format";
import { loadAll, useDB, useUser } from "@/lib/store";
import { XLSX_MIME, buildXlsx } from "@/lib/xlsx";

const PAGE = 100;
const AREA_TONE: Record<AreaKey, string> = { money: "info", care: "steel", access: "warn", other: "mute" };
const oops = (e: unknown) => (e instanceof ApiError ? e.message : "Could not reach the server. Check your connection and try again.");
/** A 401 means the person's access ended. Asking for the records again makes the app notice and open the sign in page. */
const checkSignedIn = (e: unknown) => { if (e instanceof ApiError && e.status === 401) void loadAll(); };

export default function Page() {
  const user = useUser();
  const d = useDB();
  const scope = auditScope(user?.role);

  const [filters, setFilters] = useState<AuditFilters>(() => defaultFilters(ANCHOR));
  const [typed, setTyped] = useState("");
  const [list, setList] = useState<AuditPage | null>(null);
  const [status, setStatus] = useState<"loading" | "ready" | "error">("loading");
  const [error, setError] = useState("");
  const [retry, setRetry] = useState(0);
  const [loadingOlder, setLoadingOlder] = useState(false);
  const [preparing, setPreparing] = useState<number | null>(null);
  const [checking, setChecking] = useState(false);
  const [integrity, setIntegrity] = useState<Integrity | null>(null);
  const latest = useRef(0);

  const backwards = !!filters.from && !!filters.to && filters.from > filters.to;
  const asking = auditQueryString(filters, { limit: PAGE });

  // The search box asks the server once typing pauses, or at once on Enter.
  useEffect(() => {
    const id = setTimeout(() => setFilters((f) => (f.q === typed.trim() ? f : { ...f, q: typed.trim() })), 300);
    return () => clearTimeout(id);
  }, [typed]);

  // Any change to the filters starts again from the newest entry. Only the newest question's answer is used.
  useEffect(() => {
    const mine = ++latest.current;
    if (!scope || backwards) return;
    setStatus("loading");
    api<AuditPage>(`/api/audit?${asking}`)
      .then((r) => { if (latest.current === mine) { setList(r); setError(""); setStatus("ready"); } })
      .catch((e) => { if (latest.current === mine) { setError(oops(e)); setStatus("error"); checkSignedIn(e); } });
  }, [asking, scope, backwards, retry]);

  async function showOlder() {
    if (!list || list.nextBefore === null || loadingOlder) return;
    const mine = latest.current;
    setLoadingOlder(true);
    try {
      const r = await api<AuditPage>(`/api/audit?${auditQueryString(filters, { limit: PAGE, before: list.nextBefore })}`);
      if (latest.current === mine) setList((cur) => (cur ? { entries: [...cur.entries, ...r.entries], total: r.total, nextBefore: r.nextBefore } : r));
    } catch (e) {
      if (latest.current === mine) { toast(oops(e)); checkSignedIn(e); }
    } finally {
      setLoadingOlder(false);
    }
  }

  async function exportExcel() {
    if (!scope || preparing !== null) return;
    setPreparing(0);
    try {
      const got = await collectAudit((before) => api<AuditPage>(`/api/audit?${auditQueryString(filters, { limit: EXPORT_PAGE, before })}`), EXPORT_MAX, setPreparing);
      const held = group(got.entries.length, 0);
      const cut = got.truncated ? ` This file holds the newest ${held} of ${group(got.total, 0)} entries. Choose fewer dates to get the rest.` : "";
      const name = `kingdom-hospital-audit-trail-${filters.from || "start"}-to-${filters.to || ANCHOR}.xlsx`;
      const sheets = auditSheets(got.entries, { title: d.settings[0]?.name || "Kingdom Faith Based Hospital", generated: fmtDateTime(nowISO()), note: filtersNote(filters, scope) + cut });
      download(name, buildXlsx(sheets), XLSX_MIME);
      toast(got.truncated ? `Downloaded the newest ${held} entries. Choose fewer dates to get the rest.` : `Downloaded ${name}`);
    } catch (e) {
      toast(oops(e));
      checkSignedIn(e);
    } finally {
      setPreparing(null);
    }
  }

  async function checkTrail() {
    if (checking) return;
    setChecking(true);
    setIntegrity(null);
    try {
      setIntegrity(await api<Integrity>("/api/audit/verify"));
    } catch (e) {
      toast(oops(e));
      checkSignedIn(e);
    } finally {
      setChecking(false);
    }
  }

  const answer = integrity && integrityMessage(integrity);
  const days = useMemo(() => (list ? groupByDay(list.entries) : []), [list]);
  const range = rangeOf(filters.from, filters.to, ANCHOR);
  const narrowed = !!filters.area || !!filters.q || !!filters.who;
  const untouched = range === "week" && !narrowed && !typed.trim();
  const clear = () => { setTyped(""); setFilters(defaultFilters(ANCHOR)); };

  if (!scope) return <Empty title="The audit trail is not part of your access" hint="Only the administrator and accounts read it." />;

  return (
    <div>
      <PageHeader title="Audit trail"
        description={scope === "money"
          ? "Every change to invoices, payments, cash-ups, expenses, service items, pharmacy sales and SHA claims: who did it, when, and the values before and after."
          : "Every change anyone makes, with the values before and after, and who signed in, opened a patient's record or downloaded a file."}
        actions={
          <>
            {scope === "all" && (
              <button className="btn btn-secondary" onClick={checkTrail} disabled={checking}>
                <ShieldCheck size={15} />{checking ? "Checking" : "Check the trail"}
              </button>
            )}
            <button className="btn btn-secondary" onClick={exportExcel} disabled={preparing !== null || status !== "ready" || !list || list.total === 0}>
              <Download size={15} />{preparing === null ? "Download Excel" : `Preparing ${group(preparing, 0)} entries`}
            </button>
          </>
        } />

      {answer && (
        <p role={answer.ok ? "status" : "alert"} className={clsx("card no-print mb-5 px-4 py-3 text-[13px] font-medium sm:px-5", answer.ok ? "text-ok" : "text-bad")}>{answer.text}</p>
      )}

      <section className="card no-print mb-5" aria-label="Filters">
        <div className="space-y-3 p-4">
          <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
            <div role="group" aria-label="Quick dates" className="flex flex-wrap gap-1.5">
              {RANGES.map((r) => (
                <button key={r.key} type="button" aria-pressed={range === r.key} className={clsx("btn btn-sm", range === r.key ? "btn-primary" : "btn-secondary")}
                  onClick={() => setFilters((f) => ({ ...f, ...rangeDates(r.key, ANCHOR) }))}>{r.label}</button>
              ))}
            </div>
            {!untouched && <button type="button" className="btn btn-ghost btn-sm" onClick={clear}>Clear filters</button>}
          </div>
          <div className="grid grid-cols-2 gap-3 sm:flex sm:items-end">
            <Field label="From"><input type="date" className="input" value={filters.from} max={filters.to || undefined} onChange={(e) => setFilters((f) => ({ ...f, from: e.target.value }))} /></Field>
            <Field label="To"><input type="date" className="input" value={filters.to} min={filters.from || undefined} onChange={(e) => setFilters((f) => ({ ...f, to: e.target.value }))} /></Field>
            {scope === "all" && (
              <Field label="Area">
                <select className="input" value={filters.area} onChange={(e) => setFilters((f) => ({ ...f, area: e.target.value as AreaKey | "" }))}>
                  <option value="">Everything</option>
                  {AREA_KEYS.map((k) => <option key={k} value={k}>{AREA_LABEL[k]}</option>)}
                </select>
              </Field>
            )}
            <div className="col-span-2 sm:flex-1">
              <Field label="Search">
                <span className="relative block">
                  <Search size={15} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-faint" aria-hidden />
                  <input type="search" className="input pl-9" placeholder="Name, email, invoice, action or address" maxLength={80} value={typed}
                    onChange={(e) => setTyped(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter") setFilters((f) => ({ ...f, q: typed.trim() })); }} />
                </span>
              </Field>
            </div>
          </div>
        </div>
        {filters.who && (
          <div className="flex flex-wrap items-center gap-2 border-t border-line-2 px-4 py-2.5 text-[13px]">
            <span className="text-muted">Only entries by</span>
            <span className="inline-flex max-w-full items-center gap-1 rounded-full border border-line bg-surface py-0.5 pl-2.5 pr-1 font-medium">
              <span className="truncate">{filters.who}</span>
              <button type="button" className="btn btn-ghost btn-icon !h-6 !w-6" aria-label="Show everyone's entries" onClick={() => setFilters((f) => ({ ...f, who: "" }))}><X size={13} /></button>
            </span>
          </div>
        )}
        {backwards && <p className="border-t border-line-2 px-4 py-2.5 text-[13px] text-bad" role="alert">The start date is after the end date.</p>}
      </section>

      <p className="mb-2 min-h-[20px] text-[13px] text-muted" aria-live="polite">
        {backwards || status === "error" ? "" : list ? summaryLine(list.entries.length, list.total) : "Loading the audit trail"}
      </p>

      <section className={clsx("card overflow-hidden", status === "loading" && list && "opacity-60 transition-opacity")} aria-busy={status === "loading"}>
        {backwards ? (
          <Empty title="Check the dates" hint="The start date is after the end date." />
        ) : status === "error" ? (
          <Empty title="The audit trail could not be loaded" hint={error} action={<button className="btn btn-secondary" onClick={() => setRetry((n) => n + 1)}>Try again</button>} />
        ) : !list ? (
          <p className="px-5 py-12 text-center text-[13px] text-muted" role="status">Loading the audit trail</p>
        ) : list.entries.length === 0 ? (
          range === "all" && !narrowed ? (
            <Empty title="Nothing has been recorded yet" hint="An entry appears here as soon as someone changes something." />
          ) : (
            <Empty title="No entries match" hint={untouched ? "Nothing was recorded in the last 7 days." : "Try more days, or choose Clear filters above."}
              action={untouched ? <button className="btn btn-secondary" onClick={() => setFilters((f) => ({ ...f, ...rangeDates("all", ANCHOR) }))}>Show all time</button> : undefined} />
          )
        ) : (
          <>
            <div className="hidden grid-cols-[64px_minmax(0,1.2fr)_minmax(0,2fr)_minmax(0,1fr)] gap-x-4 border-b border-line bg-[#f6f9fe] px-5 py-2.5 text-xs font-semibold text-muted sm:grid" aria-hidden>
              <span>Time</span><span>Who</span><span>What happened</span><span>Record</span>
            </div>
            {days.map((g) => {
              const h = dayHeading(g.date, ANCHOR);
              return (
                <div key={g.date}>
                  <h2 className="flex items-baseline gap-2 border-b border-line-2 bg-surface px-4 py-2 text-[13px] font-semibold text-text sm:px-5">
                    {h.text}{h.tag && <span className="text-xs font-normal text-muted">{h.tag}</span>}
                  </h2>
                  <ul className="divide-y divide-line-2 border-b border-line-2">
                    {g.entries.map((e) => <Row key={e.id} e={e} onWho={(actor) => setFilters((f) => ({ ...f, who: actor }))} />)}
                  </ul>
                </div>
              );
            })}
            {list.nextBefore !== null && (
              <div className="p-4 text-center">
                <button className="btn btn-secondary" onClick={showOlder} disabled={loadingOlder}>{loadingOlder ? "Loading" : "Show older entries"}</button>
              </div>
            )}
          </>
        )}
        <p className="px-4 py-3 text-xs text-muted sm:px-5">Nothing on this list can be edited or removed. For a changed record it keeps the values from before and after. Signing in and out, opening a patient's record and downloading a file are recorded too.</p>
      </section>
    </div>
  );
}

function Row({ e, onWho }: { e: AuditEntry; onWho: (actor: string) => void }) {
  const who = actorLabel(e), area = areaOf(e.collection), ref = recordRef(e);
  return (
    <li className="grid grid-cols-[3rem_minmax(0,1fr)] gap-x-3 gap-y-1 px-4 py-3 text-[13px] sm:grid-cols-[64px_minmax(0,1.2fr)_minmax(0,2fr)_minmax(0,1fr)] sm:gap-x-4 sm:px-5">
      <time className="tabular-nums text-muted" dateTime={e.at}>{fmtTime(e.at)}</time>
      <div className="min-w-0">
        <button type="button" onClick={() => onWho(e.actor)} title="Show only this person's entries" className="block max-w-full truncate text-left font-medium hover:text-brand hover:underline">{who.name}</button>
        {who.sub && <div className="truncate text-xs text-muted">{who.sub}</div>}
      </div>
      <div className="col-start-2 min-w-0 sm:col-start-auto">
        <span title={e.action}>{describeAudit(e)}</span>{" "}<Badge tone={AREA_TONE[area]} plain>{AREA_LABEL[area]}</Badge>
        {e.detail && <div className="truncate text-xs text-muted">{e.detail}</div>}
        {!!e.changes?.length && <Changes changes={e.changes} />}
      </div>
      {ref.text && (
        <div className="col-start-2 min-w-0 break-words sm:col-start-auto">
          {ref.href ? <Link href={ref.href} className="font-medium text-brand hover:underline">{ref.text}</Link> : <span className="text-muted">{ref.text}</span>}
        </div>
      )}
    </li>
  );
}

/** The values behind an entry, closed until asked for. */
function Changes({ changes }: { changes: AuditChange[] }) {
  return (
    <details className="mt-1">
      <summary className="cursor-pointer text-xs font-medium text-brand">What changed</summary>
      <div className="mt-2 space-y-2">
        {changes.map((c, i) => (
          <div key={i} className="rounded-lg border border-line-2 bg-surface p-2.5 text-xs">
            <div className="font-semibold">{changeTitle(c)} <span className="font-normal text-muted">{c.op === "create" ? "added" : c.op === "delete" ? "removed" : "changed"}</span></div>
            <dl className="mt-1 space-y-0.5">
              {changeLines(c).map((l) => (
                <div key={l.field} className="grid grid-cols-[7rem_minmax(0,1fr)] gap-x-2">
                  <dt className="break-words text-muted">{l.field}</dt>
                  <dd className="break-words">
                    {c.op === "update" ? <><del className="text-muted">{l.before}</del> <span aria-hidden>→</span> <ins className="font-medium no-underline">{l.after}</ins></> : l.after ?? l.before}
                  </dd>
                </div>
              ))}
            </dl>
          </div>
        ))}
      </div>
    </details>
  );
}
