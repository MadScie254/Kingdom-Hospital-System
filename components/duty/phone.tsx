"use client";
/**
 * The page a phone opens after it scans the code on the entrance screen. A scan checks in by itself.
 * Checking out is one press.
 */
import { useEffect, useRef, useState } from "react";
import { ApiError, api } from "@/lib/api";
import { PLACE_METRES, SHIFTS, areaName, clock, greeting, shiftAt } from "@/lib/duty/rules";
import type { PublicPerson } from "@/lib/server/duty/request";
import type { Status } from "@/lib/server/duty/store";
import { messageOf, resultOf, type Acted, type Done } from "./result";
import "./duty.css";

type Scan = {
  state: "idle" | "ready" | "link" | "waiting" | "where" | "offsite" | "expired";
  person?: PublicPerson; status?: Status | null; confirm?: boolean; since?: string; auto?: boolean; canPlace?: boolean;
};

/** Why a scan led nowhere. */
const WENT_WRONG: Record<string, string> = {
  old: "That code has expired. Scan the screen again.",
  failed: "The server could not complete that. Scan the screen again.",
  lost: "This phone did not keep the scan. Allow cookies for this site, then scan again.",
};

const position = () =>
  new Promise<GeolocationPosition>((found, lost) => navigator.geolocation.getCurrentPosition(found, lost, { enableHighAccuracy: true, timeout: 20_000, maximumAge: 30_000 }));
/** True once the person has allowed location before, so there is nothing to press. */
const allowed = async () => {
  try {
    return (await navigator.permissions.query({ name: "geolocation" })).state === "granted";
  } catch {
    return false;
  }
};
function locationMessage(e: unknown) {
  const code = (e as { code?: number })?.code;
  if (code === 1) return "Your phone did not share its location. Allow it for this site, or connect to the hospital Wi Fi.";
  if (code === 2 || code === 3) return "Your phone could not find where it is. Try again near a window, or connect to the hospital Wi Fi.";
  return messageOf(e);
}
const fix = (at: GeolocationPosition) => ({ lat: at.coords.latitude, lng: at.coords.longitude, accuracy: at.coords.accuracy });

