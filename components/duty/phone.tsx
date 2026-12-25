"use client";
/** The page a phone opens from the code on the entrance screen. */
import { useEffect, useRef, useState } from "react";
import { api } from "@/lib/api";
import { SHIFTS, areaName, clock, greeting, shiftAt } from "@/lib/duty/rules";
import type { PublicPerson } from "@/lib/server/duty/request";
import type { Status } from "@/lib/server/duty/store";
import { messageOf, resultOf, type Acted, type Done } from "./result";
import "./duty.css";

type Scan = { state: "idle" | "ready" | "link" | "expired" | "offsite"; pass?: string; person?: PublicPerson; status?: Status };

export function Phone() {
  const [scan, setScan] = useState<Scan | null>(null);
  const [done, setDone] = useState<Done | null>(null);
  const [note, setNote] = useState("");
  const [problem, setProblem] = useState("");
  const [busy, setBusy] = useState(false);
  const asked = useRef(false);

  useEffect(() => {
    if (asked.current) return;
    asked.current = true;
    const url = new URL(window.location.href);
    const k = url.searchParams.get("k");
    // What was scanned lasts seconds. It does not belong in the address bar or the history.
    if (k) window.history.replaceState(null, "", url.pathname);
    api<Scan>(`/api/duty/phone${k ? `?k=${encodeURIComponent(k)}` : ""}`).then(setScan, (e) => { setProblem(messageOf(e)); setScan({ state: "idle" }); });
  }, []);

  async function act(person: PublicPerson, onDuty: boolean, pass: string) {
    setBusy(true);
    setProblem("");
    try {
      const r = await api<Acted>("/api/duty/act", { method: "POST", body: { pass, action: onDuty ? "out" : "in", note } });
      setDone(resultOf(r, person.first));
      navigator.vibrate?.(60);
    } catch (e) {
      setProblem(messageOf(e));
    }
    setBusy(false);
  }

  return (
    <div className="kp">
      <div className="kp-top">
        <div className="kp-logo">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src="/logo.svg" alt="Kingdom Faith Based Hospital" />
        </div>
      </div>
      <main className="kp-card" aria-live="polite">{view()}</main>
    </div>
  );

  function view() {
    if (done)
      return (
        <>
          <Eye />
          <h1>{done.title}</h1>
          <p className="kp-lead">{done.text}</p>
          {done.handover && (
            <blockquote className="kp-handover"><small>Left for you by {done.handover.from}, {done.handover.shift}</small><q>{done.handover.text}</q></blockquote>
          )}
        </>
      );
    if (!scan) return <p className="kp-lead">One moment</p>;

    const { state, person, status } = scan;
    const onDuty = !!status?.onDuty;
    const where = onDuty ? `On duty since ${clock(Date.parse(status!.inAt!))}` : status?.outAt ? `Last checked out at ${clock(Date.parse(status.outAt))}` : "Not checked in";

    if (state === "offsite")
      return (
        <>
          <h1>Connect to the hospital Wi Fi</h1>
          <p className="kp-lead">Connect your phone to the hospital Wi Fi, then scan the screen again.</p>
        </>
      );
    if (state === "expired")
      return (
        <>
          <h1>Scan again</h1>
          <p className="kp-lead">That code has expired. Scan the screen again.</p>
          {person && <p className="kp-status">{where}</p>}
        </>
      );
    if (state === "link") return <Link pass={scan.pass!} onLinked={setScan} />;
    if (state === "ready" && person) {
      const due = shiftAt(person.shift, onDuty ? Date.parse(status!.inAt!) : Date.now());
      return (
        <>
          <h1>{greeting(Date.now())}, {person.first}</h1>
          <p className="kp-lead">{person.role ? `${person.role}, ` : ""}{areaName(person.area)}. {SHIFTS[person.shift].name}, {clock(due.start)} to {clock(due.end)}.</p>
          <p className="kp-status">{where}</p>
          <button type="button" className={onDuty ? "kp-round out" : "kp-round"} disabled={busy} onClick={() => act(person, onDuty, scan.pass!)}>
            {busy ? "One moment" : onDuty ? "Check out" : "Check in"}
          </button>
          {onDuty && (
            <label className="kp-field">Note for the next shift, if you have one
              <small>Equipment, supplies, anything to watch. Do not name patients.</small>
              <textarea value={note} maxLength={160} onChange={(e) => setNote(e.target.value)} />
            </label>
          )}
          <p className="kp-problem" role="alert">{problem}</p>
        </>
      );
    }
    return (
      <>
        <h1>{person ? `${greeting(Date.now())}, ${person.first}` : "Staff check in"}</h1>
        {person && <p className="kp-status">{where}</p>}
        <p className="kp-lead">{person ? "To check in or out, point your camera at the code on the entrance screen." : "Point your phone camera at the code on the entrance screen."}</p>
        <p className="kp-problem" role="alert">{problem}</p>
      </>
    );
  }
}

/** The first time only: a staff number and the code from Human resources make this phone theirs. */
function Link({ pass, onLinked }: { pass: string; onLinked: (scan: Scan) => void }) {
  const [staffNo, setStaffNo] = useState("");
  const [code, setCode] = useState("");
  const [pin, setPin] = useState("");
  const [problem, setProblem] = useState("");
  const [busy, setBusy] = useState(false);
  const digits = (set: (v: string) => void, max: number) => (e: React.ChangeEvent<HTMLInputElement>) => set(e.target.value.replace(/\D/g, "").slice(0, max));

  async function link(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setProblem("");
    try {
      onLinked(await api<Scan>("/api/duty/phone", { method: "POST", body: { pass, staffNo, code, pin } }));
    } catch (err) {
      setProblem(messageOf(err));
    }
    setBusy(false);
  }

  return (
    <form onSubmit={link}>
      <h1>Link this phone</h1>
      <p className="kp-lead">You do this once. Human resources gave you a staff number and a six digit setup code.</p>
      <label className="kp-field">Staff number
        <input inputMode="numeric" autoComplete="off" required minLength={4} value={staffNo} onChange={digits(setStaffNo, 4)} />
      </label>
      <label className="kp-field">Setup code
        <input inputMode="numeric" autoComplete="one-time-code" required minLength={6} value={code} onChange={digits(setCode, 6)} />
      </label>
      <label className="kp-field">Choose a PIN
        <small>Four digits. You will need it if you ever come without your phone.</small>
        <input type="password" inputMode="numeric" autoComplete="new-password" required minLength={4} value={pin} onChange={digits(setPin, 4)} />
      </label>
      <p className="kp-problem" role="alert">{problem}</p>
      <button type="submit" className="kp-primary" disabled={busy}>{busy ? "One moment" : "Link this phone"}</button>
    </form>
  );
}

/** The hospital's eye, which blinks once when the record is made. */
function Eye() {
  return (
    <svg className="kp-eye" viewBox="90 40 1020 930" aria-hidden="true">
      <circle cx="600" cy="500" r="300" fill="#dbe9fb" />
      <circle cx="600" cy="500" r="180" fill="#0b1526" />
      <ellipse cx="686" cy="424" rx="44" ry="24" fill="#fff" />
      <path fill="#c1432c" d="M100 500C270 170 420 54 600 52C780 54 930 170 1100 500C930 204 790 74 600 74C410 74 270 204 100 500Z" />
      <path fill="#c1432c" d="M1100 500C990 770 830 950 620 956C490 960 385 905 310 806C395 882 490 934 620 932C815 924 975 758 1100 500Z" />
    </svg>
  );
}
