"use client";
/** The entrance screen: the watch, the code phones scan, and the keypad for anyone without their phone. */
import { useCallback, useEffect, useRef, useState } from "react";
import { api, ApiError } from "@/lib/api";
import { SHIFTS, areaName, clock, firstName, greeting, hourOf, longDate, shiftAt } from "@/lib/duty/rules";
import type { PublicPerson } from "@/lib/server/duty/request";
import type { Handover, ShiftRow, Status } from "@/lib/server/duty/store";
import { createDial, type AreaCount, type Dial, type Segment, type Sky } from "./dial";
import { messageOf, resultOf, type Acted, type Done as Result } from "./result";
import "./duty.css";

type Code = { size: number; path: string; window: number; expiresIn: number };
type Keypad = { m: "number" } | { m: "pin" | "code"; staffNo: string; first: string } | { m: "newpin"; staffNo: string; first: string; code: string };
type Mode =
  | { m: "idle" }
  | Keypad
  | { m: "person"; person: PublicPerson; status: Status; pass: string }
  | ({ m: "done" } & Result);
type Setup = "checking" | "ready" | "needed";

const isKeypad = (m: Mode): m is Keypad => m.m === "number" || m.m === "pin" || m.m === "code" || m.m === "newpin";
const toSegment = (r: ShiftRow): Segment => ({ id: r.id, personId: r.personId, name: r.name, area: r.area, shift: r.shift, in: Date.parse(r.inAt), out: r.outAt ? Date.parse(r.outAt) : null });

