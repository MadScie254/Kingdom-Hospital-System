"use client";
/** Human resources: who may check in, what waits to be confirmed, the hospital's location and the entrance screens. */
import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { MonitorPlay, Plus } from "lucide-react";
import { Badge, DataTable, Dialog, Drawer, Empty, Field, FormGrid, PageHeader, toast } from "@/components/ui";
import { ApiError, api } from "@/lib/api";
import { AREAS, PLACE_METRES, SHIFTS, SHIFT_IDS, areaName, type ShiftId } from "@/lib/duty/rules";
import { fmtDate, fmtDateTime } from "@/lib/format";
import { loadAll } from "@/lib/store";
import { messageOf } from "./result";

type Person = { id: number; staffNo: string; name: string; role: string; area: string; shift: ShiftId; active: boolean; linkedAt: string | null; phone: string | null; phoneStatus: "new" | "ok" | null };
type Screen = { id: number; name: string; seenAt: string | null };
type Candidate = { source: "staff" | "nurses" | "doctors"; sourceId: number; name: string; role: string };
type PendingPhone = { id: number; status: "new" | "waiting"; staffNo: string; name: string; label: string | null; linkedAt: string; records: number; current: string | null };
type PendingShift = { id: number; staffNo: string; name: string; date: string; checkIn: string; checkOut: string; note: string | null; early: boolean; inWaits: boolean; outWaits: boolean };
type Overview = { people: Person[]; screens: Screen[]; candidates: Candidate[]; wifi: boolean; place: { lat: number; lng: number } | null; pending: { phones: PendingPhone[]; shifts: PendingShift[] } };
type Ask = { title: string; body: string; verb: string; run: () => void };

const hours = (id: ShiftId) => `${SHIFTS[id].name}, ${String(SHIFTS[id].from).padStart(2, "0")}:00 to ${String(SHIFTS[id].to).padStart(2, "0")}:00`;
const nextNumber = (people: Person[]) => String(Math.min(9999, people.reduce((n, p) => Math.max(n, Number(p.staffNo)), 1000) + 1));

function state(p: Person): { tone: string; text: string } {
  if (!p.active) return { tone: "mute", text: "Switched off" };
  if (p.phoneStatus === "new") return { tone: "warn", text: "Phone to confirm" };
  return p.phone ? { tone: "ok", text: "Ready" } : { tone: "info", text: "No phone yet" };
}

