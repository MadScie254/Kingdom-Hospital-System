"use client";
/** Human resources: who may check in, their setup codes and phones, and the entrance screens. */
import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { MonitorPlay, Plus } from "lucide-react";
import { Badge, DataTable, Dialog, Drawer, Empty, Field, FormGrid, PageHeader, toast } from "@/components/ui";
import { ApiError, api } from "@/lib/api";
import { AREAS, SHIFTS, SHIFT_IDS, areaName, firstName, type ShiftId } from "@/lib/duty/rules";
import { fmtDate, fmtDateTime } from "@/lib/format";
import { loadAll } from "@/lib/store";
import { messageOf } from "./result";

type Person = { id: number; staffNo: string; name: string; role: string; area: string; shift: ShiftId; active: boolean; hasPin: boolean; linkedAt: string | null; phone: string | null; codeWaiting: boolean };
type Screen = { id: number; name: string; seenAt: string | null };
type Candidate = { source: "staff" | "nurses" | "doctors"; sourceId: number; name: string; role: string };
type Overview = { people: Person[]; screens: Screen[]; candidates: Candidate[]; wifi: boolean };
type Code = { name: string; staffNo: string; code: string };
type Ask = { title: string; body: string; verb: string; run: () => void };

const hours = (id: ShiftId) => `${SHIFTS[id].name}, ${String(SHIFTS[id].from).padStart(2, "0")}:00 to ${String(SHIFTS[id].to).padStart(2, "0")}:00`;
const nextNumber = (people: Person[]) => String(Math.min(9999, people.reduce((n, p) => Math.max(n, Number(p.staffNo)), 1000) + 1));

function state(p: Person): { tone: string; text: string } {
  if (!p.active) return { tone: "mute", text: "Switched off" };
  if (p.codeWaiting) return { tone: "warn", text: "Code waiting" };
  if (p.phone) return { tone: "ok", text: "Ready" };
  return p.hasPin ? { tone: "info", text: "Screen only" } : { tone: "warn", text: "Needs a code" };
}