export function Watch() {
  const [setup, setSetup] = useState<Setup>("checking");
  const [mode, setMode] = useState<Mode>({ m: "idle" });
  const [counts, setCounts] = useState<AreaCount[]>([]);
  const [sky, setSky] = useState<Sky>("day");
  const [code, setCode] = useState<Code | null>(null);
  const [name, setName] = useState("");
  const [now, setNow] = useState<number | null>(null);
  const [offline, setOffline] = useState(false);
  const [banner, setBanner] = useState("");
  const [typed, setTyped] = useState("");
  const [problem, setProblem] = useState("");
  const [busy, setBusy] = useState(false);
  const [touched, setTouched] = useState(0);

  const svg = useRef<SVGSVGElement>(null);
  const dial = useRef<Dial | null>(null);
  const seen = useRef<Map<number, number | null> | null>(null);
  const rev = useRef(0);
  const have = useRef<number | null>(null);

  useEffect(() => {
    dial.current = createDial(svg.current!, (next, nextSky) => { setCounts(next); setSky(nextSky); });
    setNow(Date.now());
    const tick = window.setInterval(() => { setNow(Date.now()); dial.current?.refresh(); }, 10_000);
    return () => { window.clearInterval(tick); dial.current?.destroy(); dial.current = null; };
  }, []);

  /** Reads the last day of shifts. Anything new since the last read is greeted and drawn with a blink. */
  const load = useCallback(async () => {
    try {
      const r = await api<{ screen: string; shifts: ShiftRow[]; rev: number }>("/api/duty/screen");
      rev.current = Math.max(rev.current, r.rev);
      const segments = r.shifts.filter((s) => s.outVia !== "missed").map(toSegment);
      const before = seen.current;
      seen.current = new Map(segments.map((s) => [s.id, s.out]));
      dial.current?.show(segments);
      const changed = before ? segments.filter((s) => !before.has(s.id) || (before.get(s.id) === null && s.out !== null)) : [];
      const last = changed[changed.length - 1];
      if (last) {
        dial.current?.celebrate(changed.map((s) => s.id));
        setBanner(last.out === null ? `Welcome, ${firstName(last.name)}. Checked in at ${clock(last.in)}.` : `Goodbye, ${firstName(last.name)}. Checked out at ${clock(last.out)}.`);
      }
      setName(r.screen);
      setOffline(false);
      setSetup("ready");
    } catch (e) {
      if (e instanceof ApiError && e.status === 401) setSetup("needed");
      else setOffline(true);
    }
  }, []);

  useEffect(() => { load(); }, [load]);

  /* The heartbeat: a fresh code every half minute, and a quick look for check ins. Slower at night. */
  useEffect(() => {
    if (setup === "needed") return;
    let timer = 0, stopped = false, loadedAt = Date.now();
    const beat = async () => {
      let left = 8000;
      if (!document.hidden) {
        try {
          const r = await api<{ code: Omit<Code, "window" | "expiresIn"> | null; window: number; expiresIn: number; rev: number }>(`/api/duty/pulse?have=${have.current ?? ""}`);
          left = r.expiresIn;
          if (r.code) { have.current = r.window; setCode({ ...r.code, window: r.window, expiresIn: r.expiresIn }); }
          setOffline(false);
          if (r.rev > rev.current || Date.now() - loadedAt > 30 * 60_000) { rev.current = r.rev; loadedAt = Date.now(); await load(); }
        } catch (e) {
          if (e instanceof ApiError && e.status === 401) return setSetup("needed");
          setOffline(true);
          have.current = null;
          setCode(null);
        }
      }
      if (stopped) return;
      const h = hourOf(Date.now());
      const pace = (h >= 6 && h < 9) || (h >= 16 && h < 20) ? 4000 : h >= 22 || h < 5 ? 15_000 : 8000;
      timer = window.setTimeout(beat, Math.min(pace, left + 300));
    };
    beat();
    return () => { stopped = true; window.clearTimeout(timer); };
  }, [setup, load]);

  useEffect(() => {
    if (!banner) return;
    const t = window.setTimeout(() => setBanner(""), 8000);
    return () => window.clearTimeout(t);
  }, [banner]);

  const reset = useCallback(() => {
    setMode({ m: "idle" });
    setTyped("");
    setProblem("");
    dial.current?.spotlight(null);
  }, []);

  /* Removed by an administrator: forget what was on the glass. */
  useEffect(() => {
    if (setup !== "needed") return;
    seen.current = have.current = null;
    dial.current?.clear();
    setCode(null);
    setName("");
    setBanner("");
    reset();
  }, [setup, reset]);

  /* Nobody at the keypad for half a minute: back to the code. */
  useEffect(() => {
    if (mode.m === "idle" || mode.m === "done") return;
    const t = window.setTimeout(reset, 30_000);
    return () => window.clearTimeout(t);
  }, [mode, typed, problem, touched, reset]);

  const length = mode.m === "code" ? 6 : 4;

  async function submit(value: string) {
    if (!isKeypad(mode) || busy) return;
    if (mode.m === "code") { setMode({ m: "newpin", staffNo: mode.staffNo, first: mode.first, code: value }); setTyped(""); return; }
    setBusy(true);
    try {
      const body = mode.m === "number" ? { staffNo: value } : mode.m === "newpin" ? { staffNo: mode.staffNo, code: mode.code, pin: value } : { staffNo: mode.staffNo, pin: value };
      const r = await api<{ step: "pin" | "code" | "ready"; first: string; person: PublicPerson; status: Status; pass: string }>("/api/duty/keypad", { method: "POST", body });
      if (r.step === "ready") {
        setMode({ m: "person", person: r.person, status: r.status, pass: r.pass });
        dial.current?.spotlight(r.person.area);
      } else {
        setMode({ m: r.step, staffNo: value, first: r.first });
      }
    } catch (e) {
      setProblem(messageOf(e));
      // a wrong setup code sends them back to type the code again
      if (mode.m === "newpin") setMode({ m: "code", staffNo: mode.staffNo, first: mode.first });
    }
    setTyped("");
    setBusy(false);
  }

  function press(key: string) {
    if (!isKeypad(mode) || busy) return;
    setProblem("");
    if (key === "Clear") return setTyped("");
    if (key === "Delete") return setTyped((t) => t.slice(0, -1));
    const next = (typed + key).slice(0, length);
    setTyped(next);
    if (next.length === length) submit(next);
  }

  const keys = useRef(press);
  keys.current = press;
  useEffect(() => {
    const down = (e: KeyboardEvent) => {
      if (e.key === "Escape") return reset();
      if (e.target instanceof HTMLTextAreaElement || e.target instanceof HTMLInputElement) return;
      if (/^\d$/.test(e.key)) keys.current(e.key);
      else if (e.key === "Backspace") keys.current("Delete");
    };
    window.addEventListener("keydown", down);
    return () => window.removeEventListener("keydown", down);
  }, [reset]);

  return (
    <div className="kw" data-sky={sky}>
      <div className="kw-place" aria-hidden="true" />
      <header className="kw-top">
        <div className="kw-chip">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src="/logo.svg" alt="Kingdom Faith Based Hospital" />
          <span>Staff check in</span>
        </div>
        <div className="kw-chip kw-when">
          <strong>{now === null ? "" : longDate(now)}</strong>
          <span>{name || "Malaha, Webuye"}</span>
        </div>
      </header>

      <main className="kw-main">
        <nav className="kw-card kw-wards" aria-label="Who is on duty by area" style={setup === "ready" ? undefined : { visibility: "hidden" }}>
          <ol>
            {[...counts].reverse().map((c) => (
              <li key={c.id} className={c.state === "gap" ? "gap" : ""}>
                <button type="button" onPointerEnter={() => dial.current?.spotlight(c.id)} onFocus={() => dial.current?.spotlight(c.id)} onPointerLeave={() => dial.current?.spotlight(mode.m === "person" ? mode.person.area : null)} onBlur={() => dial.current?.spotlight(mode.m === "person" ? mode.person.area : null)}>
                  <span className="name">{c.name}</span>
                  <span className="n">{c.here}</span>
                  <span className="why">{c.state === "gap" ? "needs cover" : c.state === "closed" ? "closed now" : ""}</span>
                </button>
              </li>
            ))}
          </ol>
        </nav>

        <section className="kw-eye">
          <svg ref={svg} className="kw-dial" viewBox="90 40 1020 930" role="group" aria-label="Twenty four hour view of who is on duty" />
          <p className="kw-hint">Drag the light to see any hour. Point at an area to find its ring.</p>
        </section>

        <aside className="kw-card kw-panel" aria-live="polite" onKeyDown={() => setTouched((n) => n + 1)} onPointerDown={() => setTouched((n) => n + 1)}>
          {setup === "needed" ? (
            <SetUp onDone={() => { setSetup("checking"); load(); }} />
          ) : mode.m === "idle" ? (
            <div className="kw-idle">
              <h1>{now === null ? "" : greeting(now)}</h1>
              {banner ? <p className="kw-banner">{banner}</p> : <p className="kw-lead">Point your phone camera at the code to check in or out.</p>}
              <div className="kw-qr">
                {code ? (
                  <svg viewBox={`-1 -1 ${code.size + 2} ${code.size + 2}`} role="img" aria-label="QR code to check in with your phone" shapeRendering="crispEdges"><path d={code.path} /></svg>
                ) : (
                  <span>{offline ? "No connection. Trying again." : "Getting a code"}</span>
                )}
              </div>
              <div className="kw-timer">{code && <i key={code.window} style={{ animationDuration: `${code.expiresIn}ms` }} />}</div>
              <p className="kw-small">The code changes every 30 seconds.</p>
              <button type="button" className="kw-secondary" onClick={() => { setBanner(""); setMode({ m: "number" }); }}>No phone? Use your staff number</button>
            </div>
          ) : isKeypad(mode) ? (
            <div className="kw-pad">
              <h1>{mode.m === "number" ? "Staff number" : `Hello, ${mode.first}`}</h1>
              <p className="kw-lead">
                {mode.m === "number" ? "Enter your four digit staff number." : mode.m === "pin" ? "Enter your PIN." : mode.m === "code" ? "Enter the six digit setup code from HR." : "Now choose a four digit PIN."}
              </p>
              <div className="kw-digits" aria-label={`${typed.length} of ${length} digits entered`}>
                {Array.from({ length }, (_, i) => (
                  <span key={i} className={i === typed.length ? "on" : ""}>{typed[i] ? (mode.m === "pin" || mode.m === "newpin" ? "•" : typed[i]) : ""}</span>
                ))}
              </div>
              <p className="kw-problem" role="alert">{problem}</p>
              <div className="kw-keys">
                {["1", "2", "3", "4", "5", "6", "7", "8", "9", "Clear", "0", "Delete"].map((k) => (
                  <button key={k} type="button" className={k.length > 1 ? "word" : ""} disabled={busy} onClick={() => press(k)}>{k}</button>
                ))}
              </div>
              <button type="button" className="kw-plain" onClick={reset}>Back to the code</button>
            </div>
          ) : mode.m === "person" ? (
            <PersonView key={mode.pass} person={mode.person} status={mode.status} pass={mode.pass} onCancel={reset}
              onDone={(done) => { setMode({ m: "done", ...done }); setProblem(""); load(); }} />
          ) : (
            <Done title={mode.title} text={mode.text} handover={mode.handover} onClose={reset} />
          )}
        </aside>
      </main>
    </div>
  );
}

