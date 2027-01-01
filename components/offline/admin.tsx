"use client";
import { useCallback, useEffect, useState } from "react";
import { CloudOff, Send } from "lucide-react";
import { api, ApiError } from "@/lib/api";
import { nairobiTime } from "@/lib/offline/mode";
import type { Status } from "@/lib/offline/types";
import { Badge, Dialog, Empty, Field, PageHeader, toast } from "../ui";

type Item = {
  id: number; kind: "field" | "gone" | "kept" | "rejected"; collection: string; recordId: string; field: string | null;
  base: unknown; pc: unknown; cloud: unknown; why: string; actor: string | null; offlineAt: string | null;
  checkedAt: string | null; checkedBy: string | null; note: string | null;
};

const KIND: Record<Item["kind"], string> = {
  field: "Changed in both places",
  gone: "Removed in the web app",
  kept: "Changed in the web app, so not deleted",
  rejected: "The web app refused it",
};
const MODE: Record<Status["mode"], { label: string; tone: string }> = {
  following: { label: "Following the web app", tone: "ok" },
  offline: { label: "Working offline", tone: "warn" },
  returning: { label: "Sending the offline work", tone: "info" },
};
const WHY: Record<string, string> = { auto: "the web app stopped answering", manual: "an administrator started it" };
const show = (v: unknown) => {
  const t = typeof v === "string" ? v : JSON.stringify(v ?? null);
  return t.length > 160 ? `${t.slice(0, 160)}…` : t;
};
const oops = (e: unknown) => (e instanceof ApiError ? e.message : "Could not reach the hospital PC. Try again.");