export function CheckInAdmin() {
  const [data, setData] = useState<Overview | null>(null);
  const [error, setError] = useState("");
  const [adding, setAdding] = useState(false);
  const [openId, setOpenId] = useState<number | null>(null);
  const [code, setCode] = useState<Code | null>(null);
  const [ask, setAsk] = useState<Ask | null>(null);

  const load = useCallback(
    () => api<Overview>("/api/duty/admin").then(
      (r) => { setData(r); setError(""); },
      (e) => { setError(messageOf(e)); if (e instanceof ApiError && e.status === 401) void loadAll(); },
    ),
    [],
  );
  useEffect(() => { load(); }, [load]);

  async function run(body: Record<string, unknown>, said?: string): Promise<Record<string, any> | null> {
    try {
      const r = await api<Record<string, any>>("/api/duty/admin", { method: "POST", body });
      if (said) toast(said);
      await load();
      return r;
    } catch (e) {
      toast(messageOf(e));
      return null;
    }
  }
  async function newCode(person: { id: number; name: string; staffNo: string }) {
    const r = await run({ op: "code", id: person.id });
    if (r) { setOpenId(null); setCode({ name: person.name, staffNo: person.staffNo, code: r.code }); }
  }

  const open = data?.people.find((p) => p.id === openId) ?? null;

  return (
    <>
      <PageHeader title="Check in" crumbs={[{ label: "Human resources", href: "/hr" }, { label: "Check in" }]} description="Staff numbers, setup codes, linked phones and the entrance screen."
        actions={<>
          <Link href="/watch" className="btn btn-secondary"><MonitorPlay size={15} />Entrance screen</Link>
          <button className="btn btn-primary" onClick={() => setAdding(true)} disabled={!data}><Plus size={15} />Add person</button>
        </>} />

      {error && <div className="card mb-4"><Empty title="Could not load check in" hint={error} action={<button className="btn btn-secondary" onClick={load}>Try again</button>} /></div>}

      {data && (
        <>
          <section className="card mb-4">
            <div className="card-head"><h2 className="card-title">Entrance screens</h2></div>
            <div className="card-pad">
              {data.screens.length === 0 ? (
                <p className="text-[13px] text-muted">No entrance screen yet. On the computer or tablet at the door, sign in as administrator, open the entrance screen and set it up.</p>
              ) : (
                <ul className="divide-y divide-line-2">
                  {data.screens.map((sc) => (
                    <li key={sc.id} className="flex items-center justify-between gap-3 py-2 first:pt-0">
                      <div>
                        <div className="text-sm font-semibold">{sc.name}</div>
                        <div className="text-xs text-muted">{sc.seenAt ? `Last used ${fmtDateTime(sc.seenAt)}` : "Not used yet"}</div>
                      </div>
                      <button className="btn btn-secondary btn-sm" onClick={() => setAsk({ title: "Remove this screen?", body: `${sc.name} stops showing codes until an administrator sets it up again.`, verb: "Remove", run: () => run({ op: "removeScreen", id: sc.id }, "Screen removed") })}>Remove</button>
                    </li>
                  ))}
                </ul>
              )}
              <label className="mt-4 flex items-start gap-3 border-t border-line-2 pt-4 text-[13px]">
                <input type="checkbox" className="mt-0.5 h-4 w-4" checked={data.wifi} onChange={(e) => run({ op: "wifi", on: e.target.checked }, e.target.checked ? "Scans now need the hospital Wi Fi" : "Scans are accepted from any connection")} />
                <span>
                  <strong className="block font-semibold">Scans count only on the hospital Wi Fi</strong>
                  <span className="text-muted">The phone must reach the internet the same way as the entrance screen. Turn this off if honest check ins are being refused.</span>
                </span>
              </label>
            </div>
          </section>

          <section className="card">
            <DataTable
              rows={data.people}
              searchPlaceholder="Search name or number"
              exportName="check-in-people"
              onRowClick={(p) => setOpenId(p.id)}
              empty={<Empty title="Nobody can check in yet" hint="Add a person, then give them their staff number and setup code." action={<button className="btn btn-primary" onClick={() => setAdding(true)}>Add person</button>} />}
              cols={[
                { key: "staffNo", header: "Number", width: 100 },
                { key: "name", header: "Name", render: (p) => <div><div className="font-semibold">{p.name}</div><div className="text-xs text-muted">{p.role}</div></div>, value: (p) => p.name },
                { key: "area", header: "Area", value: (p) => areaName(p.area) },
                { key: "shift", header: "Shift", value: (p) => SHIFTS[p.shift].name },
                { key: "phone", header: "Phone", value: (p) => (p.phone ? `${p.phone}, ${fmtDate(p.linkedAt)}` : "Not linked") },
                { key: "state", header: "Status", value: (p) => state(p).text, render: (p) => <Badge tone={state(p).tone}>{state(p).text}</Badge> },
                { key: "actions", header: "", align: "right", render: (p) => (p.active ? <button className="btn btn-secondary btn-sm" onClick={(e) => { e.stopPropagation(); newCode(p); }}>Setup code</button> : null) },
              ]}
            />
          </section>
        </>
      )}

      {adding && data && (
        <AddPerson people={data.people} candidates={data.candidates} onClose={() => setAdding(false)}
          onAdd={async (body) => {
            const r = await run({ op: "add", ...body }, "Person added");
            if (r) { setAdding(false); newCode({ id: r.id, name: body.name, staffNo: body.staffNo }); }
          }} />
      )}
      {open && (
        <EditPerson key={open.id} person={open} onClose={() => setOpenId(null)}
          onSave={async (body) => { if (await run({ op: "update", id: open.id, ...body }, "Saved")) setOpenId(null); }}
          onCode={() => newCode(open)}
          onUnlink={() => run({ op: "unlink", id: open.id }, "Phone unlinked")}
          onClearPin={() => run({ op: "clearPin", id: open.id }, "PIN cleared. A new setup code lets them choose another.")}
          onActive={() => open.active
            ? setAsk({ title: `Switch off ${open.name}?`, body: "They cannot check in, and their phone is unlinked. Past records stay.", verb: "Switch off", run: () => run({ op: "active", id: open.id, active: false }, "Switched off") })
            : run({ op: "active", id: open.id, active: true }, "Switched on")} />
      )}

      <Dialog open={!!code} onClose={() => setCode(null)} title={code ? `Setup code for ${code.name}` : ""}
        footer={<>
          <button className="btn btn-secondary" onClick={() => navigator.clipboard?.writeText(code!.code).then(() => toast("Code copied"))}>Copy code</button>
          <button className="btn btn-primary" onClick={() => setCode(null)}>Done</button>
        </>}>
        {code && (
          <>
            <p className="my-4 text-center text-[40px] font-bold tracking-[0.2em] tabular-nums text-text">{code.code}</p>
            <p>Give {firstName(code.name)} this code and the staff number <strong className="text-text">{code.staffNo}</strong>. It works once and expires in 48 hours. It is not shown again.</p>
          </>
        )}
      </Dialog>

      <Dialog open={!!ask} onClose={() => setAsk(null)} title={ask?.title ?? ""}
        footer={<>
          <button className="btn btn-secondary" onClick={() => setAsk(null)}>Keep it</button>
          <button className="btn btn-primary !bg-bad !border-bad" onClick={() => { ask!.run(); setAsk(null); }}>{ask?.verb}</button>
        </>}>
        {ask?.body}
      </Dialog>
    </>
  );
}

type Details = { name: string; role: string; area: string; shift: ShiftId };