function SetUp({ onDone }: { onDone: () => void }) {
  const [role, setRole] = useState<string | null>(null);
  const [label, setLabel] = useState("Staff entrance");
  const [problem, setProblem] = useState("");
  useEffect(() => {
    api<{ signedIn: boolean; role?: string }>("/api/session").then((r) => setRole(r.signedIn ? r.role || "" : ""), () => setRole(""));
  }, []);
  async function use() {
    try {
      await api("/api/duty/screen", { method: "POST", body: { name: label } });
      onDone();
    } catch (e) {
      setProblem(messageOf(e));
    }
  }
  return (
    <div>
      <h1>Set up this screen</h1>
      <p className="kw-lead">Only a screen an administrator has set up can show the code that phones scan.</p>
      {role === null ? null : role === "admin" ? (
        <>
          <label className="kw-field">Screen name<input value={label} maxLength={60} onChange={(e) => setLabel(e.target.value)} /></label>
          <button type="button" className="kw-primary" onClick={use}>Use this screen at the entrance</button>
          <p className="kw-small">You will be signed out on this device.</p>
        </>
      ) : (
        <>
          <a className="kw-primary" href="/login?as=admin">Sign in as administrator</a>
          <p className="kw-small">After signing in, open this page again.</p>
        </>
      )}
      <p className="kw-problem" role="alert">{problem}</p>
    </div>
  );
}