export function OfflineAdmin() {
  const [s, setS] = useState<Status | null>(null);
  const [items, setItems] = useState<Item[] | null>(null);
  const [checked, setChecked] = useState(false);
  const [dir, setDir] = useState<string | null>(null);
  const [asking, setAsking] = useState<"start" | "finish" | null>(null);
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [notes, setNotes] = useState<Record<number, string>>({});

  const load = useCallback(async () => {
    try { setS(await api<Status>("/api/offline/status")); } catch { /* the page keeps what it had */ }
    try { setItems((await api<{ items: Item[] }>(`/api/offline/review${checked ? "?checked=1" : ""}`)).items); } catch { setItems([]); }
  }, [checked]);
  useEffect(() => {
    load();
    const timer = setInterval(load, 15_000);
    return () => clearInterval(timer);
  }, [load]);

  const act = async (path: string, body: unknown, done: string) => {
    setBusy(true);
    try { await api(path, { method: "POST", body }); toast(done); await load(); return true; }
    catch (e) { toast(oops(e)); return false; }
    finally { setBusy(false); }
  };
  const start = async () => { if (await act("/api/offline/start", { password }, "The hospital PC is now working offline.")) { setAsking(null); setPassword(""); } };
  const finish = async () => { if (await act("/api/offline/finish", {}, "Sending the offline work to the web app.")) setAsking(null); };
  const saveDir = async () => { if (await act("/api/offline/copy-dir", { path: dir ?? "" }, dir ? "Second folder saved." : "Second folder cleared.")) setDir(null); };

  return (
    <>
      <PageHeader title="Offline system" description="The hospital PC follows the web app. If the internet goes, it keeps the hospital working, then sends the work back." />
      <div className="space-y-6">
        <section className="card grid gap-6 p-6 lg:grid-cols-[240px_1fr]">
          <div>
            <h2 className="card-title">Status</h2>
            {s && <div className="mt-2"><Badge tone={MODE[s.mode].tone}>{MODE[s.mode].label}</Badge></div>}
          </div>
          <div className="space-y-3 text-[13px]">
            {!s ? <p className="text-muted">Loading.</p> : (
              <>
                {s.mode === "offline" && s.since && <p>Working offline since {nairobiTime(s.since)}{s.reason ? `, because ${WHY[s.reason]}` : ""}.</p>}
                {s.mode === "returning" && <p>The PC is sending its offline work to the web app. It takes no new work until that is done.</p>}
                {s.mode === "following" && <p>The PC is a read-only copy while the web app can be reached.</p>}
                <dl className="grid gap-x-6 gap-y-1.5 sm:grid-cols-[200px_1fr]">
                  <dt className="text-muted">Last copy of the web app</dt><dd>{s.copiedAt ? nairobiTime(s.copiedAt) : "Not yet"}</dd>
                  {s.numbers.map((n) => (<span key={n.label} className="contents"><dt className="text-muted">{n.label} left</dt><dd>{n.left}</dd></span>))}
                  <dt className="text-muted">Hourly file of the offline work</dt><dd>{s.file.at ? `${nairobiTime(s.file.at)}${s.file.status ? `, ${s.file.status}` : ""}` : "None yet"}</dd>
                  {s.returned && (<><dt className="text-muted">Last return to the web app</dt><dd>{nairobiTime(s.returned.at)}: {s.returned.applied} changes sent, {s.returned.same} already there, {s.returned.toCheck} to check</dd></>)}
                </dl>
                {s.error && <p className="text-bad">{s.error}</p>}
                <div className="flex flex-wrap gap-3 pt-1">
                  {s.mode === "following" && <button className="btn btn-secondary" onClick={() => setAsking("start")}><CloudOff size={15} />Work offline now</button>}
                  {s.mode === "offline" && <button className="btn btn-primary" onClick={() => setAsking("finish")}><Send size={15} />Send offline work and go back online</button>}
                </div>
              </>
            )}
          </div>
        </section>

        <section className="card grid gap-6 p-6 lg:grid-cols-[240px_1fr]">
          <div>
            <h2 className="card-title">Second folder</h2>
            <p className="mt-1 text-[13px] text-muted">While the PC works offline it saves a file of the work every hour. It can save a second copy in a folder on another disk or a USB stick.</p>
          </div>
          <div className="flex flex-wrap items-end gap-3">
            <div className="min-w-[280px] flex-1">
              <Field label="Folder"><input className="input" value={dir ?? s?.copyDir ?? ""} onChange={(e) => setDir(e.target.value)} placeholder="For example D:\Offline copies" /></Field>
            </div>
            <button className="btn btn-secondary" disabled={busy || dir === null} onClick={saveDir}>Save</button>
          </div>
        </section>

        <section className="card p-6">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="card-title">Offline changes to check</h2>
              <p className="mt-1 text-[13px] text-muted">When the PC sent its work, these changes could not go in as they were. The web app's version was kept. Look at each one and re-enter it in the web app if it is still needed.</p>
            </div>
            <label className="flex items-center gap-2 text-[13px]"><input type="checkbox" checked={checked} onChange={(e) => setChecked(e.target.checked)} />Show the checked ones</label>
          </div>
          {!items ? <p className="mt-4 text-[13px] text-muted">Loading.</p> : !items.length ? (
            <Empty title={checked ? "Nothing has been checked yet" : "Nothing to check"} hint={checked ? undefined : "Every offline change went into the web app as it was."} />
          ) : (
            <div className="mt-4 overflow-x-auto">
              <table className="tbl">
                <thead><tr><th>What happened</th><th>Record</th><th>Field</th><th>The PC's version</th><th>The web app's version</th><th>Who and when</th><th>{checked ? "Checked" : "Note"}</th></tr></thead>
                <tbody>
                  {items.map((r) => (
                    <tr key={r.id}>
                      <td>{KIND[r.kind]}</td>
                      <td>{r.collection} {r.recordId}</td>
                      <td>{r.field ?? ""}</td>
                      <td className="max-w-[220px] break-words">{show(r.pc)}</td>
                      <td className="max-w-[220px] break-words">{r.cloud === null ? "Not there" : show(r.cloud)}</td>
                      <td>{r.actor ?? "Unknown"}{r.offlineAt ? `, ${nairobiTime(r.offlineAt)}` : ""}</td>
                      <td>
                        {r.checkedAt ? <span>{r.checkedBy}, {nairobiTime(r.checkedAt)}{r.note ? `: ${r.note}` : ""}</span> : (
                          <div className="flex min-w-[220px] items-center gap-2">
                            <input className="input" aria-label="Note" value={notes[r.id] ?? ""} onChange={(e) => setNotes({ ...notes, [r.id]: e.target.value })} placeholder="Note" />
                            <button className="btn btn-secondary btn-sm" disabled={busy} onClick={() => act("/api/offline/checked", { id: r.id, note: notes[r.id] ?? "" }, "Marked as checked.")}>Mark as checked</button>
                          </div>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      </div>

      <Dialog open={asking === "start"} onClose={() => setAsking(null)} title="Work offline now"
        footer={<><button className="btn btn-secondary" onClick={() => setAsking(null)}>Cancel</button><button className="btn btn-primary" disabled={busy || !password} onClick={start}>Work offline</button></>}>
        <p className="mb-3 text-[13px]">The PC stops following the web app and takes work itself. Staff sign in here with their usual email and password. Enter your password to confirm.</p>
        <Field label="Your password"><input className="input" type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} onKeyDown={(e) => e.key === "Enter" && password && start()} /></Field>
      </Dialog>
      <Dialog open={asking === "finish"} onClose={() => setAsking(null)} title="Send offline work and go back online"
        footer={<><button className="btn btn-secondary" onClick={() => setAsking(null)}>Not yet</button><button className="btn btn-primary" disabled={busy} onClick={finish}>Send the work</button></>}>
        <p className="text-[13px]">The PC takes no new work while it sends what was done offline to the web app. Changes the web app already has a different version of are listed here to check. Then the PC goes back to being a read-only copy.</p>
      </Dialog>
    </>
  );
}