export function Phone() {
  const [scan, setScan] = useState<Scan | null>(null);
  const [done, setDone] = useState<(Done & { undo: boolean }) | null>(null);
  const [note, setNote] = useState("");
  const [problem, setProblem] = useState("");
  const [notice, setNotice] = useState("");
  const [placed, setPlaced] = useState("");
  const [busy, setBusy] = useState(false);
  const asked = useRef(false);
  const came = useRef<string | null>(null);

  useEffect(() => {
    if (asked.current) return;
    asked.current = true;
    const url = new URL(window.location.href);
    came.current = url.searchParams.get("go");
    // a reload must not check anyone in again
    if (came.current) window.history.replaceState(null, "", url.pathname);
    load();
  }, []);

  /** Asks what this phone may do. `came` says how it got here: "1" is straight from a scan. */
  async function load() {
    setProblem("");
    const go = came.current;
    try {
      const next = await api<Scan>("/api/duty/phone");
      const wrong = go === "1" && next.state === "idle" ? "lost" : go && go !== "1" ? go : "";
      if (wrong) {
        setProblem(WENT_WRONG[wrong] ?? WENT_WRONG.old);
        setScan({ ...next, state: "expired" });
      } else await show(next, go === "1");
    } catch (e) {
      setProblem(messageOf(e));
    }
  }

  async function show(next: Scan, scanned: boolean) {
    setScan(next);
    if (!scanned) return;
    if (next.state === "ready" && next.auto) await act("in", next.person!);
    else if (next.state === "where" && (await allowed())) await share();
  }

  async function act(action: "in" | "out", person: PublicPerson) {
    setBusy(true);
    setProblem("");
    setNotice("");
    try {
      const r = await api<Acted>("/api/duty/act", { method: "POST", body: { action, note: action === "out" ? note : "" } });
      setDone({ ...resultOf(r, person.first), undo: r.action === "in" && !r.already });
      navigator.vibrate?.(60);
    } catch (e) {
      // the page can be behind the server, after an answer that never arrived
      if (e instanceof ApiError && e.status === 409) await api<Scan>("/api/duty/phone").then(setScan, () => {});
      setProblem(messageOf(e));
    }
    setBusy(false);
  }

  async function undo() {
    setBusy(true);
    setProblem("");
    try {
      await api("/api/duty/act", { method: "POST", body: { action: "undo" } });
      setScan(await api<Scan>("/api/duty/phone"));
      setDone(null);
      setNotice("That check in was taken back.");
    } catch (e) {
      setProblem(messageOf(e));
    }
    setBusy(false);
  }

  /** Off the hospital Wi Fi: the phone says where it is, once for this scan. */
  async function share() {
    setBusy(true);
    setProblem("");
    try {
      const next = await api<Scan>("/api/duty/where", { method: "POST", body: fix(await position()) });
      await show(next, true);
    } catch (e) {
      setProblem(locationMessage(e));
    }
    setBusy(false);
  }

  async function setPlace() {
    setBusy(true);
    setPlaced("Finding where you are");
    try {
      await api("/api/duty/admin", { method: "POST", body: { op: "place", ...fix(await position()) } });
      setPlaced(`Saved. A phone within ${PLACE_METRES} metres of this spot now counts as at the hospital.`);
    } catch (e) {
      setPlaced(locationMessage(e));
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
      <main className="kp-card" aria-live="polite">
        {view()}
        {scan?.canPlace && !done && (
          <div className="kp-admin">
            <p>You are signed in as an administrator. Stand at the entrance to set where the hospital is.</p>
            <button type="button" className="kp-plain" disabled={busy} onClick={setPlace}>Set this spot as the hospital</button>
            <p role="status">{placed}</p>
          </div>
        )}
      </main>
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
          {done.undo && <button type="button" className="kp-plain" disabled={busy} onClick={undo}>Undo check in</button>}
          <p className="kp-problem" role="alert">{problem}</p>
        </>
      );
    if (!scan)
      return problem ? (
        <>
          <h1>No connection</h1>
          <p className="kp-lead" role="alert">{problem}</p>
          <button type="button" className="kp-primary" onClick={load}>Try again</button>
        </>
      ) : <p className="kp-lead">One moment</p>;

    const { state, person, status } = scan;
    const onDuty = !!status?.onDuty;
    const where = onDuty ? `On duty since ${clock(Date.parse(status!.inAt!))}` : status?.outAt ? `Last checked out at ${clock(Date.parse(status.outAt))}` : "Not checked in";

    if (state === "link") return <Link onLinked={(next) => show(next, true)} />;
    if (state === "offsite")
      return (
        <>
          <h1>Connect to the hospital Wi Fi</h1>
          <p className="kp-lead">Connect your phone to the hospital Wi Fi, then scan the screen again.</p>
        </>
      );
    if (state === "where")
      return (
        <>
          <h1>Are you at the hospital?</h1>
          <p className="kp-lead">Your phone is not on the hospital Wi Fi. Share your location once to show that you are here. It is checked and not saved.</p>
          <button type="button" className="kp-primary" disabled={busy} onClick={share}>{busy ? "One moment" : "Share my location"}</button>
          <p className="kp-problem" role="alert">{problem}</p>
        </>
      );
    if (state === "expired")
      return (
        <>
          <h1>Scan again</h1>
          <p className="kp-lead">{problem || WENT_WRONG.old}</p>
          {person && status && <p className="kp-status">{where}</p>}
        </>
      );
    if (state === "waiting" && person)
      return (
        <>
          <h1>Waiting for HR</h1>
          <p className="kp-lead">Another phone is already linked to you, {person.first}, so HR has to approve this one. When they do, your arrival at {clock(Date.parse(scan.since!))} counts.</p>
          <p className="kp-lead">Until then, check in or out with your staff number on the entrance screen.</p>
        </>
      );
    if (state === "ready" && person) {
      const due = shiftAt(person.shift, onDuty ? Date.parse(status!.inAt!) : Date.now());
      return (
        <>
          <h1>{greeting(Date.now())}, {person.first}</h1>
          <p className="kp-lead">{person.role ? `${person.role}, ` : ""}{areaName(person.area)}. {SHIFTS[person.shift].name}, {clock(due.start)} to {clock(due.end)}.</p>
          <p className="kp-status">{where}</p>
          {scan.confirm && <p className="kp-note">HR still has to confirm this phone.</p>}
          <p className="kp-note" role="status">{notice}</p>
          {onDuty && (
            <label className="kp-field">Note for the next shift, if you have one
              <small>Equipment, supplies, anything to watch. Do not name patients.</small>
              <textarea value={note} maxLength={160} onChange={(e) => setNote(e.target.value)} />
            </label>
          )}
          <button type="button" className={onDuty ? "kp-round out" : "kp-round"} disabled={busy} onClick={() => act(onDuty ? "out" : "in", person)}>
            {busy ? "One moment" : onDuty ? "Check out" : "Check in"}
          </button>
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

/** The first time only: a staff number makes this phone theirs, and Human resources confirms it. */
function Link({ onLinked }: { onLinked: (scan: Scan) => void }) {
  const [staffNo, setStaffNo] = useState("");
  const [problem, setProblem] = useState("");
  const [busy, setBusy] = useState(false);

  async function link(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setProblem("");
    try {
      onLinked(await api<Scan>("/api/duty/phone", { method: "POST", body: { staffNo } }));
    } catch (err) {
      setProblem(messageOf(err));
    }
    setBusy(false);
  }

  return (
    <form onSubmit={link}>
      <h1>Your staff number</h1>
      <p className="kp-lead">You type it once on this phone. HR will confirm it is you.</p>
      <label className="kp-field">Staff number
        <input inputMode="numeric" autoComplete="off" autoFocus required minLength={4} value={staffNo} onChange={(e) => setStaffNo(e.target.value.replace(/\D/g, "").slice(0, 4))} />
      </label>
      <p className="kp-problem" role="alert">{problem}</p>
      <button type="submit" className="kp-primary" disabled={busy}>{busy ? "One moment" : "Continue"}</button>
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