const HOLD_MS = 1000;

function PersonView({ person, status, pass, onCancel, onDone }: {
  person: PublicPerson; status: Status; pass: string; onCancel: () => void; onDone: (done: Result) => void;
}) {
  const [holding, setHolding] = useState(false);
  const [note, setNote] = useState("");
  const [problem, setProblem] = useState("");
  const timer = useRef(0);
  const onDuty = status.onDuty;
  const due = shiftAt(person.shift, onDuty ? Date.parse(status.inAt!) : Date.now());

  async function complete() {
    timer.current = 0;
    setHolding(false);
    try {
      const r = await api<Acted>("/api/duty/act", { method: "POST", body: { pass, action: onDuty ? "out" : "in", note } });
      onDone(resultOf(r, person.first));
    } catch (e) {
      setProblem(messageOf(e));
    }
  }
  const start = () => { if (!timer.current) { setHolding(true); timer.current = window.setTimeout(complete, HOLD_MS); } };
  const stop = () => { window.clearTimeout(timer.current); timer.current = 0; setHolding(false); };
  useEffect(() => () => window.clearTimeout(timer.current), []);

  return (
    <div className="kw-person">
      <h1>{person.name}</h1>
      <p className="kw-lead">{person.role ? `${person.role}, ` : ""}{areaName(person.area)}. {SHIFTS[person.shift].name}, {clock(due.start)} to {clock(due.end)}.</p>
      <p className="kw-status">{onDuty ? `On duty since ${clock(Date.parse(status.inAt!))}` : status.outAt ? `Last checked out at ${clock(Date.parse(status.outAt))}` : "Not checked in yet"}</p>
      <div className={holding ? "kw-holdwrap holding" : "kw-holdwrap"}>
        <svg viewBox="0 0 200 200" aria-hidden="true"><circle className="bed" cx="100" cy="100" r="95" /><circle className="fill" cx="100" cy="100" r="95" /></svg>
        <button type="button" className={onDuty ? "kw-hold out" : "kw-hold"} autoFocus
          onPointerDown={(e) => { e.currentTarget.setPointerCapture(e.pointerId); start(); }}
          onPointerUp={stop} onPointerCancel={stop} onContextMenu={(e) => e.preventDefault()}
          onKeyDown={(e) => { if ((e.key === " " || e.key === "Enter") && !e.repeat) { e.preventDefault(); start(); } }}
          onKeyUp={(e) => { if (e.key === " " || e.key === "Enter") stop(); }}>
          {holding ? "Keep holding" : onDuty ? "Hold to check out" : "Hold to check in"}
        </button>
      </div>
      {onDuty && (
        <label className="kw-field">Note for the next shift, if you have one
          <textarea value={note} maxLength={160} onChange={(e) => setNote(e.target.value)} placeholder="Equipment, supplies, anything to watch. Do not name patients." />
        </label>
      )}
      <p className="kw-problem" role="alert">{problem}</p>
      <button type="button" className="kw-plain" onClick={onCancel}>Not you? Start again</button>
    </div>
  );
}

function Done({ title, text, handover, onClose }: { title: string; text: string; handover: Handover | null; onClose: () => void }) {
  const [left, setLeft] = useState(handover ? 14 : 8);
  useEffect(() => {
    if (left <= 0) { onClose(); return; }
    const t = window.setTimeout(() => setLeft(left - 1), 1000);
    return () => window.clearTimeout(t);
  }, [left, onClose]);
  return (
    <div className="kw-done">
      <h1>{title}</h1>
      <p className="kw-lead">{text}</p>
      {handover && (
        <blockquote className="kw-handover"><small>Left for you by {handover.from}, {handover.shift}</small><q>{handover.text}</q></blockquote>
      )}
      <div className="kw-again">
        <button type="button" className="kw-primary" autoFocus onClick={onClose}>Done</button>
        <span>This screen closes in {left} s</span>
      </div>
    </div>
  );
}