export function CheckInAdmin() {
  const [data, setData] = useState<Overview | null>(null);
  const [error, setError] = useState("");
  const [adding, setAdding] = useState(false);
  const [openId, setOpenId] = useState<number | null>(null);
  const [ask, setAsk] = useState<Ask | null>(null);

  const load = useCallback(
    () => api<Overview>("/api/duty/admin").then(
      (r) => { setData(r); setError(""); },
      (e) => { setError(messageOf(e)); if (e instanceof ApiError && e.status === 401) void loadAll(); },
    ),
    [],
  );
  // new phones and entries turn up while this page is open
  useEffect(() => {
    load();
    const timer = window.setInterval(() => { if (!document.hidden) load(); }, 30_000);
    return () => window.clearInterval(timer);
  }, [load]);

  async function run(body: Record<string, unknown>, said?: string): Promise<Record<string, any> | null> {
    try {
      const r = await api<Record<string, any>>("/api/duty/admin", { method: "POST", body });
      if (said) toast(said);
      await load();
      return r;
    } catch (e) {
      toast(messageOf(e));
      await load();
      return null;
    }
  }

  const open = data?.people.find((p) => p.id === openId) ?? null;

  return (
    <>
      <PageHeader title="Check in" crumbs={[{ label: "Human resources", href: "/hr" }, { label: "Check in" }]} description="Entries to confirm, staff numbers, linked phones and the entrance screen."
        actions={<>
          <Link href="/watch" className="btn btn-secondary"><MonitorPlay size={15} />Entrance screen</Link>
          <button className="btn btn-primary" onClick={() => setAdding(true)} disabled={!data}><Plus size={15} />Add person</button>
        </>} />

      {error && <div className="card mb-4"><Empty title="Could not load check in" hint={error} action={<button className="btn btn-secondary" onClick={load}>Try again</button>} /></div>}

      {data && (
        <>
          <ToConfirm pending={data.pending} onAct={run} onAsk={setAsk} />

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
                <input type="checkbox" className="mt-0.5 h-4 w-4" checked={data.wifi} onChange={(e) => run({ op: "wifi", on: e.target.checked }, e.target.checked ? "Scans now count only at the hospital" : "Scans are accepted from anywhere")} />
                <span>
                  <strong className="block font-semibold">Scans count only at the hospital</strong>
                  <span className="text-muted">A phone on the hospital Wi Fi passes at once. A phone on mobile data shares its location and must be within {PLACE_METRES} metres. Turn this off if honest check ins are being refused.</span>
                </span>
              </label>
              <div className="mt-3 text-[13px]">
                <strong className="font-semibold">Hospital location: {data.place ? "set" : "not set"}.</strong>{" "}
                <span className="text-muted">
                  {data.place ? "To move it" : "Until it is set, phones must use the hospital Wi Fi. To set it"}, stand at the entrance with your phone, sign in to the portal there, open {window.location.host}/in and press Set this spot as the hospital.
                </span>
              </div>
            </div>
          </section>

          <section className="card">
            <DataTable
              rows={data.people}
              searchPlaceholder="Search name or number"
              exportName="check-in-people"
              onRowClick={(p) => setOpenId(p.id)}
              empty={<Empty title="Nobody can check in yet" hint="Add a person, then tell them their staff number." action={<button className="btn btn-primary" onClick={() => setAdding(true)}>Add person</button>} />}
              cols={[
                { key: "staffNo", header: "Number", width: 100 },
                { key: "name", header: "Name", render: (p) => <div><div className="font-semibold">{p.name}</div><div className="text-xs text-muted">{p.role}</div></div>, value: (p) => p.name },
                { key: "area", header: "Area", value: (p) => areaName(p.area) },
                { key: "shift", header: "Shift", value: (p) => SHIFTS[p.shift].name },
                { key: "phone", header: "Phone", value: (p) => (p.phone ? `${p.phone}, ${fmtDate(p.linkedAt)}` : "Not linked") },
                { key: "state", header: "Status", value: (p) => state(p).text, render: (p) => <Badge tone={state(p).tone}>{state(p).text}</Badge> },
              ]}
            />
          </section>
        </>
      )}

      {adding && data && (
        <AddPerson people={data.people} candidates={data.candidates} onClose={() => setAdding(false)}
          onAdd={async (body) => {
            if (await run({ op: "add", ...body }, `Person added. Their staff number is ${body.staffNo}.`)) setAdding(false);
          }} />
      )}
      {open && (
        <EditPerson key={open.id} person={open} onClose={() => setOpenId(null)}
          onSave={async (body) => { if (await run({ op: "update", id: open.id, ...body }, "Saved")) setOpenId(null); }}
          onUnlink={() => run({ op: "unlink", id: open.id }, "Phone unlinked")}
          onActive={() => open.active
            ? setAsk({ title: `Switch off ${open.name}?`, body: "They cannot check in, and their phone is unlinked. Past records stay.", verb: "Switch off", run: () => run({ op: "active", id: open.id, active: false }, "Switched off") })
            : run({ op: "active", id: open.id, active: true }, "Switched on")} />
      )}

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

/** New phones, and entries made on the entrance screen with a staff number. */
function ToConfirm({ pending, onAct, onAsk }: {
  pending: Overview["pending"];
  onAct: (body: Record<string, unknown>, said?: string) => void;
  onAsk: (ask: Ask) => void;
}) {
  const { phones, shifts } = pending;
  if (!phones.length && !shifts.length) return null;
  const row = "flex flex-wrap items-center justify-between gap-3 py-3 first:pt-0 last:pb-0";
  return (
    <section className="card mb-4">
      <div className="card-head">
        <h2 className="card-title">To confirm</h2>
        {shifts.length > 1 && <button className="btn btn-secondary btn-sm" onClick={() => onAct({ op: "confirmAll" }, "Entries confirmed")}>Confirm all entries</button>}
      </div>
      <ul className="card-pad divide-y divide-line-2">
        {phones.map((p) => (
          <li key={`phone ${p.id}`} className={row}>
            <div className="min-w-0">
              <div className="text-sm font-semibold">{p.name}, {p.staffNo}</div>
              <div className="text-xs text-muted">
                {p.status === "new"
                  ? `New phone: ${p.label || "Phone"}, linked ${fmtDateTime(p.linkedAt)}.${p.records ? " Approving also confirms what it recorded." : ""}`
                  : `Second phone: ${p.label || "Phone"}, scanned ${fmtDateTime(p.linkedAt)}. In use now: ${p.current || "none"}. Approving replaces it.`}
              </div>
            </div>
            <div className="flex gap-2">
              <button className="btn btn-primary btn-sm" onClick={() => onAct({ op: "approvePhone", id: p.id }, "Phone approved")}>Approve phone</button>
              <button className="btn btn-secondary btn-sm" onClick={() => onAsk({
                title: "Remove this phone?",
                body: p.status === "new" ? `Remove it if ${p.name} did not link it. What it recorded is removed too.` : `The phone ${p.name} already uses stays linked.`,
                verb: "Remove", run: () => onAct({ op: "removePhone", id: p.id }, "Phone removed"),
              })}>Remove</button>
            </div>
          </li>
        ))}
        {shifts.map((x) => (
          <li key={`shift ${x.id}`} className={row}>
            <div className="min-w-0">
              <div className="text-sm font-semibold">{x.name}, {x.staffNo}</div>
              <div className="text-xs text-muted">
                {fmtDate(x.date)}. In {x.checkIn}{x.inWaits ? ", to confirm" : ""}. {x.checkOut ? `Out ${x.checkOut}${x.outWaits ? ", to confirm" : ""}${x.early ? ", left early" : ""}.` : "Still on duty."}
                {x.note ? ` Note: ${x.note}` : ""}
              </div>
            </div>
            <div className="flex gap-2">
              <button className="btn btn-primary btn-sm" onClick={() => onAct({ op: "confirmShift", id: x.id }, "Entry confirmed")}>Confirm</button>
              <button className="btn btn-secondary btn-sm" onClick={() => onAsk({
                title: x.inWaits ? "Remove this entry?" : "Remove this check out?",
                body: x.inWaits ? `The shift recorded for ${x.name} is deleted. The audit log keeps a copy.` : `${x.name} shows as on duty again.`,
                verb: "Remove", run: () => onAct({ op: "removeShift", id: x.id }, "Removed"),
              })}>Remove</button>
            </div>
          </li>
        ))}
      </ul>
    </section>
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
    <Drawer open onClose={onClose} title="Add person" subtitle="They get a staff number. They type it the first time they scan."
      footer={<>
        <button className="btn btn-secondary" onClick={onClose}>Cancel</button>
        <button className="btn btn-primary" disabled={!/^\d{4}$/.test(staffNo) || details.name.trim().length < 3}
          onClick={() => onAdd({ ...details, staffNo, source: chosen?.source ?? null, sourceId: chosen?.sourceId ?? null })}>Add person</button>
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

function EditPerson({ person, onClose, onSave, onUnlink, onActive }: {
  person: Person; onClose: () => void; onSave: (d: Details) => void;
  onUnlink: () => void; onActive: () => void;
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
        <h3 className="text-sm font-semibold">Phone</h3>
        <p className="mt-1 text-[13px] text-muted">
          {person.phone ? `${person.phone} linked on ${fmtDate(person.linkedAt)}.` : "No phone linked. It links the first time they scan."}
        </p>
        <div className="mt-3 flex flex-wrap gap-2">
          {person.phone && <button className="btn btn-secondary btn-sm" onClick={onUnlink}>Unlink phone</button>}
          <button className="btn btn-danger btn-sm" onClick={onActive}>{person.active ? "Switch off" : "Switch on"}</button>
        </div>
      </div>
    </Drawer>
  );
}