function DetailFields({ value, onChange }: { value: Details; onChange: (next: Details) => void }) {
  const set = <K extends keyof Details>(k: K, v: Details[K]) => onChange({ ...value, [k]: v });
  return (
    <>
      <Field label="Full name" required span={2}><input className="input" value={value.name} maxLength={80} onChange={(e) => set("name", e.target.value)} /></Field>
      <Field label="Role" span={2}><input className="input" value={value.role} maxLength={60} placeholder="Nurse, cleaner, accountant" onChange={(e) => set("role", e.target.value)} /></Field>
      <Field label="Where they work">
        <select className="input" value={value.area} onChange={(e) => set("area", e.target.value)}>
          {[...AREAS].reverse().map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
        </select>
      </Field>
      <Field label="Shift">
        <select className="input" value={value.shift} onChange={(e) => set("shift", e.target.value as ShiftId)}>
          {SHIFT_IDS.map((id) => <option key={id} value={id}>{hours(id)}</option>)}
        </select>
      </Field>
    </>
  );
}

function AddPerson({ people, candidates, onClose, onAdd }: {
  people: Person[]; candidates: Candidate[]; onClose: () => void;
  onAdd: (body: Details & { staffNo: string; source: string | null; sourceId: number | null }) => void;
}) {
  const [pick, setPick] = useState("");
  const [staffNo, setStaffNo] = useState(() => nextNumber(people));
  const [details, setDetails] = useState<Details>({ name: "", role: "", area: "outpatient", shift: "day" });
  const chosen = candidates.find((c) => `${c.source}:${c.sourceId}` === pick);

  function choose(key: string) {
    setPick(key);
    const c = candidates.find((x) => `${x.source}:${x.sourceId}` === key);
    if (c) setDetails((d) => ({ ...d, name: c.name, role: c.role }));
  }

  return (
    <Drawer open onClose={onClose} title="Add person" subtitle="They get a staff number and a setup code for their phone."
      footer={<>
        <button className="btn btn-secondary" onClick={onClose}>Cancel</button>
        <button className="btn btn-primary" disabled={!/^\d{4}$/.test(staffNo) || details.name.trim().length < 3}
          onClick={() => onAdd({ ...details, staffNo, source: chosen?.source ?? null, sourceId: chosen?.sourceId ?? null })}>Add and get setup code</button>
      </>}>
      <FormGrid>
        <Field label="From the staff, nurse or doctor records" span={2}>
          <select className="input" value={pick} onChange={(e) => choose(e.target.value)}>
            <option value="">Someone not listed: type the details</option>
            {candidates.map((c) => <option key={`${c.source}:${c.sourceId}`} value={`${c.source}:${c.sourceId}`}>{c.name}{c.role ? `, ${c.role}` : ""}</option>)}
          </select>
        </Field>
        <Field label="Staff number" required hint="Four digits. The person types this." span={2}>
          <input className="input" inputMode="numeric" value={staffNo} onChange={(e) => setStaffNo(e.target.value.replace(/\D/g, "").slice(0, 4))} />
        </Field>
        <DetailFields value={details} onChange={setDetails} />
      </FormGrid>
    </Drawer>
  );
}

function EditPerson({ person, onClose, onSave, onCode, onUnlink, onClearPin, onActive }: {
  person: Person; onClose: () => void; onSave: (d: Details) => void;
  onCode: () => void; onUnlink: () => void; onClearPin: () => void; onActive: () => void;
}) {
  const [details, setDetails] = useState<Details>({ name: person.name, role: person.role, area: person.area, shift: person.shift });
  return (
    <Drawer open onClose={onClose} title={person.name} subtitle={`Staff number ${person.staffNo}`}
      footer={<>
        <button className="btn btn-secondary" onClick={onClose}>Cancel</button>
        <button className="btn btn-primary" disabled={details.name.trim().length < 3} onClick={() => onSave(details)}>Save changes</button>
      </>}>
      <FormGrid><DetailFields value={details} onChange={setDetails} /></FormGrid>
      <div className="mt-6 border-t border-line-2 pt-4">
        <h3 className="text-sm font-semibold">Phone and PIN</h3>
        <p className="mt-1 text-[13px] text-muted">
          {person.phone ? `${person.phone} linked on ${fmtDate(person.linkedAt)}.` : "No phone linked."} {person.hasPin ? "PIN chosen." : "No PIN yet."}
        </p>
        <div className="mt-3 flex flex-wrap gap-2">
          {person.active && <button className="btn btn-secondary btn-sm" onClick={onCode}>New setup code</button>}
          {person.phone && <button className="btn btn-secondary btn-sm" onClick={onUnlink}>Unlink phone</button>}
          {person.hasPin && <button className="btn btn-secondary btn-sm" onClick={onClearPin}>Clear PIN</button>}
          <button className="btn btn-danger btn-sm" onClick={onActive}>{person.active ? "Switch off" : "Switch on"}</button>
        </div>
      </div>
    </Drawer>
  );
}
